import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BatteryCharging,
  CheckCircle2,
  Fan,
  Gauge,
  Thermometer,
  Zap,
} from 'lucide-react';
import { analyzePriusPack } from '../prius/protocol';
import type {
  PriusBlockReading,
  PriusPackSnapshot,
  SimDriveLoad,
  TransportMode,
} from '../prius/types';

interface BlockMonitorViewProps {
  snapshot: PriusPackSnapshot | null;
  transportMode: TransportMode;
  simLoad: SimDriveLoad;
  onChangeSimLoad: (load: SimDriveLoad) => void;
  onOpenConnect: () => void;
}

function getBlockZone(block: number): string {
  if (block >= 6 && block <= 9) return 'Center of HV Pack (Highest Thermal Stress)';
  if (block <= 3 || block >= 12) return 'Outer End of HV Pack (Coolest Airflow)';
  return 'Mid-Pack Region';
}

function getBlockHealthClass(
  b: PriusBlockReading,
  avgV: number,
  avgR: number | null
): 'healthy' | 'caution' | 'critical' {
  const drop = avgV - b.voltageV;
  const irDelta = avgR !== null && b.resistanceMOhm !== null ? b.resistanceMOhm - avgR : 0;
  if (drop >= 0.7 || b.voltageV < 13.4 || (b.resistanceMOhm !== null && b.resistanceMOhm >= 34)) {
    return 'critical';
  }
  if (drop >= 0.25 || irDelta >= 4 || (b.resistanceMOhm !== null && b.resistanceMOhm >= 27)) {
    return 'caution';
  }
  return 'healthy';
}

