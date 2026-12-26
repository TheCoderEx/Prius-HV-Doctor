import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Download,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import type { PriusPackSnapshot, ReconditionCycleLog } from '../prius/types';

interface ReconditionViewProps {
  snapshot: PriusPackSnapshot | null;
}

const SAFETY_STEPS = [
  {
    id: 'nimh-verify',
    title: 'Confirm Standard NiMH Pack (NOT 2012–2015 Prius Plug-In Li-Ion)',
    detail:
      'Grid-charge top-balancing (~350 mA overcharge equalization) is ONLY for 28-module NiMH packs. Never trickle-overcharge a Lithium-Ion plug-in hybrid pack.',
  },
  {
    id: 'ppe-gloves',
    title: 'Wear Class 0 (1000 V) Insulated Lineman Gloves & Remove Metal Jewelry',
    detail:
      'A 2008–2015 Prius HV battery carries ~201–240 V DC lethal potential even when removed from the car.',
  },
  {
    id: 'service-plug',
    title: 'Pull Orange HV Service Plug & Wait 5 Minutes',
    detail:
      'Flip the orange lever 90° and pull straight out. Wait 5+ minutes for inverter bus capacitors to bleed below 10 V DC before touching busbars.',
  },
  {
    id: 'busbars-harness',
    title: 'Clean All 28 Copper Busbars & Inspect Orange Voltage-Sense Connector',
    detail:
      'Green copper sulfate corrosion adds phantom milliohms to ECU readings. Soak corroded nuts/busbars in vinegar + rinse + dry, or replace with nickel-plated busbars.',
  },
  {
    id: 'fan-running',
    title: 'Keep HV Cooling Fan Running During Entire Grid Charge',
    detail:
      'NiMH top-balancing converts excess energy into gentle heat once cells reach 100% SOC. Run a 12 V supply or Fan Speed 4–6 to prevent center modules from overheating.',
  },
];

const CYCLE_PRESETS = [
  { cycle: 1, targetV: 134, label: 'Cycle 1 · 134 V (0.80 V/cell)', desc: 'Initial deep-discharge equalization' },
  { cycle: 2, targetV: 100, label: 'Cycle 2 · 100 V (0.60 V/cell)', desc: 'Breaks NiMH voltage depression crystals' },
  { cycle: 3, targetV: 84, label: 'Cycle 3 · 84 V (0.50 V/cell)', desc: 'Final deep restoration + 350 mA top-balance' },
];

