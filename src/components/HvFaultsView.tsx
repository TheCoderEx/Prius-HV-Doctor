import { useState, type FormEvent } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  Eraser,
  Search,
  Send,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { CanFrameLogEntry, PriusDtcEntry, TransportMode } from '../prius/types';

interface HvFaultsViewProps {
  dtcs: PriusDtcEntry[];
  isConnected: boolean;
  transportMode: TransportMode;
  scanning: boolean;
  clearing: boolean;
  clearFeedback: { ok: boolean; message: string } | null;
  frameLog: CanFrameLogEntry[];
  onScanDtcs: () => Promise<void>;
  onClearDtcs: () => Promise<void>;
  onSendManualCmd: (cmd: string) => Promise<void>;
  onClearLog: () => void;
  onOpenConnect: () => void;
}

export function HvFaultsView({
  dtcs,
  isConnected,
  transportMode,
  scanning,
  clearing,
  clearFeedback,
  frameLog,
  onScanDtcs,
  onClearDtcs,
  onSendManualCmd,
  onClearLog,
  onOpenConnect,
}: HvFaultsViewProps) {
  const [confirmClear, setConfirmClear] = useState(false);
  const [manualCmd, setManualCmd] = useState('');
  const [sendingCmd, setSendingCmd] = useState(false);

  const handleConfirmClear = async () => {
    setConfirmClear(false);
    await onClearDtcs();
  };

  const handleManualSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = manualCmd.trim();
    if (!trimmed || !isConnected || sendingCmd) return;
    setSendingCmd(true);
    try {
      await onSendManualCmd(trimmed);
      setManualCmd('');
    } finally {
      setSendingCmd(false);
    }
  };

  return (
    <>
      {/* HV DTC Scanner Panel */}
      <section className="panel" aria-label="Prius HV ECU Fault Code Scanner">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">
              <AlertOctagon size={18} />
              Prius HV &amp; Powertrain Fault Codes (7E3 / 7E2 / 7E0)
            </h2>
            <p className="panel-subtitle">
              Reads P0A80, P3011–P3024 weak-block sub-codes, P0A93 inverter pump faults, and P0A82
              cooling fan alerts across Toyota hybrid ECUs.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {!isConnected ? (
              <button type="button" className="btn btn-primary" onClick={onOpenConnect}>
                Connect Prius / Bench
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={scanning || clearing}
                  onClick={() => void onScanDtcs()}
                >
                  <Search size={15} />
                  {scanning ? 'Scanning ECUs...' : 'Scan HV ECUs'}
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={scanning || clearing}
                  onClick={() => setConfirmClear(true)}
                >
                  <Eraser size={15} />
                  {clearing ? 'Clearing...' : 'Clear HV Codes'}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Safety Confirmation Banner */}
        {confirmClear && (
          <div className="callout callout-danger" style={{ marginBottom: 14, justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
            <div>
              <strong>Confirm Mode 04 HV Reset:</strong> This clears stored hybrid fault codes and
              resets the ECU&apos;s learned Delta-SOC baseline.
              {transportMode !== 'simulator' &&
                ' Ensure the Prius is parked safely with IG-ON (two Power presses, foot off brake) before clearing.'}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn btn-sm" onClick={() => setConfirmClear(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => void handleConfirmClear()}
              >
                Confirm Clear (Mode 04)
              </button>
            </div>
          </div>
        )}

        {clearFeedback && (
          <div
            className={`callout ${clearFeedback.ok ? 'callout-info' : 'callout-warn'}`}
            style={{ marginBottom: 14 }}
          >
            {clearFeedback.ok ? (
              <CheckCircle2 size={17} className="text-healthy" style={{ flexShrink: 0 }} />
            ) : (
              <AlertOctagon size={17} className="text-caution" style={{ flexShrink: 0 }} />
            )}
            <span>{clearFeedback.message}</span>
          </div>
        )}

        {dtcs.length === 0 ? (
          <div className="callout">
            <CheckCircle2 size={18} className="text-healthy" style={{ flexShrink: 0 }} />
            <div>
              <strong>No Stored HV Fault Codes Found</strong>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                Engine (7E0), HV Control (7E2), and HV Battery (7E3) reported zero active trouble
                codes. Click &ldquo;Scan HV ECUs&rdquo; anytime to re-query all modules.
              </div>
            </div>
          </div>
        ) : (
          <div className="dtc-list">
            {dtcs.map((dtc) => (
              <article key={`${dtc.ecu}-${dtc.code}`} className={`dtc-item ${dtc.severity}`}>
                <div className="dtc-head">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="dtc-code mono">{dtc.code}</span>
                    <strong>{dtc.title}</strong>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {dtc.affectedBlock && (
                      <span className="badge badge-critical">
                        Block #{dtc.affectedBlock} · Mod {dtc.affectedBlock * 2 - 1} &amp;{' '}
                        {dtc.affectedBlock * 2}
                      </span>
                    )}
                    <span className="badge badge-neutral">{dtc.ecu}</span>
                  </div>
                </div>
                <p style={{ margin: '4px 0', fontSize: 13, color: 'var(--text-secondary)' }}>
                  {dtc.meaning}
                </p>
                <p style={{ margin: '6px 0 0', fontSize: 12.5, color: 'var(--text-primary)' }}>
                  <strong>Recommended Action:</strong> {dtc.action}
                </p>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Live CAN / ELM327 Frame Console */}
      <section className="panel" aria-label="Live CAN Bus and ELM327 Frame Console">
        <div className="panel-header">
          <div>
            <h3 className="panel-title">
              <Terminal size={17} />
              Raw CAN / ELM327 Bus Console
            </h3>
            <p className="panel-subtitle">
              Live ISO 15765-4 (500 kbps) traffic log. Send manual AT or Toyota Mode 21/30 frames
              for low-level verification.
            </p>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClearLog}>
            <Trash2 size={13} />
            Clear Log
          </button>
        </div>

        <div className="can-console" role="log" aria-live="polite">
          {frameLog.length === 0 ? (
            <div className="text-muted">No CAN frames logged yet.</div>
          ) : (
            frameLog.map((entry) => (
              <div key={entry.id} className="can-line">
                <span className="text-muted">[{entry.timestamp}]</span>
                <span className={`can-dir-${entry.direction}`}>
                  {entry.direction.toUpperCase()}
                </span>
                <span>{entry.payload}</span>
                {entry.note && <span className="text-muted">— {entry.note}</span>}
              </div>
            ))
          )}
        </div>

        <form className="cmd-input-row" onSubmit={(e) => void handleManualSubmit(e)}>
          <input
            type="text"
            className="text-input mono"
            placeholder="Send raw ELM/OBD command (e.g. ATRV, 21CE, 2181, 30810604)..."
            value={manualCmd}
            onChange={(e) => setManualCmd(e.target.value)}
            disabled={!isConnected || sendingCmd}
            aria-label="Raw OBD command input"
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!isConnected || sendingCmd || !manualCmd.trim()}
          >
            <Send size={14} />
            Send
          </button>
        </form>
      </section>
    </>
  );
}