export function BlockMonitorView({
  snapshot,
  transportMode,
  simLoad,
  onChangeSimLoad,
  onOpenConnect,
}: BlockMonitorViewProps) {
  const [selectedBlockNum, setSelectedBlockNum] = useState<number>(8);

  if (!snapshot) {
    return (
      <section className="panel" aria-label="No telemetry connected">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">
              <BatteryCharging size={18} />
              14-Block HV Battery Live Telemetry
            </h2>
            <p className="panel-subtitle">
              Connect an ELM327 Bluetooth LE / USB OBD-II adapter in READY mode or launch the
              Virtual Prius Bench to inspect all 14 NiMH module pairs (168 cells).
            </p>
          </div>
          <button type="button" className="btn btn-primary" onClick={onOpenConnect}>
            Connect Prius / Bench
          </button>
        </div>
      </section>
    );
  }

  const diag = analyzePriusPack(snapshot);
  const selectedBlock =
    snapshot.blocks.find((b) => b.block === selectedBlockNum) ?? snapshot.blocks[0];

  // Tightly scaled chart window so small 0.15-0.30 V imbalances stand out visually
  const minScaleV = Math.min(13.2, Math.floor((diag.minV - 0.5) * 2) / 2);
  const maxScaleV = Math.max(16.6, Math.ceil((diag.maxV + 0.4) * 2) / 2);
  const scaleSpan = Math.max(1.5, maxScaleV - minScaleV);

  const pctForV = (v: number) =>
    Math.max(6, Math.min(100, ((v - minScaleV) / scaleSpan) * 100));

  const avgLinePct = pctForV(diag.avgV);

  const currentTone =
    snapshot.currentA > 4
      ? 'text-healthy'
      : snapshot.currentA < -40
        ? 'text-critical'
        : snapshot.currentA < -12
          ? 'text-caution'
          : 'text-cyan';

  const currentState =
    snapshot.currentA > 4
      ? 'Regen Charging'
      : snapshot.currentA < -40
        ? 'Heavy Discharge'
        : snapshot.currentA < -8
          ? 'EV / Assist Load'
          : 'Idle / Ready';

  const tempTone =
    snapshot.maxTempC === null
      ? ''
      : snapshot.maxTempC >= 40
        ? 'text-critical'
        : snapshot.maxTempC >= 35
          ? 'text-caution'
          : 'text-healthy';

  const gradeTone =
    diag.status === 'critical'
      ? 'text-critical'
      : diag.status === 'caution'
        ? 'text-caution'
        : 'text-healthy';

  return (
    <>
      {/* Top 6-KPI Telemetry Strip */}
      <section className="kpi-grid" aria-label="Pack live KPIs">
        <div className="kpi-tile">
          <div className="kpi-label">
            <span>Pack Voltage</span>
            <Zap size={13} />
          </div>
          <div className="kpi-value mono">{snapshot.packVoltageV.toFixed(1)} V</div>
          <div className="kpi-sub mono">
            Avg {diag.avgV.toFixed(2)} V / blk
          </div>
        </div>

        <div className="kpi-tile">
          <div className="kpi-label">
            <span>HV Current</span>
            <Activity size={13} />
          </div>
          <div className={`kpi-value mono ${currentTone}`}>
            {snapshot.currentA > 0 ? '+' : ''}
            {snapshot.currentA.toFixed(1)} A
          </div>
          <div className="kpi-sub">
            {currentState} ({snapshot.powerKw.toFixed(1)} kW)
          </div>
        </div>

        <div className="kpi-tile">
          <div className="kpi-label">
            <span>State of Charge</span>
            <BatteryCharging size={13} />
          </div>
          <div className="kpi-value mono">{snapshot.socPct.toFixed(1)}%</div>
          <div className="kpi-sub mono">
            ΔSOC: {snapshot.deltaSocPct !== null ? `${snapshot.deltaSocPct.toFixed(1)}%` : '—'}
          </div>
        </div>

        <div className="kpi-tile">
          <div className="kpi-label">
            <span>Peak Pack Temp</span>
            <Thermometer size={13} />
          </div>
          <div className={`kpi-value mono ${tempTone}`}>
            {snapshot.maxTempC !== null ? `${snapshot.maxTempC.toFixed(1)} °C` : '—'}
          </div>
          <div className="kpi-sub">
            <Fan size={11} style={{ verticalAlign: '-1px', marginRight: 4 }} />
            Fan Step {snapshot.fanSpeed}/6
            {snapshot.intakeTempC !== null ? ` · In ${snapshot.intakeTempC.toFixed(0)}°C` : ''}
          </div>
        </div>

        <div className="kpi-tile">
          <div className="kpi-label">
            <span>14-Block Spread</span>
            <Gauge size={13} />
          </div>
          <div className={`kpi-value mono ${gradeTone}`}>Δ {diag.deltaV.toFixed(2)} V</div>
          <div className="kpi-sub mono">
            Low B{String(diag.minBlock).padStart(2, '0')} · High B{String(diag.maxBlock).padStart(2, '0')}
          </div>
        </div>

        <div className="kpi-tile">
          <div className="kpi-label">
            <span>Aux 12V / Health</span>
          </div>
          <div className={`kpi-value ${gradeTone}`}>
            Grade {diag.grade}
          </div>
          <div className="kpi-sub mono">
            12V Aux: {snapshot.aux12V !== null ? `${snapshot.aux12V.toFixed(2)} V` : '—'}
          </div>
        </div>
      </section>

      {/* 14-Block Live Bar Chart */}
      <section className="panel" aria-label="14-block voltage and resistance monitor">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">
              <BatteryCharging size={18} />
              14-Block NiMH Cell Voltage &amp; Internal Resistance
            </h2>
            <p className="panel-subtitle">
              28 modules · 168 NiMH cells · Scale {minScaleV.toFixed(1)} V–{maxScaleV.toFixed(1)} V
              (dashed line = pack avg {diag.avgV.toFixed(2)} V). Click any block to inspect module pair.
            </p>
          </div>

          {transportMode === 'simulator' && (
            <div className="sim-controls-row" role="group" aria-label="Simulated driving load">
              <span className="text-muted" style={{ fontSize: 12 }}>Sim Load:</span>
              {(
                [
                  { id: 'idle', label: 'Idle' },
                  { id: 'drive_load', label: 'Drive (-34 A)' },
                  { id: 'brake_load_test', label: 'Load Test (-62 A)' },
                  { id: 'regen', label: 'Regen (+32 A)' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`load-pill ${simLoad === opt.id ? 'active' : ''}`}
                  onClick={() => onChangeSimLoad(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="blocks-chart-wrap">
          <div className="blocks-chart">
            {snapshot.blocks.map((b) => {
              const healthCls = getBlockHealthClass(b, diag.avgV, diag.avgR);
              const isMin = b.block === diag.minBlock && diag.deltaV >= 0.15;
              const isMax = b.block === diag.maxBlock && diag.deltaV >= 0.15;
              const isSelected = selectedBlock?.block === b.block;

              return (
                <button
                  key={b.block}
                  type="button"
                  className={`block-col ${isSelected ? 'selected' : ''}`}
                  onClick={() => setSelectedBlockNum(b.block)}
                  aria-label={`Block ${b.block} (${b.modulesLabel}): ${b.voltageV.toFixed(2)} volts`}
                >
                  <span
                    className={`block-marker ${
                      isMin ? 'text-critical' : isMax ? 'text-cyan' : ''
                    }`}
                  >
                    {isMin ? 'LOW' : isMax ? 'HIGH' : ''}
                  </span>
                  <span className="block-voltage-readout">{b.voltageV.toFixed(2)}</span>
                  <div className="block-bar-track">
                    <div
                      className="block-avg-line"
                      style={{ bottom: `${avgLinePct}%` }}
                      title={`Pack average ${diag.avgV.toFixed(2)} V`}
                    />
                    <div
                      className={`block-bar-fill ${healthCls}`}
                      style={{ height: `${pctForV(b.voltageV)}%` }}
                    />
                  </div>
                  <span className="block-id-label">
                    B{String(b.block).padStart(2, '0')}
                  </span>
                  <span className="block-ir-label">
                    {b.resistanceMOhm !== null ? `${b.resistanceMOhm}mΩ` : '—'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Selected Block Detail Bar */}
        {selectedBlock && (
          <div className="block-inspector">
            <div>
              <strong style={{ fontSize: 14 }}>
                Block #{selectedBlock.block} · {selectedBlock.modulesLabel}
              </strong>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                {getBlockZone(selectedBlock.block)} · Toyota Weak-Block Code:{' '}
                <span className="mono">P{3010 + selectedBlock.block}</span>
              </div>
            </div>
            <div className="inspector-metrics">
              <div className="inspector-stat">
                <span>Live Voltage</span>
                <strong>{selectedBlock.voltageV.toFixed(2)} V</strong>
              </div>
              <div className="inspector-stat">
                <span>Vs Pack Avg</span>
                <strong
                  className={
                    selectedBlock.voltageV - diag.avgV <= -0.35
                      ? 'text-critical'
                      : selectedBlock.voltageV - diag.avgV <= -0.15
                        ? 'text-caution'
                        : 'text-healthy'
                  }
                >
                  {selectedBlock.voltageV - diag.avgV >= 0 ? '+' : ''}
                  {(selectedBlock.voltageV - diag.avgV).toFixed(2)} V
                </strong>
              </div>
              <div className="inspector-stat">
                <span>ECU Internal R</span>
                <strong>
                  {selectedBlock.resistanceMOhm !== null
                    ? `${selectedBlock.resistanceMOhm} mΩ`
                    : '—'}
                </strong>
              </div>
              <div className="inspector-stat">
                <span>Charge / Discharge Cap</span>
                <strong>
                  {snapshot.chargeLimitKw !== null ? `${snapshot.chargeLimitKw.toFixed(0)}` : '—'} /{' '}
                  {snapshot.dischargeLimitKw !== null
                    ? `${snapshot.dischargeLimitKw.toFixed(0)} kW`
                    : '—'}
                </strong>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Live Pack Diagnosis Summary */}
      <section className="panel" aria-label="Live HV pack diagnosis">
        <div className="diagnosis-layout">
          <div className="grade-box">
            <span className="kpi-label">Pack Grade</span>
            <span className={`grade-letter ${gradeTone}`}>{diag.grade}</span>
            <span className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              {diag.healthScore} / 100
            </span>
          </div>

          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span
                className={`badge ${
                  diag.status === 'critical'
                    ? 'badge-critical'
                    : diag.status === 'caution'
                      ? 'badge-caution'
                      : 'badge-healthy'
                }`}
              >
                {diag.status === 'healthy' ? (
                  <CheckCircle2 size={12} />
                ) : (
                  <AlertTriangle size={12} />
                )}
                {diag.status}
              </span>
              <h3 style={{ margin: 0, fontSize: 16, fontFamily: 'var(--font-display)' }}>
                {diag.headline}
              </h3>
            </div>
            <ul className="diagnosis-list">
              {diag.details.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>
    </>
  );
}