export function ReconditionView({ snapshot }: ReconditionViewProps) {
  const [safetyDone, setSafetyDone] = useState<Record<string, boolean>>(() => {
    try {
      const saved = localStorage.getItem('prius-hv-recond-safety');
      return saved ? (JSON.parse(saved) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });

  const [cycles, setCycles] = useState<ReconditionCycleLog[]>(() => {
    try {
      const saved = localStorage.getItem('prius-hv-recond-cycles');
      return saved ? (JSON.parse(saved) as ReconditionCycleLog[]) : [];
    } catch {
      return [];
    }
  });

  const [cycleNumber, setCycleNumber] = useState<number>(1);
  const [targetDischargeV, setTargetDischargeV] = useState<string>('134');
  const [endDischargeV, setEndDischargeV] = useState<string>('134.2');
  const [topBalancePeakV, setTopBalancePeakV] = useState<string>('241.5');
  const [postDeltaV, setPostDeltaV] = useState<string>('0.18');
  const [notes, setNotes] = useState<string>('');

  const persistCycles = (next: ReconditionCycleLog[]) => {
    setCycles(next);
    try {
      localStorage.setItem('prius-hv-recond-cycles', JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const toggleSafety = (id: string) => {
    setSafetyDone((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        localStorage.setItem('prius-hv-recond-safety', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const applyPreset = (cycle: number, targetV: number) => {
    setCycleNumber(cycle);
    setTargetDischargeV(String(targetV));
    setEndDischargeV(String(targetV));
  };

  const handleAddCycle = (e: FormEvent) => {
    e.preventDefault();
    const entry: ReconditionCycleLog = {
      id: `${Date.now()}`,
      cycleNumber,
      date: new Date().toLocaleDateString('en-US'),
      targetDischargeV: Number(targetDischargeV) || 134,
      endDischargeV: Number(endDischargeV) || 134,
      topBalancePeakV: Number(topBalancePeakV) || 240,
      postDeltaV: Number(postDeltaV) || 0,
      notes: notes.trim() || '350 mA grid charge plateau stabilized for 4+ hrs.',
    };
    const next = [...cycles, entry];
    persistCycles(next);
    setCycleNumber(Math.min(3, cycleNumber + 1));
    setNotes('');
  };

  const removeCycle = (id: string) => {
    persistCycles(cycles.filter((c) => c.id !== id));
  };

  const exportLog = () => {
    const lines = [
      'PRIUS HV DOCTOR — 2008–2015 NiMH 3-CYCLE RECONDITIONING LOG',
      `Exported: ${new Date().toLocaleString()}`,
      '',
      'Cycle | Date       | Target V | End Disch V | Top-Bal Peak V | Post ΔV | Notes',
      '------+------------+----------+-------------+----------------+---------+------',
      ...cycles.map(
        (c) =>
          `#${c.cycleNumber}    | ${c.date.padEnd(10)} | ${String(c.targetDischargeV).padStart(7)}V | ${c.endDischargeV.toFixed(1).padStart(10)}V | ${c.topBalancePeakV.toFixed(1).padStart(13)}V | ${c.postDeltaV.toFixed(2).padStart(6)}V | ${c.notes}`
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'prius-nimh-reconditioning-log.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  const liveSpread =
    snapshot && snapshot.blocks.length > 0
      ? Number(
          (
            Math.max(...snapshot.blocks.map((b) => b.voltageV)) -
            Math.min(...snapshot.blocks.map((b) => b.voltageV))
          ).toFixed(2)
        )
      : null;

  return (
    <>
      <div className="callout callout-danger">
        <ShieldAlert size={20} className="text-critical" style={{ flexShrink: 0 }} />
        <div>
          <strong>High-Voltage NiMH Reconditioning Warning (2008–2015 Standard Prius Only):</strong>{' '}
          A Prius HV battery pack stores lethal ~201–240 V DC. Software OBD-II commands alone cannot
          chemically regenerate shorted cells — real capacity restoration requires low-current
          (~350 mA) grid-charger top-balancing + 3 controlled discharge cycles after replacing any
          module with a shorted cell (~1.2 V permanent rest drop).{' '}
          <strong>Never grid-charge a 2012–2015 Prius Plug-In (Li-Ion) pack.</strong>
        </div>
      </div>

      <div className="section-grid-2">
        {/* Safety & Preparation Checklist */}
        <section className="panel" aria-label="HV safety and preparation checklist">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">
                <AlertTriangle size={18} className="text-caution" />
                Pre-Reconditioning Safety &amp; Busbar Checklist
              </h2>
              <p className="panel-subtitle">
                Complete all 5 checks before attaching a 240 V / 350 mA grid charger harness.
              </p>
            </div>
          </div>

          <div className="checklist">
            {SAFETY_STEPS.map((step) => {
              const checked = Boolean(safetyDone[step.id]);
              return (
                <label key={step.id} className={`check-item ${checked ? 'checked' : ''}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSafety(step.id)}
                  />
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{step.title}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                      {step.detail}
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
        </section>

        {/* 3-Cycle Discharge & Top-Balance Logger */}
        <section className="panel" aria-label="3-Cycle NiMH Reconditioning Tracker">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">
                <RefreshCw size={18} />
                3-Cycle Discharge &amp; Top-Balance Logger
              </h2>
              <p className="panel-subtitle">
                Log each discharge/charge cycle. Live pack spread right now:{' '}
                <strong className="mono text-cyan">
                  {liveSpread !== null ? `Δ ${liveSpread.toFixed(2)} V` : 'Not connected'}
                </strong>
                .
              </p>
            </div>
            {cycles.length > 0 && (
              <button type="button" className="btn btn-sm" onClick={exportLog}>
                <Download size={13} />
                Export Log
              </button>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
            {CYCLE_PRESETS.map((p) => (
              <button
                key={p.cycle}
                type="button"
                className={`load-pill ${cycleNumber === p.cycle ? 'active' : ''}`}
                onClick={() => applyPreset(p.cycle, p.targetV)}
                title={p.desc}
              >
                {p.label}
              </button>
            ))}
          </div>

          <form onSubmit={handleAddCycle} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="form-grid">
              <label className="field-label">
                <span>Cycle #</span>
                <input
                  type="number"
                  min={1}
                  max={6}
                  className="text-input mono"
                  value={cycleNumber}
                  onChange={(e) => setCycleNumber(Number(e.target.value))}
                />
              </label>

              <label className="field-label">
                <span>End Discharge (V)</span>
                <input
                  type="number"
                  step="0.1"
                  className="text-input mono"
                  value={endDischargeV}
                  onChange={(e) => setEndDischargeV(e.target.value)}
                />
              </label>

              <label className="field-label">
                <span>Top-Bal Peak (V)</span>
                <input
                  type="number"
                  step="0.1"
                  className="text-input mono"
                  value={topBalancePeakV}
                  onChange={(e) => setTopBalancePeakV(e.target.value)}
                />
              </label>

              <label className="field-label">
                <span>Post-Cycle ΔV</span>
                <input
                  type="number"
                  step="0.01"
                  className="text-input mono"
                  value={postDeltaV}
                  onChange={(e) => setPostDeltaV(e.target.value)}
                />
              </label>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                type="text"
                className="text-input"
                style={{ flex: '1 1 220px' }}
                placeholder="Notes (e.g. replaced Mod 15 & 16, peak plateau reached 242.1 V after 18 hrs)..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
              <button type="submit" className="btn btn-emerald" style={{ flexShrink: 0 }}>
                <Plus size={15} />
                Log Cycle
              </button>
            </div>
          </form>
        </section>
      </div>

      {cycles.length > 0 && (
        <section className="panel" aria-label="Logged NiMH Reconditioning Cycles">
          <div className="panel-header">
            <div>
              <h3 className="panel-title">Recorded Reconditioning Cycles ({cycles.length})</h3>
              <p className="panel-subtitle">
                Saved locally on this device — compare Post-Cycle ΔV across Cycles 1–3 to track pack recovery.
              </p>
            </div>
            <button type="button" className="btn btn-sm" onClick={exportLog}>
              <Download size={13} />
              Export Log (.txt)
            </button>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Cycle</th>
                  <th>Date</th>
                  <th>End Disch</th>
                  <th>Top Peak</th>
                  <th>Post ΔV</th>
                  <th>Notes</th>
                  <th aria-label="Remove entry" />
                </tr>
              </thead>
              <tbody>
                {cycles.map((c) => (
                  <tr key={c.id}>
                    <td className="mono">
                      <strong>#{c.cycleNumber}</strong>
                    </td>
                    <td className="mono">{c.date}</td>
                    <td className="mono">{c.endDischargeV.toFixed(1)} V</td>
                    <td className="mono text-healthy">{c.topBalancePeakV.toFixed(1)} V</td>
                    <td className="mono">{c.postDeltaV.toFixed(2)} V</td>
                    <td style={{ whiteSpace: 'normal', minWidth: 180 }}>{c.notes}</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => removeCycle(c.id)}
                        aria-label={`Delete cycle ${c.cycleNumber}`}
                      >
                        <Trash2 size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
