import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Gauge,
  Play,
  RotateCcw,
  Square,
} from 'lucide-react';
import { evaluateLoadTest } from '../prius/protocol';
import type {
  LoadTestReport,
  PriusPackSnapshot,
  SimDriveLoad,
  TransportMode,
} from '../prius/types';

interface LoadTestViewProps {
  snapshot: PriusPackSnapshot | null;
  transportMode: TransportMode;
  onChangeSimLoad: (load: SimDriveLoad) => void;
  onOpenConnect: () => void;
}

type TestPhase = 'idle' | 'baseline' | 'load' | 'recovery' | 'complete';

const BASELINE_SEC = 3;
const LOAD_SEC = 8;
const RECOVERY_SEC = 4;

export function LoadTestView({
  snapshot,
  transportMode,
  onChangeSimLoad,
  onOpenConnect,
}: LoadTestViewProps) {
  const [phase, setPhase] = useState<TestPhase>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [report, setReport] = useState<LoadTestReport | null>(null);
  const [peakDischargeA, setPeakDischargeA] = useState(0);

  const latestSnapRef = useRef<PriusPackSnapshot | null>(snapshot);
  const restSnapRef = useRef<PriusPackSnapshot | null>(null);
  const peakLoadSnapRef = useRef<PriusPackSnapshot | null>(null);
  const peakCurrentRef = useRef<number>(0);

  useEffect(() => {
    latestSnapRef.current = snapshot;

    if (phase === 'baseline' && snapshot) {
      restSnapRef.current = snapshot;
    }

    if (phase === 'load' && snapshot) {
      const absDischarge = Math.abs(snapshot.currentA);
      if (absDischarge >= Math.abs(peakCurrentRef.current) || !peakLoadSnapRef.current) {
        peakCurrentRef.current = snapshot.currentA;
        peakLoadSnapRef.current = snapshot;
        setPeakDischargeA(absDischarge);
      }
    }
  }, [snapshot, phase]);

  useEffect(() => {
    if (phase === 'idle' || phase === 'complete') return;

    const targetDuration =
      phase === 'baseline' ? BASELINE_SEC : phase === 'load' ? LOAD_SEC : RECOVERY_SEC;

    const timer = window.setInterval(() => {
      setElapsedSec((prev) => {
        const next = Number((prev + 0.25).toFixed(2));
        if (next >= targetDuration) {
          if (phase === 'baseline') {
            if (transportMode === 'simulator') onChangeSimLoad('brake_load_test');
            setPhase('load');
            return 0;
          }
          if (phase === 'load') {
            if (transportMode === 'simulator') onChangeSimLoad('idle');
            setPhase('recovery');
            return 0;
          }
          if (phase === 'recovery') {
            const rest = restSnapRef.current ?? latestSnapRef.current;
            const load = peakLoadSnapRef.current ?? latestSnapRef.current;
            const rec = latestSnapRef.current ?? load;
            if (rest && load && rec) {
              const result = evaluateLoadTest(
                rest,
                load,
                rec,
                peakCurrentRef.current || load.currentA
              );
              setReport(result);
            }
            setPhase('complete');
            return 0;
          }
        }
        return next;
      });
    }, 250);

    return () => window.clearInterval(timer);
  }, [phase, transportMode, onChangeSimLoad]);

  const startTest = () => {
    if (!snapshot) return;
    setReport(null);
    setElapsedSec(0);
    setPeakDischargeA(0);
    restSnapRef.current = snapshot;
    peakLoadSnapRef.current = null;
    peakCurrentRef.current = 0;
    if (transportMode === 'simulator') onChangeSimLoad('idle');
    setPhase('baseline');
  };

  const abortTest = () => {
    if (transportMode === 'simulator') onChangeSimLoad('idle');
    setPhase('idle');
    setElapsedSec(0);
  };

  const downloadReport = () => {
    if (!report) return;
    const lines = [
      `PRIUS HV DOCTOR — 14-BLOCK LOAD & LIFE EXPECTANCY REPORT`,
      `Completed: ${report.completedAt}`,
      `Generation: ${report.generation === 'gen2' ? '2008–2009 Gen 2 (NHW20)' : '2010–2015 Gen 3 (ZVW30)'}`,
      `Grade: ${report.grade} | Estimated Remaining Life: ${report.estimatedLifePct}%`,
      `Peak Discharge Current: ${report.peakCurrentA} A | Max Load Voltage Spread: ${report.maxVoltageSpreadV.toFixed(2)} V`,
      `Verdict: ${report.verdict}`,
      `Recommendation: ${report.recommendation}`,
      ``,
      `Block | Modules    | Rest V | Load V | Sag V | Calc R (mOhm) | ECU R (mOhm) | Recov V | Status`,
      `------+------------+--------+--------+-------+---------------+--------------+---------+-------`,
      ...report.blocks.map(
        (b) =>
          `B${String(b.block).padStart(2, '0')}   | ${b.modulesLabel.padEnd(10)} | ${b.restV.toFixed(2).padStart(6)} | ${b.loadV.toFixed(2).padStart(6)} | ${b.sagV.toFixed(2).padStart(5)} | ${String(b.calculatedIR_mOhm ?? '—').padStart(13)} | ${String(b.ecuIR_mOhm ?? '—').padStart(12)} | ${b.recoveryV.toFixed(2).padStart(7)} | ${b.status.toUpperCase()}`
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `prius-hv-load-report-${report.generation}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const phaseDuration =
    phase === 'baseline' ? BASELINE_SEC : phase === 'load' ? LOAD_SEC : RECOVERY_SEC;
  const progressPct =
    phase === 'complete'
      ? 100
      : phase === 'idle'
        ? 0
        : Math.min(100, (elapsedSec / phaseDuration) * 100);

  return (
    <>
      <section className="panel" aria-label="Guided Prius HV Load Test">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">
              <Gauge size={18} />
              Guided HV Load &amp; Life Expectancy Test
            </h2>
            <p className="panel-subtitle">
              Measures real Ohm&apos;s-Law voltage sag (R = ΔV / ΔI) across all 14 blocks under
              discharge load to expose weak NiMH modules before a P0A80 triangle occurs.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {!snapshot ? (
              <button type="button" className="btn btn-primary" onClick={onOpenConnect}>
                Connect Prius / Bench
              </button>
            ) : phase === 'idle' || phase === 'complete' ? (
              <button type="button" className="btn btn-primary" onClick={startTest}>
                {phase === 'complete' ? <RotateCcw size={15} /> : <Play size={15} />}
                {phase === 'complete' ? 'Run Load Test Again' : 'Start 15s Load Test'}
              </button>
            ) : (
              <button type="button" className="btn btn-danger" onClick={abortTest}>
                <Square size={14} />
                Stop Test
              </button>
            )}
          </div>
        </div>

        {/* 4-Stage Stepper */}
        <div className="phase-stepper">
          <div
            className={`phase-step ${
              phase === 'baseline'
                ? 'active'
                : phase === 'load' || phase === 'recovery' || phase === 'complete'
                  ? 'done'
                  : ''
            }`}
          >
            <span className="phase-step-num">Step 1 · 3s</span>
            <span className="phase-step-title">Rest Baseline</span>
          </div>
          <div
            className={`phase-step ${
              phase === 'load' ? 'active' : phase === 'recovery' || phase === 'complete' ? 'done' : ''
            }`}
          >
            <span className="phase-step-num">Step 2 · 8s</span>
            <span className="phase-step-title">Discharge Load</span>
          </div>
          <div
            className={`phase-step ${
              phase === 'recovery' ? 'active' : phase === 'complete' ? 'done' : ''
            }`}
          >
            <span className="phase-step-num">Step 3 · 4s</span>
            <span className="phase-step-title">Voltage Recovery</span>
          </div>
          <div className={`phase-step ${phase === 'complete' ? 'done active' : ''}`}>
            <span className="phase-step-num">Step 4</span>
            <span className="phase-step-title">Life Report</span>
          </div>
        </div>

        {/* Live Guidance Callout */}
        {phase === 'idle' && (
          <div className="callout callout-info">
            <AlertTriangle size={18} style={{ color: 'var(--accent-cyan)', flexShrink: 0 }} />
            <div>
              <strong>Real-Vehicle Test Procedure (2008–2015 Prius):</strong> Set Parking Brake firmly,
              shift to <strong>D</strong> or <strong>R</strong> with left foot solidly on the brake pedal
              and clear space ahead. During Step 2, gently press the throttle until discharge reaches{' '}
              <span className="mono">-45 A to -70 A</span> (or turn on Max A/C + rear defroster + headlights).
              In <strong>Virtual Prius Bench</strong> mode, this test automatically applies a -62 A simulated
              brake load.
            </div>
          </div>
        )}

        {phase !== 'idle' && phase !== 'complete' && snapshot && (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <strong>
                {phase === 'baseline' && 'Hold idle — capturing resting voltage baseline...'}
                {phase === 'load' &&
                  (transportMode === 'simulator'
                    ? 'Applying -62 A simulated discharge load across 14 blocks...'
                    : 'APPLY LOAD NOW — hold brake firmly and press throttle gently (-50 A target)...')}
                {phase === 'recovery' && 'Release throttle — measuring NiMH voltage bounce-back...'}
              </strong>
              <span className="mono" style={{ fontSize: 13 }}>
                Live: {snapshot.currentA.toFixed(1)} A · Peak: {peakDischargeA.toFixed(1)} A ·{' '}
                {elapsedSec.toFixed(1)}s / {phaseDuration}s
              </span>
            </div>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${progressPct}%` }} />
            </div>
          </div>
        )}
      </section>

      {/* Final Load Test Report */}
      {report && (
        <section className="panel" aria-label="Load test life expectancy report">
          <div className="panel-header">
            <div>
              <h3 className="panel-title">
                {report.grade === 'A' || report.grade === 'B' ? (
                  <CheckCircle2 size={18} className="text-healthy" />
                ) : (
                  <AlertTriangle size={18} className="text-critical" />
                )}
                {report.verdict}
              </h3>
              <p className="panel-subtitle">{report.recommendation}</p>
            </div>
            <button type="button" className="btn btn-sm" onClick={downloadReport}>
              <Download size={14} />
              Export Report (.txt)
            </button>
          </div>

          <div className="section-grid-3" style={{ marginBottom: 16 }}>
            <div className="kpi-tile">
              <span className="kpi-label">Estimated Remaining Life</span>
              <span
                className={`kpi-value mono ${
                  report.estimatedLifePct >= 75
                    ? 'text-healthy'
                    : report.estimatedLifePct >= 55
                      ? 'text-caution'
                      : 'text-critical'
                }`}
              >
                {report.estimatedLifePct}% (Grade {report.grade})
              </span>
              <span className="kpi-sub">Based on sag uniformity &amp; weak blocks</span>
            </div>

            <div className="kpi-tile">
              <span className="kpi-label">Max Load Spread</span>
              <span
                className={`kpi-value mono ${
                  report.maxVoltageSpreadV >= 1.0
                    ? 'text-critical'
                    : report.maxVoltageSpreadV >= 0.45
                      ? 'text-caution'
                      : 'text-healthy'
                }`}
              >
                Δ {report.maxVoltageSpreadV.toFixed(2)} V
              </span>
              <span className="kpi-sub">Toyota P0A80 trips around ~1.20 V</span>
            </div>

            <div className="kpi-tile">
              <span className="kpi-label">Peak Discharge Current</span>
              <span className="kpi-value mono text-cyan">{report.peakCurrentA.toFixed(1)} A</span>
              <span className="kpi-sub">Captured at {report.completedAt}</span>
            </div>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Block</th>
                  <th>Physical Modules</th>
                  <th>Rest V</th>
                  <th>Load V</th>
                  <th>Voltage Sag</th>
                  <th>Calc R_int</th>
                  <th>ECU R_int</th>
                  <th>Recovery V</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {report.blocks.map((b) => (
                  <tr
                    key={b.block}
                    className={
                      b.status === 'failing'
                        ? 'row-failing'
                        : b.status === 'weak'
                          ? 'row-weak'
                          : ''
                    }
                  >
                    <td className="mono">
                      <strong>B{String(b.block).padStart(2, '0')}</strong>
                    </td>
                    <td>{b.modulesLabel}</td>
                    <td className="mono">{b.restV.toFixed(2)} V</td>
                    <td className="mono">{b.loadV.toFixed(2)} V</td>
                    <td className="mono">-{b.sagV.toFixed(2)} V</td>
                    <td className="mono">
                      {b.calculatedIR_mOhm !== null ? `${b.calculatedIR_mOhm} mΩ` : '—'}
                    </td>
                    <td className="mono">
                      {b.ecuIR_mOhm !== null ? `${b.ecuIR_mOhm} mΩ` : '—'}
                    </td>
                    <td className="mono">{b.recoveryV.toFixed(2)} V</td>
                    <td>
                      <span
                        className={`badge ${
                          b.status === 'failing'
                            ? 'badge-critical'
                            : b.status === 'weak'
                              ? 'badge-caution'
                              : 'badge-healthy'
                        }`}
                      >
                        {b.status}
                      </span>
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
