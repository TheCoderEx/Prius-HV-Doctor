import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertOctagon,
  BatteryCharging,
  Bluetooth,
  Cpu,
  Fan,
  Gauge,
  PlugZap,
  RefreshCw,
  Sun,
  Usb,
  X,
} from 'lucide-react';
import { BlockMonitorView } from './components/BlockMonitorView';
import { CoolingFanView } from './components/CoolingFanView';
import { HvFaultsView } from './components/HvFaultsView';
import { LoadTestView } from './components/LoadTestView';
import { ReconditionView } from './components/ReconditionView';
import { priusEngine } from './prius/elmTransport';
import { computeRecommendedFanSpeed } from './prius/protocol';
import type {
  CanFrameLogEntry,
  PriusDtcEntry,
  PriusGeneration,
  PriusPackSnapshot,
  SimDriveLoad,
  SimScenarioId,
  TransportMode,
} from './prius/types';

type TabId = 'blocks' | 'load' | 'fan' | 'faults' | 'recondition';

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}

const SIM_SCENARIOS: Array<{
  id: SimScenarioId;
  title: string;
  genLabel: string;
  desc: string;
}> = [
  {
    id: 'aging_center_gen3',
    title: 'Aging Center Pack (2010–2015 Gen 3)',
    genLabel: 'Gen 3 · 7E2',
    desc: 'Classic heat-aged center blocks (#6–#8) with 0.45 V spread, 31 mΩ peak IR, and P0A7F.',
  },
  {
    id: 'failing_block8_gen2',
    title: 'Failing Block #8 (2008–2009 Gen 2)',
    genLabel: 'Gen 2 · 7E3',
    desc: '1 shorted NiMH cell in Block #8 (Mod 15 & 16, 1.40 V drop) with P0A80, P3018 & P3000.',
  },
  {
    id: 'hot_fan_clogged',
    title: 'Hot Pack / Clogged Fan (Gen 3)',
    genLabel: 'Gen 3 · 7E2',
    desc: '44.6 °C center pack temp with P0A82 alert — test Fan Speed 6 override to watch it cool down.',
  },
  {
    id: 'healthy_gen3',
    title: 'Fresh / Balanced Pack (Gen 3)',
    genLabel: 'Gen 3 · 7E2',
    desc: 'Tight 0.06 V spread across all 14 blocks, 20–22 mΩ low internal resistance, zero DTCs.',
  },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('blocks');
  const [generation, setGeneration] = useState<PriusGeneration>('gen3');
  const [transportMode, setTransportMode] = useState<TransportMode>('disconnected');
  const [adapterName, setAdapterName] = useState<string>('Not Connected');
  const [firmware, setFirmware] = useState<string>('—');
  const [activeScenario, setActiveScenario] = useState<SimScenarioId>('aging_center_gen3');
  const [simLoad, setSimLoad] = useState<SimDriveLoad>('idle');

  const [snapshot, setSnapshot] = useState<PriusPackSnapshot | null>(null);
  const [dtcs, setDtcs] = useState<PriusDtcEntry[]>([]);
  const [frameLog, setFrameLog] = useState<CanFrameLogEntry[]>([]);
  const [connectOpen, setConnectOpen] = useState(false);
  const [connectBusy, setConnectBusy] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);

  const [manualFanSpeed, setManualFanSpeed] = useState<0 | 1 | 2 | 3 | 4 | 5 | 6 | null>(null);
  const [autoThermalEnabled, setAutoThermalEnabled] = useState(false);
  const [targetTempC, setTargetTempC] = useState(32);
  const [lastFanAck, setLastFanAck] = useState('');

  const [scanningDtcs, setScanningDtcs] = useState(false);
  const [clearingDtcs, setClearingDtcs] = useState(false);
  const [clearFeedback, setClearFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [wakeLockOn, setWakeLockOn] = useState(false);

  const frameSeqRef = useRef(1);
  const obdBusyRef = useRef(false);
  const wakeSentinelRef = useRef<WakeLockSentinelLike | null>(null);
  const latestMaxTempRef = useRef<number>(36);

  useEffect(() => {
    if (snapshot?.maxTempC !== null && snapshot?.maxTempC !== undefined) {
      latestMaxTempRef.current = snapshot.maxTempC;
    }
  }, [snapshot]);

  // Subscribe to raw CAN/ELM327 bus log
  useEffect(() => {
    const unsub = priusEngine.onFrame((direction, payload, note) => {
      const now = new Date().toLocaleTimeString('en-US', { hour12: false });
      const entry: CanFrameLogEntry = {
        id: frameSeqRef.current++,
        timestamp: now,
        direction,
        payload,
        note,
      };
      setFrameLog((prev) => [...prev.slice(-79), entry]);
    });
    return unsub;
  }, []);

  const syncEngineStatus = useCallback(() => {
    setTransportMode(priusEngine.mode);
    setAdapterName(priusEngine.adapterName);
    setFirmware(priusEngine.firmware);
    setGeneration(priusEngine.generation);
  }, []);

  const pollOnce = useCallback(async (genOverride?: PriusGeneration) => {
    if (priusEngine.mode === 'disconnected' || obdBusyRef.current) return;
    obdBusyRef.current = true;
    try {
      const snap = await priusEngine.pollPackSnapshot(genOverride ?? priusEngine.generation);
      setSnapshot(snap);
    } catch {
      // Keep last valid snapshot visible if a single frame drops
    } finally {
      obdBusyRef.current = false;
    }
  }, []);

  const runDtcScan = useCallback(async (genOverride?: PriusGeneration) => {
    if (priusEngine.mode === 'disconnected') return;
    setScanningDtcs(true);
    obdBusyRef.current = true;
    try {
      const found = await priusEngine.scanPriusDtcs(genOverride ?? priusEngine.generation);
      setDtcs(found);
    } finally {
      obdBusyRef.current = false;
      setScanningDtcs(false);
    }
  }, []);

  const startScenario = useCallback(
    async (scenario: SimScenarioId) => {
      setConnectBusy(true);
      setConnectError(null);
      try {
        await priusEngine.connectSimulator(scenario);
        setActiveScenario(scenario);
        setSimLoad(scenario === 'hot_fan_clogged' ? 'drive_load' : 'idle');
        setManualFanSpeed(null);
        setAutoThermalEnabled(false);
        setLastFanAck('');
        setClearFeedback(null);
        syncEngineStatus();
        await pollOnce(priusEngine.generation);
        await runDtcScan(priusEngine.generation);
        setConnectOpen(false);
      } catch (err) {
        setConnectError(err instanceof Error ? err.message : String(err));
      } finally {
        setConnectBusy(false);
      }
    },
    [pollOnce, runDtcScan, syncEngineStatus]
  );

  // Auto-boot into Virtual Prius Bench so the user can test every diagnostic immediately
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await priusEngine.connectSimulator('aging_center_gen3');
      if (cancelled) return;
      syncEngineStatus();
      const snap = await priusEngine.pollPackSnapshot(priusEngine.generation);
      if (cancelled) return;
      setSnapshot(snap);
      const found = await priusEngine.scanPriusDtcs(priusEngine.generation);
      if (!cancelled) setDtcs(found);
    })();
    return () => {
      cancelled = true;
      void priusEngine.disconnect();
    };
  }, [syncEngineStatus]);

  // Continuous 1.2s telemetry polling loop
  useEffect(() => {
    if (transportMode === 'disconnected') return;
    const timer = window.setInterval(() => {
      void pollOnce(generation);
    }, 1200);
    return () => window.clearInterval(timer);
  }, [transportMode, generation, pollOnce]);

  // Keep-Alive heartbeat for Toyota Mode 30 HV Fan Speed Override (every 2.5s)
  useEffect(() => {
    if (transportMode === 'disconnected') return;
    const activeManual = manualFanSpeed !== null && manualFanSpeed > 0;
    if (!autoThermalEnabled && !activeManual) return;

    const sendHeartbeat = async () => {
      if (obdBusyRef.current) return;
      const step = autoThermalEnabled
        ? computeRecommendedFanSpeed(latestMaxTempRef.current, targetTempC)
        : (manualFanSpeed ?? 0);
      obdBusyRef.current = true;
      try {
        const res = await priusEngine.setCoolingFanSpeed(step, generation);
        setLastFanAck(
          res.ok
            ? `Keep-alive ACK (${res.raw}) · Holding ${step === 0 ? 'OEM Auto' : `Speed ${step}/6`}`
            : `No ECU ACK (${res.raw || 'timeout'})`
        );
      } finally {
        obdBusyRef.current = false;
      }
    };

    const timer = window.setInterval(() => {
      void sendHeartbeat();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [transportMode, autoThermalEnabled, manualFanSpeed, targetTempC, generation]);

  const handleSwitchGeneration = (nextGen: PriusGeneration) => {
    setGeneration(nextGen);
    priusEngine.generation = nextGen;
    void pollOnce(nextGen);
  };

  const handleConnectBluetooth = async () => {
    setConnectBusy(true);
    setConnectError(null);
    try {
      await priusEngine.connectBluetooth(generation);
      setManualFanSpeed(null);
      setAutoThermalEnabled(false);
      syncEngineStatus();
      await pollOnce(generation);
      await runDtcScan(generation);
      setConnectOpen(false);
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : String(err));
      syncEngineStatus();
    } finally {
      setConnectBusy(false);
    }
  };

  const handleConnectSerial = async (baudRate: 38400 | 115200) => {
    setConnectBusy(true);
    setConnectError(null);
    try {
      await priusEngine.connectWebSerial(generation, baudRate);
      setManualFanSpeed(null);
      setAutoThermalEnabled(false);
      syncEngineStatus();
      await pollOnce(generation);
      await runDtcScan(generation);
      setConnectOpen(false);
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : String(err));
      syncEngineStatus();
    } finally {
      setConnectBusy(false);
    }
  };

  const handleDisconnect = async () => {
    await priusEngine.disconnect();
    setSnapshot(null);
    setDtcs([]);
    setManualFanSpeed(null);
    setAutoThermalEnabled(false);
    syncEngineStatus();
    setConnectOpen(false);
  };

  const handleSetManualFan = async (speed: 0 | 1 | 2 | 3 | 4 | 5 | 6) => {
    setAutoThermalEnabled(false);
    setManualFanSpeed(speed === 0 ? null : speed);
    if (priusEngine.mode === 'disconnected') return;
    obdBusyRef.current = true;
    try {
      const res = await priusEngine.setCoolingFanSpeed(speed, generation);
      setLastFanAck(
        res.ok
          ? `ECU ACK (${res.raw}) · ${speed === 0 ? 'Returned to OEM Auto' : `Fan locked at Speed ${speed}/6`}`
          : `Command rejected (${res.raw || 'No response'})`
      );
    } finally {
      obdBusyRef.current = false;
    }
    await pollOnce(generation);
  };

  const handleToggleAutoThermal = async (enabled: boolean) => {
    setAutoThermalEnabled(enabled);
    if (!enabled) {
      await handleSetManualFan(0);
      return;
    }
    setManualFanSpeed(null);
    const step = computeRecommendedFanSpeed(latestMaxTempRef.current, targetTempC);
    if (priusEngine.mode === 'disconnected') return;
    obdBusyRef.current = true;
    try {
      const res = await priusEngine.setCoolingFanSpeed(step, generation);
      setLastFanAck(
        res.ok
          ? `Smart Auto-Fan active (${res.raw}) · Target ${targetTempC}°C → Speed ${step}/6`
          : `Auto-Fan command failed (${res.raw || 'No response'})`
      );
    } finally {
      obdBusyRef.current = false;
    }
    await pollOnce(generation);
  };

  const handleClearDtcs = async () => {
    if (priusEngine.mode === 'disconnected') return;
    setClearingDtcs(true);
    obdBusyRef.current = true;
    try {
      const res = await priusEngine.clearPriusDtcs(generation);
      setClearFeedback(res);
      if (res.ok) {
        const refreshed = await priusEngine.scanPriusDtcs(generation);
        setDtcs(refreshed);
      }
    } finally {
      obdBusyRef.current = false;
      setClearingDtcs(false);
    }
  };

  const handleSendManualCmd = async (cmd: string) => {
    if (priusEngine.mode === 'disconnected') return;
    obdBusyRef.current = true;
    try {
      await priusEngine.sendCommand(cmd, 'Manual user console frame');
    } finally {
      obdBusyRef.current = false;
    }
  };

  const handleChangeSimLoad = (load: SimDriveLoad) => {
    setSimLoad(load);
    priusEngine.setSimDriveLoad(load);
    void pollOnce(generation);
  };

  const toggleWakeLock = async () => {
    const nav = navigator as unknown as {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
    };
    if (wakeLockOn) {
      await wakeSentinelRef.current?.release().catch(() => {});
      wakeSentinelRef.current = null;
      setWakeLockOn(false);
      return;
    }
    if (nav.wakeLock) {
      try {
        wakeSentinelRef.current = await nav.wakeLock.request('screen');
        setWakeLockOn(true);
      } catch {
        setWakeLockOn(false);
      }
    }
  };

  const isConnected = transportMode !== 'disconnected';
  const navItems: Array<{ id: TabId; label: string; shortLabel: string; icon: typeof BatteryCharging; badge?: number }> = [
    { id: 'blocks', label: '14-Block Monitor', shortLabel: 'Blocks', icon: BatteryCharging },
    { id: 'load', label: 'Load & Life Test', shortLabel: 'Load Test', icon: Gauge },
    { id: 'fan', label: 'HV Cooling Fan', shortLabel: 'Fan', icon: Fan },
    { id: 'faults', label: 'HV Faults & CAN', shortLabel: 'Faults', icon: AlertOctagon, badge: dtcs.length || undefined },
    { id: 'recondition', label: 'NiMH Recondition', shortLabel: 'Recond', icon: RefreshCw },
  ];

  return (
    <div className="app-shell">
      {/* Top Instrument Header */}
      <header className="app-header">
        <div className="header-inner">
          <div className="brand-group">
            <div className="brand-mark" aria-hidden="true">
              <BatteryCharging size={20} />
            </div>
            <div>
              <h1 className="brand-title">Prius HV Doctor</h1>
              <p className="brand-subtitle">
                2008–2015 Hybrid Battery Analyzer · Gen 2 (NHW20) &amp; Gen 3 (ZVW30)
              </p>
            </div>
          </div>

          <div className="header-controls">
            <div className="gen-switch" role="group" aria-label="Prius generation selector">
              <button
                type="button"
                className={`gen-btn ${generation === 'gen2' ? 'active' : ''}`}
                onClick={() => handleSwitchGeneration('gen2')}
              >
                08–09 Gen 2 (7E3)
              </button>
              <button
                type="button"
                className={`gen-btn ${generation === 'gen3' ? 'active' : ''}`}
                onClick={() => handleSwitchGeneration('gen3')}
              >
                10–15 Gen 3 (7E2)
              </button>
            </div>

            <button
              type="button"
              className={`btn btn-sm ${wakeLockOn ? 'btn-icon-active' : ''}`}
              onClick={() => void toggleWakeLock()}
              title="Prevent screen sleep while monitoring HV battery or running Cooling Fan Override"
            >
              <Sun size={14} />
              {wakeLockOn ? 'Awake' : 'Keep Awake'}
            </button>

            <button
              type="button"
              className={`btn btn-sm ${isConnected ? '' : 'btn-primary'}`}
              onClick={() => setConnectOpen(true)}
            >
              <span
                className={`status-dot ${
                  transportMode === 'simulator'
                    ? 'simulator'
                    : isConnected
                      ? 'connected'
                      : 'disconnected'
                }`}
              />
              {transportMode === 'simulator'
                ? 'Virtual Bench'
                : isConnected
                  ? adapterName
                  : 'Connect OBD-II'}
            </button>
          </div>
        </div>
      </header>

      {/* Desktop Navigation Tabs */}
      <nav className="desktop-nav" aria-label="Diagnostic sections">
        <div className="desktop-nav-inner">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className={`nav-tab ${activeTab === item.id ? 'active' : ''}`}
                onClick={() => setActiveTab(item.id)}
              >
                <Icon size={15} />
                <span>{item.label}</span>
                {item.badge !== undefined && (
                  <span className="nav-tab-badge">{item.badge}</span>
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Main Content */}
      <main className="app-main">
        {/* Live Transport Status Strip */}
        <div className="connection-strip">
          <div className="connection-meta">
            <span
              className={`badge ${
                transportMode === 'simulator'
                  ? 'badge-info'
                  : isConnected
                    ? 'badge-healthy'
                    : 'badge-neutral'
              }`}
            >
              {transportMode === 'simulator'
                ? 'Bench Simulator'
                : isConnected
                  ? 'Live Vehicle CAN'
                  : 'Disconnected'}
            </span>
            <span>
              <strong>{adapterName}</strong>
              <span className="text-muted"> · {firmware}</span>
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {transportMode === 'simulator' && (
              <select
                className="text-input"
                style={{ width: 'auto', padding: '4px 10px', fontSize: 12 }}
                value={activeScenario}
                aria-label="Switch Virtual Prius Bench scenario"
                onChange={(e) => void startScenario(e.target.value as SimScenarioId)}
              >
                {SIM_SCENARIOS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            )}
            <button type="button" className="btn btn-sm" onClick={() => setConnectOpen(true)}>
              <PlugZap size={13} />
              {transportMode === 'simulator' ? 'Pair Real OBD-II' : 'Adapter Setup'}
            </button>
          </div>
        </div>

        {activeTab === 'blocks' && (
          <BlockMonitorView
            snapshot={snapshot}
            transportMode={transportMode}
            simLoad={simLoad}
            onChangeSimLoad={handleChangeSimLoad}
            onOpenConnect={() => setConnectOpen(true)}
          />
        )}

        {activeTab === 'load' && (
          <LoadTestView
            snapshot={snapshot}
            transportMode={transportMode}
            onChangeSimLoad={handleChangeSimLoad}
            onOpenConnect={() => setConnectOpen(true)}
          />
        )}

        {activeTab === 'fan' && (
          <CoolingFanView
            snapshot={snapshot}
            generation={generation}
            isConnected={isConnected}
            manualFanSpeed={manualFanSpeed}
            autoThermalEnabled={autoThermalEnabled}
            targetTempC={targetTempC}
            lastFanAck={lastFanAck}
            onSetManualFan={(step) => void handleSetManualFan(step)}
            onToggleAutoThermal={(on) => void handleToggleAutoThermal(on)}
            onChangeTargetTemp={setTargetTempC}
            onOpenConnect={() => setConnectOpen(true)}
          />
        )}

        {activeTab === 'faults' && (
          <HvFaultsView
            dtcs={dtcs}
            isConnected={isConnected}
            transportMode={transportMode}
            scanning={scanningDtcs}
            clearing={clearingDtcs}
            clearFeedback={clearFeedback}
            frameLog={frameLog}
            onScanDtcs={() => runDtcScan(generation)}
            onClearDtcs={handleClearDtcs}
            onSendManualCmd={handleSendManualCmd}
            onClearLog={() => setFrameLog([])}
            onOpenConnect={() => setConnectOpen(true)}
          />
        )}

        {activeTab === 'recondition' && <ReconditionView snapshot={snapshot} />}
      </main>

      {/* Mobile Bottom Navigation Bar */}
      <nav className="mobile-nav" aria-label="Mobile diagnostic navigation">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              className={`mobile-nav-btn ${activeTab === item.id ? 'active' : ''}`}
              onClick={() => setActiveTab(item.id)}
            >
              <Icon size={18} />
              <span>{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>

      {/* Connection & Virtual Bench Modal */}
      {connectOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Connect Prius OBD-II Adapter"
          onClick={(e) => {
            if (e.target === e.currentTarget) setConnectOpen(false);
          }}
        >
          <div className="modal-sheet">
            <div className="modal-head">
              <h2>Connect 2008–2015 Prius OBD-II</h2>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setConnectOpen(false)}
                aria-label="Close connection dialog"
              >
                <X size={15} />
              </button>
            </div>

            {connectError && (
              <div className="callout callout-danger" style={{ marginBottom: 12 }}>
                <span>{connectError}</span>
              </div>
            )}

            <div style={{ fontSize: 12, fontWeight: 600, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
              Real Vehicle OBD-II Adapters (ISO 15765-4 CAN · 500 kbps)
            </div>
            <div className="connect-option-grid">
              <button
                type="button"
                className="connect-card"
                disabled={connectBusy}
                onClick={() => void handleConnectBluetooth()}
              >
                <span className="connect-card-title">
                  <Bluetooth size={15} className="text-cyan" />
                  Bluetooth LE ELM327
                </span>
                <span className="connect-card-desc">
                  Veepeak OBDCheck BLE, Vgate iCar Pro, OBDLink CX (Chrome/Edge &amp; Android APK native BLE).
                </span>
              </button>

              <button
                type="button"
                className="connect-card"
                disabled={connectBusy || !priusEngine.isWebSerialAvailable()}
                onClick={() => void handleConnectSerial(115200)}
              >
                <span className="connect-card-title">
                  <Usb size={15} className="text-cyan" />
                  USB / Serial (115200 baud)
                </span>
                <span className="connect-card-desc">
                  OBDLink SX/EX, STN1110, or USB ELM327 cable on desktop Chrome/Edge.
                </span>
              </button>

              <button
                type="button"
                className="connect-card"
                disabled={connectBusy || !priusEngine.isWebSerialAvailable()}
                onClick={() => void handleConnectSerial(38400)}
              >
                <span className="connect-card-title">
                  <Usb size={15} className="text-secondary" />
                  USB / Serial (38400 baud)
                </span>
                <span className="connect-card-desc">
                  Classic FTDI / CH340 ELM327 v1.5 USB adapters running at 38.4 kbps.
                </span>
              </button>

              {isConnected && (
                <button
                  type="button"
                  className="connect-card"
                  disabled={connectBusy}
                  onClick={() => void handleDisconnect()}
                >
                  <span className="connect-card-title text-critical">
                    <X size={15} />
                    Disconnect Active Session
                  </span>
                  <span className="connect-card-desc">
                    Close active Bluetooth / Serial link or stop the Virtual Prius Bench.
                  </span>
                </button>
              )}
            </div>

            <div
              style={{
                fontSize: 12,
                fontWeight: 600,
                textTransform: 'uppercase',
                color: 'var(--text-muted)',
                marginTop: 18,
              }}
            >
              Virtual Prius HV Bench Simulator (Exact Toyota Hex Frames)
            </div>
            <div className="connect-option-grid">
              {SIM_SCENARIOS.map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  className="connect-card"
                  disabled={connectBusy}
                  onClick={() => void startScenario(sc.id)}
                >
                  <span className="connect-card-title">
                    <Cpu size={14} className="text-healthy" />
                    {sc.title}
                  </span>
                  <span className="connect-card-desc">
                    <strong>{sc.genLabel}:</strong> {sc.desc}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
