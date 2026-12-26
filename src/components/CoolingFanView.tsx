import { useState } from 'react';
import {
  CheckSquare,
  Fan,
  Radio,
  ShieldCheck,
  Thermometer,
  Wind,
} from 'lucide-react';
import {
  buildFanSpeedCommand,
  computeRecommendedFanSpeed,
  estimateThermalLifeMultiplier,
} from '../prius/protocol';
import type { PriusGeneration, PriusPackSnapshot } from '../prius/types';

interface CoolingFanViewProps {
  snapshot: PriusPackSnapshot | null;
  generation: PriusGeneration;
  isConnected: boolean;
  manualFanSpeed: 0 | 1 | 2 | 3 | 4 | 5 | 6 | null;
  autoThermalEnabled: boolean;
  targetTempC: number;
  lastFanAck: string;
  onSetManualFan: (speed: 0 | 1 | 2 | 3 | 4 | 5 | 6) => void;
  onToggleAutoThermal: (enabled: boolean) => void;
  onChangeTargetTemp: (tempC: number) => void;
  onOpenConnect: () => void;
}

const FAN_STEPS: Array<{ step: 0 | 1 | 2 | 3 | 4 | 5 | 6; label: string; desc: string }> = [
  { step: 0, label: 'Auto', desc: 'OEM ECU' },
  { step: 1, label: '1', desc: 'Whisper' },
  { step: 2, label: '2', desc: 'Low' },
  { step: 3, label: '3', desc: 'Medium' },
  { step: 4, label: '4', desc: 'High' },
  { step: 5, label: '5', desc: 'Turbo' },
  { step: 6, label: '6', desc: 'MAX 100%' },
];

const MAINTENANCE_ITEMS = [
  {
    id: 'intake-grille',
    title: 'Clean Right-Rear Passenger Seat Intake Grille',
    detail:
      'Vacuum lint, dust, and pet hair off the plastic air vent next to the right-rear seat cushion. Never block it with seat covers or bags.',
  },
  {
    id: 'blower-wheel',
    title: 'Clean Squirrel-Cage HV Blower Fan Blades',
    detail:
      'Remove right trunk trim panel (3 bolts on Gen 2/Gen 3) and brush compacted dust out of the fan vanes. A clogged wheel cuts airflow by 60%+.',
  },
  {
    id: 'gen3-filter',
    title: 'Inspect / Wash Gen 3 Clip-On Intake Filter (2010–2015)',
    detail:
      'Many 2010–2015 Priuses accept Toyota snap-on intake screen (G92DH-47010). Wash and dry thoroughly every oil change.',
  },
  {
    id: 'cabin-ac',
    title: 'Run Cabin A/C in Summer (Pack Uses Cabin Air)',
    detail:
      'Toyota cools the HV battery exclusively using cabin air. Running A/C at 22–24 °C with HV Fan Speed 4–6 drops center-block temp by 8–12 °C.',
  },
];

