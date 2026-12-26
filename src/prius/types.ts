export type PriusGeneration = 'gen2' | 'gen3';

export type TransportMode =
  | 'disconnected'
  | 'simulator'
  | 'ble'
  | 'capacitor-ble'
  | 'serial';

export type SimScenarioId =
  | 'healthy_gen3'
  | 'aging_center_gen3'
  | 'failing_block8_gen2'
  | 'hot_fan_clogged';

export type SimDriveLoad = 'idle' | 'drive_load' | 'brake_load_test' | 'regen';

export interface PriusBlockReading {
  /** 1-indexed Prius block number (1..14; each block = 2 prismatic NiMH modules = 12 cells) */
  block: number;
  /** Physical NiMH module pair labels inside the HV battery pack */
  modulesLabel: string;
  voltageV: number;
  resistanceMOhm: number | null;
}

export interface PriusPackSnapshot {
  timestamp: number;
  generation: PriusGeneration;
  blocks: PriusBlockReading[];
  packVoltageV: number;
  currentA: number;
  powerKw: number;
  socPct: number;
  deltaSocPct: number | null;
  intakeTempC: number | null;
  tempsC: number[];
  maxTempC: number | null;
  fanSpeed: number; // 0 (off) .. 6 (max)
  fanDutyPct: number | null;
  aux12V: number | null;
  chargeLimitKw: number | null;
  dischargeLimitKw: number | null;
}

export interface PackDiagnosis {
  minV: number;
  maxV: number;
  minBlock: number;
  maxBlock: number;
  deltaV: number;
  avgV: number;
  avgR: number | null;
  maxR: number | null;
  maxRBlock: number | null;
  healthScore: number; // 0..100
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  status: 'healthy' | 'caution' | 'critical';
  headline: string;
  details: string[];
  suspectBlocks: number[];
}

export interface LoadTestBlockResult {
  block: number;
  modulesLabel: string;
  restV: number;
  loadV: number;
  sagV: number;
  recoveryV: number;
  calculatedIR_mOhm: number | null;
  ecuIR_mOhm: number | null;
  status: 'ok' | 'weak' | 'failing';
}

export interface LoadTestReport {
  completedAt: string;
  generation: PriusGeneration;
  peakCurrentA: number;
  maxVoltageSpreadV: number;
  estimatedLifePct: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  verdict: string;
  recommendation: string;
  blocks: LoadTestBlockResult[];
}

export interface PriusDtcEntry {
  code: string;
  ecu: string;
  title: string;
  severity: 'critical' | 'warning' | 'info';
  affectedBlock?: number;
  meaning: string;
  action: string;
}

export interface CanFrameLogEntry {
  id: number;
  timestamp: string;
  direction: 'tx' | 'rx' | 'info' | 'error';
  payload: string;
  note?: string;
}

export interface ReconditionCycleLog {
  id: string;
  cycleNumber: number;
  date: string;
  targetDischargeV: number;
  endDischargeV: number;
  topBalancePeakV: number;
  postDeltaV: number;
  notes: string;
}

export interface ConnectionInfo {
  mode: TransportMode;
  adapterName: string;
  firmware: string;
  generation: PriusGeneration;
  scenario: SimScenarioId;
  lastError: string | null;
}