export function CoolingFanView({
  snapshot,
  generation,
  isConnected,
  manualFanSpeed,
  autoThermalEnabled,
  targetTempC,
  lastFanAck,
  onSetManualFan,
  onToggleAutoThermal,
  onChangeTargetTemp,
  onOpenConnect,
}: CoolingFanViewProps) {
  const [checked, setChecked] = useState<Record<string, boolean>>(() => {
    try {
      const saved = localStorage.getItem('prius-hv-fan-checklist');
      return saved ? (JSON.parse(saved) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });

  const toggleCheck = (id: string) => {
    setChecked((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        localStorage.setItem('prius-hv-fan-checklist', JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

  const maxTemp = snapshot?.maxTempC ?? 38.0;
  const recommendedAutoStep = computeRecommendedFanSpeed(maxTemp, targetTempC);
  const activeCommandStep =
    autoThermalEnabled
      ? recommendedAutoStep
      : manualFanSpeed !== null
        ? manualFanSpeed
        : 0;
  const cmdSpec = buildFanSpeedCommand(generation, activeCommandStep);
  const lifeMultiplier = estimateThermalLifeMultiplier(42, targetTempC);

  const sensorBars = [
    { label: 'Cabin Air Intake', value: snapshot?.intakeTempC ?? null, isCenter: false },
    { label: 'Pack Sensor 1 (Left End · Blocks 1–4)', value: snapshot?.tempsC[0] ?? null, isCenter: false },
    { label: 'Pack Sensor 2 (Center · Blocks 6–9)', value: snapshot?.tempsC[1] ?? null, isCenter: true },
    { label: 'Pack Sensor 3 (Right End · Blocks 11–14)', value: snapshot?.tempsC[2] ?? null, isCenter: false },
  ];

  const tempColor = (v: number) =>
    v >= 40 ? 'var(--accent-crimson)' : v >= 35 ? 'var(--accent-amber)' : 'var(--accent-emerald)';

  return (
    <>
      <div className="section-grid-2">
        {/* Manual Fan Override Panel */}
        <section className="panel" aria-label="HV Cooling Fan Speed Override">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">
                <Fan size={18} />
                HV Cooling Fan Active Override
              </h2>
              <p className="panel-subtitle">
                Toyota Mode 30 Active Test ({cmdSpec.header} → <span className="mono">{cmdSpec.cmd}</span>).
                Keep-alive refreshes automatically every 2.5s so the ECU holds your speed.
              </p>
            </div>
            {!isConnected && (
              <button type="button" className="btn btn-primary btn-sm" onClick={onOpenConnect}>
                Connect
              </button>
            )}
          </div>

          <div className="fan-speed-grid" role="group" aria-label="Manual cooling fan speed steps">
            {FAN_STEPS.map((f) => {
              const isSelected = !autoThermalEnabled && (manualFanSpeed ?? 0) === f.step;
              return (
                <button
                  key={f.step}
                  type="button"
                  disabled={!isConnected}
                  className={`fan-step-btn ${
                    isSelected ? (f.step >= 4 ? 'active-high' : 'active') : ''
                  }`}
                  onClick={() => onSetManualFan(f.step)}
                >
                  <span className="fan-step-num">{f.label}</span>
                  <span className="fan-step-sub">{f.desc}</span>
                </button>
              );
            })}
          </div>

          <div
            className="callout callout-info"
            style={{ marginTop: 14, justifyContent: 'space-between', alignItems: 'center' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Radio size={16} style={{ color: 'var(--accent-cyan)', flexShrink: 0 }} />
              <div>
                <div className="mono" style={{ fontSize: 12.5 }}>
                  Active Frame: <strong>{cmdSpec.header} → {cmdSpec.cmd}</strong>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {lastFanAck || 'Tap Speed 1–6 to command the HV blower directly (0 restores OEM Auto).'}
                </div>
              </div>
            </div>
            <span className="badge badge-info mono">
              Live Fan: {snapshot ? `${snapshot.fanSpeed}/6` : '—'}
            </span>
          </div>
        </section>

        {/* Smart Thermal Auto-Fan Mode */}
        <section className="panel" aria-label="Smart Thermal Auto-Fan Controller">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">
                <Wind size={18} />
                Smart Thermal Auto-Fan Curve
              </h2>
              <p className="panel-subtitle">
                Stock 2008–2015 Prius firmware waits until ~38–42 °C to ramp the blower. Enable
                Auto-Fan to keep center NiMH cells cool proactively.
              </p>
            </div>
            <button
              type="button"
              disabled={!isConnected}
              className={`btn ${autoThermalEnabled ? 'btn-emerald' : ''}`}
              onClick={() => onToggleAutoThermal(!autoThermalEnabled)}
            >
              {autoThermalEnabled ? 'Auto-Fan Active' : 'Enable Auto-Fan'}
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <div className="temp-row-head" style={{ marginBottom: 6 }}>
                <span>Target Peak Pack Temperature</span>
                <strong className="mono text-cyan">{targetTempC} °C ({Math.round(targetTempC * 1.8 + 32)} °F)</strong>
              </div>
              <input
                type="range"
                min={28}
                max={36}
                step={1}
                value={targetTempC}
                onChange={(e) => onChangeTargetTemp(Number(e.target.value))}
                className="range-slider"
                aria-label="Target peak HV battery temperature in Celsius"
              />
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 11,
                  color: 'var(--text-muted)',
                  marginTop: 3,
                }}
              >
                <span>28 °C (Aggressive Cooling)</span>
                <span>32 °C (Recommended)</span>
                <span>36 °C (Quiet)</span>
              </div>
            </div>

            <div className="callout">
              <ShieldCheck size={18} style={{ color: 'var(--accent-emerald)', flexShrink: 0 }} />
              <div>
                <strong>Arrhenius Thermal Benefit:</strong> Holding center cells at{' '}
                <span className="mono">{targetTempC} °C</span> instead of Toyota&apos;s stock{' '}
                <span className="mono">42 °C</span> summer cruise slows NiMH chemical dry-out by
                roughly <strong className="text-healthy mono">{lifeMultiplier}×</strong>. At current
                pack temp ({maxTemp.toFixed(1)} °C), Auto-Fan targets{' '}
                <strong className="mono">
                  {recommendedAutoStep === 0 ? 'OEM Auto (0)' : `Speed ${recommendedAutoStep}/6`}
                </strong>
                .
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Live 4-Sensor Thermal Map + Maintenance Checklist */}
      <div className="section-grid-2">
        <section className="panel" aria-label="Live HV battery temperature sensors">
          <div className="panel-header">
            <div>
              <h3 className="panel-title">
                <Thermometer size={17} />
                Live 4-Sensor Pack Thermal Profile
              </h3>
              <p className="panel-subtitle">
                Sensor 2 sits in the middle of the 28-module stack where heat accumulates and cells fail first.
              </p>
            </div>
          </div>

          <div className="temp-bar-group">
            {sensorBars.map((s) => {
              const val = s.value;
              const pct = val !== null ? Math.max(8, Math.min(100, ((val - 15) / 40) * 100)) : 0;
              return (
                <div key={s.label} className="temp-row">
                  <div className="temp-row-head">
                    <span>
                      {s.label}
                      {s.isCenter && (
                        <span className="badge badge-caution" style={{ marginLeft: 8 }}>
                          Hot Zone
                        </span>
                      )}
                    </span>
                    <strong className="mono">
                      {val !== null ? `${val.toFixed(1)} °C (${(val * 1.8 + 32).toFixed(0)} °F)` : '—'}
                    </strong>
                  </div>
                  <div className="temp-meter-track">
                    <div
                      className="temp-meter-fill"
                      style={{
                        width: `${pct}%`,
                        background: val !== null ? tempColor(val) : 'var(--border-strong)',
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="panel" aria-label="Prius HV blower cleaning checklist">
          <div className="panel-header">
            <div>
              <h3 className="panel-title">
                <CheckSquare size={17} />
                2008–2015 HV Blower Maintenance Checklist
              </h3>
              <p className="panel-subtitle">
                Saved automatically on this device. Perform once per year to prevent thermal P0A80 failures.
              </p>
            </div>
          </div>

          <div className="checklist">
            {MAINTENANCE_ITEMS.map((item) => {
              const isDone = Boolean(checked[item.id]);
              return (
                <label key={item.id} className={`check-item ${isDone ? 'checked' : ''}`}>
                  <input
                    type="checkbox"
                    checked={isDone}
                    onChange={() => toggleCheck(item.id)}
                  />
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{item.title}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                      {item.detail}
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
        </section>
      </div>
    </>
  );
}
