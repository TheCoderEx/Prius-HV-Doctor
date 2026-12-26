import type {
  LoadTestBlockResult,
  LoadTestReport,
  PackDiagnosis,
  PriusBlockReading,
  PriusDtcEntry,
  PriusGeneration,
  PriusPackSnapshot,
} from './types';

/**
 * Checks whether an ELM327 response is an adapter/bus error rather than ECU data.
 */
export function isElmError(raw: string): boolean {
  const up = raw.trim().toUpperCase();
  if (!up) return true;
  return /^(NO DATA|UNABLE TO CONNECT|CAN ERROR|BUS INIT:.*ERROR|STOPPED|\?|ERROR|BUFFER FULL)/.test(up);
}

/**
 * Reassembles single-frame and ISO-TP multi-frame ELM327 hex responses (`0:`, `1:`, `2:`,
 * optional 3-char byte count lines, optional `ATH1` 11-bit CAN IDs like `7EA`/`7EB`,
 * and ELM banners like `SEARCHING...`) into an ordered byte array.
 */
export function reassembleIsoTpBytes(raw: string): number[] {
  if (!raw || isElmError(raw)) return [];

  const normalized = raw
    .replace(/\r+/g, '\n')
    .replace(/SEARCHING\.{0,3}/gi, '\n')
    .replace(/BUS INIT:\s*\.{0,3}\s*OK/gi, '\n')
    .replace(/STOPPED|NO DATA|UNABLE TO CONNECT|CAN ERROR|BUFFER FULL/gi, '\n');

  const lines = normalized
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  let expectedLength: number | null = null;
  const allBytes: number[] = [];

  for (const line of lines) {
    if (/^[0-9A-Fa-f]{3}$/.test(line)) {
      const len = parseInt(line, 16);
      if (len > 0 && len < 4096 && expectedLength === null) {
        expectedLength = len;
      }
      continue;
    }

    const work = line.replace(/^[0-9A-Fa-f]:\s*/, '');
    if (!work) continue;

    const tokens = work.split(/\s+/).filter(Boolean);
    if (tokens.length === 1 && /^[0-9A-Fa-f]{4,}$/.test(tokens[0]) && tokens[0].length % 2 === 0) {
      for (let i = 0; i < tokens[0].length; i += 2) {
        allBytes.push(parseInt(tokens[0].slice(i, i + 2), 16));
      }
      continue;
    }

    let startIdx = 0;
    const is11BitHdr = tokens.length >= 2 && /^[0-9A-Fa-f]{3}$/.test(tokens[0]);
    if (is11BitHdr) {
      startIdx = 1;
      const pci0 = parseInt(tokens[1], 16);
      if (!Number.isNaN(pci0)) {
        const pciType = (pci0 >> 4) & 0x0f;
        if (pciType === 0 && pci0 >= 1 && pci0 <= 7) {
          const sf = tokens.slice(2, 2 + pci0).filter((t) => /^[0-9A-Fa-f]{2}$/.test(t));
          sf.forEach((t) => allBytes.push(parseInt(t, 16)));
          continue;
        } else if (pciType === 1 && tokens.length >= 3) {
          const pci1 = parseInt(tokens[2], 16);
          if (!Number.isNaN(pci1)) {
            expectedLength = ((pci0 & 0x0f) << 8) | pci1;
            startIdx = 3;
          }
        } else if (pciType === 2) {
          startIdx = 2;
        }
      }
    }

    for (let i = startIdx; i < tokens.length; i++) {
      if (/^[0-9A-Fa-f]{2}$/.test(tokens[i])) {
        allBytes.push(parseInt(tokens[i], 16));
      }
    }
  }

  return expectedLength !== null && allBytes.length > expectedLength
    ? allBytes.slice(0, expectedLength)
    : allBytes;
}

/**
 * Extracts payload bytes immediately following a Toyota Mode 21 positive response prefix (`61 <PID>`).
 */
export function extractMode21Payload(raw: string, pidByte: number): number[] | null {
  const bytes = reassembleIsoTpBytes(raw);
  for (let i = 0; i < bytes.length - 1; i++) {
    if (bytes[i] === 0x61 && bytes[i + 1] === pidByte) {
      return bytes.slice(i + 2);
    }
  }
  return null;
}

export function getPriusEcuHeaders(gen: PriusGeneration): {
  hvBatteryTx: string;
  hvBatteryRx: string;
  hvControlTx: string;
  hvControlRx: string;
  fanControlTx: string;
  fanControlRx: string;
} {
  if (gen === 'gen2') {
    return {
      hvBatteryTx: '7E3',
      hvBatteryRx: '7EB',
      hvControlTx: '7E2',
      hvControlRx: '7EA',
      fanControlTx: '7E3',
      fanControlRx: '7EB',
    };
  }
  return {
    hvBatteryTx: '7E2',
    hvBatteryRx: '7EA',
    hvControlTx: '7E2',
    hvControlRx: '7EA',
    fanControlTx: '7E2',
    fanControlRx: '7EA',
  };
}

/**
 * Builds the verified Toyota Mode 30 Active Test frame for HV Battery Cooling Fan Speed:
 *  - Speed 0 (`30810600`): Return control to OEM Auto ECU curve
 *  - Speed 1..6 (`30810601`..`30810606`): Manual fan speed step 1 (low) through 6 (maximum)
 */
export function buildFanSpeedCommand(
  gen: PriusGeneration,
  speed: 0 | 1 | 2 | 3 | 4 | 5 | 6
): { header: string; rxFilter: string; cmd: string; label: string } {
  const { fanControlTx, fanControlRx } = getPriusEcuHeaders(gen);
  return {
    header: fanControlTx,
    rxFilter: fanControlRx,
    cmd: `3081060${speed}`,
    label: speed === 0 ? 'OEM Auto Fan Control' : `Manual HV Fan Speed ${speed}/6`,
  };
}

// ============================================================================
// Gen 2 Prius (2008–2009 NHW20) — ECU 7E3 / RX 7EB Decoders
// Verified against Toyota NHW20 Torque Pro PID specification (21CE / 21CF / 21D0)
// ============================================================================

export function decodeGen2_21CE(raw: string): {
  socPct: number;
  currentA: number;
  blockVoltages: number[];
} | null {
  const d = extractMode21Payload(raw, 0xce);
  if (!d || d.length < 31) return null;

  const socPct = Number((d[0] * 0.5).toFixed(1));
  const currentA = Number((((d[1] << 8) | d[2]) * 0.01 - 327.68).toFixed(2));
  const blockVoltages: number[] = [];

  for (let i = 0; i < 14; i++) {
    const rawU16 = (d[3 + i * 2] << 8) | d[4 + i * 2];
    // Real Toyota NHW20 uses offset 0x8000 (-327.68 V); some emulators emit direct 0.01 V/bit
    const volts = rawU16 >= 0x8000 ? rawU16 * 0.01 - 327.68 : rawU16 * 0.01;
    blockVoltages.push(Number(volts.toFixed(2)));
  }

  return { socPct, currentA, blockVoltages };
}

export function decodeGen2_21CF(raw: string): {
  intakeTempC: number;
  fanMotorV: number;
  aux12V: number;
  chargeLimitKw: number;
  dischargeLimitKw: number;
  deltaSocPct: number;
  fanSpeed: number;
  tempsC: number[];
} | null {
  const d = extractMode21Payload(raw, 0xcf);
  if (!d || d.length < 16) return null;

  const u16Temp = (hi: number, lo: number) =>
    Number((((hi << 8) | lo) * 0.01 - 327.68).toFixed(1));

  const intakeTempC = u16Temp(d[0], d[1]);
  const fanMotorV = Number((d[2] * 0.2 - 25.6).toFixed(2));
  const aux12V = Number((d[3] * 0.2 - 25.6).toFixed(2));
  const chargeLimitKw = Number((d[4] - 64).toFixed(1));
  const dischargeLimitKw = Number((d[5] - 64).toFixed(1));
  // Gen 2 21CF byte G (index 6): 0.01% per bit on NHW20 or 0.5% if > 100
  const deltaSocPct = Number((d[6] * 0.5).toFixed(1));
  const fanSpeed = Math.max(0, Math.min(6, d[8]));
  const tempsC = [u16Temp(d[10], d[11]), u16Temp(d[12], d[13]), u16Temp(d[14], d[15])];

  return {
    intakeTempC,
    fanMotorV,
    aux12V,
    chargeLimitKw,
    dischargeLimitKw,
    deltaSocPct,
    fanSpeed,
    tempsC,
  };
}

export function decodeGen2_21D0(raw: string): {
  blockCount: number;
  resistancesMOhm: number[];
} | null {
  const d = extractMode21Payload(raw, 0xd0);
  if (!d || d.length < 29) return null;

  const blockCount = d[0] || 14;
  const resistancesMOhm: number[] = [];
  for (let i = 0; i < 14; i++) {
    resistancesMOhm.push(d[15 + i]);
  }
  return { blockCount, resistancesMOhm };
}

// ============================================================================
// Gen 3 Prius (2010–2015 ZVW30) — ECU 7E2 / RX 7EA Decoders
// Verified against Toyota ZVW30 Torque Pro PID specification (2181/2187/218E/2195/2198)
// ============================================================================

export function decodeGen3_2181(raw: string): {
  blockVoltages: number[];
  aux12V: number | null;
} | null {
  const d = extractMode21Payload(raw, 0x81);
  if (!d || d.length < 28) return null;

  const blockVoltages: number[] = [];
  for (let i = 0; i < 14; i++) {
    const u16 = (d[i * 2] << 8) | d[i * 2 + 1];
    const volts = (u16 * 79.99) / 65535;
    blockVoltages.push(Number(volts.toFixed(2)));
  }

  let aux12V: number | null = null;
  if (d.length >= 30) {
    const auxRaw = (d[28] << 8) | d[29];
    const v = (auxRaw * 79.9) / 65535 - 40;
    if (v >= 8 && v <= 17) aux12V = Number(v.toFixed(2));
  }

  return { blockVoltages, aux12V };
}

export function decodeGen3_2187(raw: string): {
  intakeTempC: number;
  tempsC: number[];
} | null {
  const d = extractMode21Payload(raw, 0x87);
  if (!d || d.length < 8) return null;

  const decTemp = (hi: number, lo: number) =>
    Number(((((hi << 8) | lo) * 255.9) / 65535 - 50).toFixed(1));

  return {
    intakeTempC: decTemp(d[0], d[1]),
    tempsC: [decTemp(d[2], d[3]), decTemp(d[4], d[5]), decTemp(d[6], d[7])],
  };
}

export function decodeGen3_218E(raw: string): {
  fanDutyPct: number;
  fanSpeedStep: number;
} | null {
  const d = extractMode21Payload(raw, 0x8e);
  if (!d || d.length < 1) return null;
  const fanDutyPct = Number(Math.min(100, d[0] * 0.5).toFixed(0));
  const fanSpeedStep = Math.max(0, Math.min(6, Math.round((fanDutyPct / 100) * 6)));
  return { fanDutyPct, fanSpeedStep };
}

export function decodeGen3_2195(raw: string): number[] | null {
  const d = extractMode21Payload(raw, 0x95);
  if (!d || d.length < 14) return null;
  return d.slice(0, 14);
}

export function decodeGen3_2198(raw: string): {
  currentA: number;
  chargeLimitKw: number;
  dischargeLimitKw: number;
  deltaSocPct: number;
  socPct: number;
} | null {
  const d = extractMode21Payload(raw, 0x98);
  if (!d || d.length < 6) return null;

  const currentA = Number((((d[0] << 8) | d[1]) * 0.01 - 327.68).toFixed(2));
  const chargeLimitKw = Number((d[2] * 0.5 - 64).toFixed(1));
  const dischargeLimitKw = Number((d[3] * 0.5 - 64).toFixed(1));
  const deltaSocPct = Number((d[4] * 0.5).toFixed(1));
  const socPct = Number((d[5] * 0.5).toFixed(1));

  return { currentA, chargeLimitKw, dischargeLimitKw, deltaSocPct, socPct };
}

// ============================================================================
// Smart Cooling Fan Curve & Arrhenius Thermal Lifespan Estimator
// ============================================================================

export function computeRecommendedFanSpeed(maxTempC: number, targetTempC: number): 0 | 1 | 2 | 3 | 4 | 5 | 6 {
  if (maxTempC >= targetTempC + 8) return 6;
  if (maxTempC >= targetTempC + 5) return 5;
  if (maxTempC >= targetTempC + 2) return 4;
  if (maxTempC >= targetTempC) return 3;
  if (maxTempC >= targetTempC - 2) return 2;
  return 0;
}

/**
 * Arrhenius approximation: each 10°C drop in average NiMH cell temperature
 * roughly halves chemical degradation rate (Q10 ≈ 2.0).
 */
export function estimateThermalLifeMultiplier(stockTempC: number, cooledTempC: number): number {
  const delta = Math.max(0, stockTempC - cooledTempC);
  return Number(Math.pow(2, delta / 10).toFixed(2));
}

// ============================================================================
// 14-Block Health & Load-Test Analysis
// ============================================================================

export function buildBlocks(voltages: number[], resistances: number[] | null): PriusBlockReading[] {
  return Array.from({ length: 14 }, (_, idx) => {
    const block = idx + 1;
    const modA = idx * 2 + 1;
    const modB = idx * 2 + 2;
    return {
      block,
      modulesLabel: `Mod ${modA} & ${modB}`,
      voltageV: voltages[idx] ?? 0,
      resistanceMOhm: resistances ? (resistances[idx] ?? null) : null,
    };
  });
}

export function analyzePriusPack(snap: PriusPackSnapshot): PackDiagnosis {
  const blocks = snap.blocks;
  if (blocks.length === 0) {
    return {
      minV: 0,
      maxV: 0,
      minBlock: 1,
      maxBlock: 1,
      deltaV: 0,
      avgV: 0,
      avgR: null,
      maxR: null,
      maxRBlock: null,
      healthScore: 0,
      grade: 'F',
      status: 'critical',
      headline: 'No block telemetry received',
      details: ['Connect an ELM327 adapter in READY mode or launch the Virtual Prius Bench.'],
      suspectBlocks: [],
    };
  }

  let minV = Infinity;
  let maxV = -Infinity;
  let minBlock = 1;
  let maxBlock = 1;
  let sumV = 0;

  let sumR = 0;
  let countR = 0;
  let maxR: number | null = null;
  let maxRBlock: number | null = null;

  for (const b of blocks) {
    sumV += b.voltageV;
    if (b.voltageV < minV) {
      minV = b.voltageV;
      minBlock = b.block;
    }
    if (b.voltageV > maxV) {
      maxV = b.voltageV;
      maxBlock = b.block;
    }
    if (b.resistanceMOhm !== null && b.resistanceMOhm > 0) {
      sumR += b.resistanceMOhm;
      countR += 1;
      if (maxR === null || b.resistanceMOhm > maxR) {
        maxR = b.resistanceMOhm;
        maxRBlock = b.block;
      }
    }
  }

  const avgV = sumV / blocks.length;
  const deltaV = Number((maxV - minV).toFixed(2));
  const avgR = countR > 0 ? Number((sumR / countR).toFixed(1)) : null;

  const suspectBlocks: number[] = [];
  for (const b of blocks) {
    const lowDelta = avgV - b.voltageV >= 0.35;
    const highIR = avgR !== null && b.resistanceMOhm !== null && b.resistanceMOhm - avgR >= 5;
    const absHighIR = b.resistanceMOhm !== null && b.resistanceMOhm >= 30;
    if (lowDelta || highIR || absHighIR) {
      suspectBlocks.push(b.block);
    }
  }

  // Score calculation (0..100)
  let score = 100;
  // Voltage spread penalty (P0A80 triggers around ~1.2V spread under load)
  if (deltaV > 0.15) {
    score -= Math.min(55, Math.round((deltaV - 0.15) * 45));
  }
  // Internal resistance penalty (healthy Gen 2/3 is ~19-24 mOhm)
  if (maxR !== null && maxR > 24) {
    score -= Math.min(30, Math.round((maxR - 24) * 1.8));
  }
  // Delta SOC penalty (healthy < 20%, ideal 0%)
  if (snap.deltaSocPct !== null && snap.deltaSocPct > 10) {
    score -= Math.min(20, Math.round((snap.deltaSocPct - 10) * 0.8));
  }
  // Thermal stress warning penalty (center cells degrade rapidly > 38°C)
  if (snap.maxTempC !== null && snap.maxTempC > 38) {
    score -= Math.min(12, Math.round((snap.maxTempC - 38) * 1.5));
  }

  score = Math.max(5, Math.min(100, score));
  const grade: PackDiagnosis['grade'] =
    score >= 86 ? 'A' : score >= 74 ? 'B' : score >= 60 ? 'C' : score >= 44 ? 'D' : 'F';
  const status: PackDiagnosis['status'] =
    deltaV >= 1.0 || (maxR !== null && maxR >= 35) || score < 50
      ? 'critical'
      : deltaV >= 0.35 || (maxR !== null && maxR >= 27) || (snap.maxTempC !== null && snap.maxTempC >= 38)
        ? 'caution'
        : 'healthy';

  const details: string[] = [];
  if (deltaV >= 1.0) {
    const low = blocks[minBlock - 1];
    details.push(
      `Block #${minBlock} (${low.modulesLabel}) sits ${deltaV.toFixed(2)} V below Block #${maxBlock} — approaching or past Toyota's ~1.20 V P0A80 threshold. A 1.2 V rest drop usually means 1 shorted cell inside ${low.modulesLabel}.`
    );
  } else if (deltaV >= 0.3) {
    details.push(
      `Voltage spread is ${deltaV.toFixed(2)} V (lowest: Block #${minBlock}). NiMH series imbalance is reducing usable capacity; grid-charge top-balancing can recover lost range.`
    );
  } else {
    details.push(
      `Tight 14-block balance (${deltaV.toFixed(2)} V spread across 168 NiMH cells). All blocks are tracking together cleanly.`
    );
  }

  if (maxR !== null && avgR !== null && maxRBlock !== null) {
    if (maxR >= 32) {
      details.push(
        `Elevated internal resistance on Block #${maxRBlock} (${maxR} mΩ vs ${avgR} mΩ pack avg). Inspect copper busbar nuts & orange voltage-sense harness for green corrosion before condemning the module.`
      );
    } else if (maxR >= 26) {
      details.push(
        `Moderate aging resistance (peak ${maxR} mΩ on Block #${maxRBlock}, avg ${avgR} mΩ). Controlled 3-cycle NiMH reconditioning can help lower resistance.`
      );
    } else {
      details.push(`Low internal resistance (avg ${avgR} mΩ, peak ${maxR} mΩ) — strong discharge capability.`);
    }
  }

  if (snap.maxTempC !== null && snap.maxTempC >= 36) {
    details.push(
      `Pack temperature is warm (${snap.maxTempC.toFixed(1)} °C, fan step ${snap.fanSpeed}/6). Enable Cooling Fan Override (Speed 4–6) and inspect the right-rear seat intake screen for lint.`
    );
  }

  if (snap.aux12V !== null && snap.aux12V > 0 && snap.aux12V < 12.1) {
    details.push(
      `12V Auxiliary battery reads ${snap.aux12V.toFixed(2)} V (low). Weak 12V batteries frequently trigger false hybrid warning lights on 2008–2015 Priuses.`
    );
  }

  const headline =
    status === 'critical'
      ? `Weak Block Detected — Block #${minBlock} (${blocks[minBlock - 1].modulesLabel})`
      : status === 'caution'
        ? deltaV >= 0.35
          ? `Pack Imbalance Developing (${deltaV.toFixed(2)} V Spread)`
          : `Thermal / Aging Attention Needed`
        : 'HV Pack Balanced & Healthy';

  return {
    minV: Number(minV.toFixed(2)),
    maxV: Number(maxV.toFixed(2)),
    minBlock,
    maxBlock,
    deltaV,
    avgV: Number(avgV.toFixed(2)),
    avgR,
    maxR,
    maxRBlock,
    healthScore: score,
    grade,
    status,
    headline,
    details,
    suspectBlocks,
  };
}

export function evaluateLoadTest(
  restSnap: PriusPackSnapshot,
  loadSnap: PriusPackSnapshot,
  recoverySnap: PriusPackSnapshot,
  peakCurrentA: number
): LoadTestReport {
  const deltaI = Math.max(10, Math.abs(peakCurrentA - restSnap.currentA));
  const sags = restSnap.blocks.map((rb, idx) => {
    const lb = loadSnap.blocks[idx] ?? rb;
    return Math.max(0, rb.voltageV - lb.voltageV);
  });
  const avgSag = sags.reduce((a, b) => a + b, 0) / Math.max(1, sags.length);

  const blocks: LoadTestBlockResult[] = restSnap.blocks.map((rb, idx) => {
    const lb = loadSnap.blocks[idx] ?? rb;
    const rec = recoverySnap.blocks[idx] ?? lb;
    const sagV = Number(Math.max(0, rb.voltageV - lb.voltageV).toFixed(2));
    // Ohm's law: R_int (mOhm) = (ΔV / ΔI) * 1000
    const calculatedIR_mOhm = Math.round((sagV / deltaI) * 1000);
    const ecuIR_mOhm = lb.resistanceMOhm ?? rb.resistanceMOhm;
    const sagDeviation = sagV - avgSag;
    const status: LoadTestBlockResult['status'] =
      sagDeviation >= 0.55 || lb.voltageV < 12.2
        ? 'failing'
        : sagDeviation >= 0.22 || (ecuIR_mOhm !== null && ecuIR_mOhm >= 28)
          ? 'weak'
          : 'ok';

    return {
      block: rb.block,
      modulesLabel: rb.modulesLabel,
      restV: rb.voltageV,
      loadV: lb.voltageV,
      sagV,
      recoveryV: rec.voltageV,
      calculatedIR_mOhm,
      ecuIR_mOhm,
      status,
    };
  });

  const loadVoltages = blocks.map((b) => b.loadV);
  const maxVoltageSpreadV = Number((Math.max(...loadVoltages) - Math.min(...loadVoltages)).toFixed(2));
  const failing = blocks.filter((b) => b.status === 'failing');
  const weak = blocks.filter((b) => b.status === 'weak');

  let lifePct = 95 - Math.round(maxVoltageSpreadV * 34) - failing.length * 16 - weak.length * 5;
  if (avgSag > 1.3) lifePct -= Math.round((avgSag - 1.3) * 14);
  const estimatedLifePct = Math.max(12, Math.min(98, lifePct));

  const grade: LoadTestReport['grade'] =
    estimatedLifePct >= 80
      ? 'A'
      : estimatedLifePct >= 68
        ? 'B'
        : estimatedLifePct >= 54
          ? 'C'
          : estimatedLifePct >= 40
            ? 'D'
            : 'F';

  let verdict = 'Strong NiMH Pack — Ready for Many More Years';
  let recommendation =
    'All 14 blocks held voltage evenly under load. Keep the rear HV cooling fan clean and use Thermal Auto-Fan at 32 °C to preserve pack longevity.';

  if (failing.length > 0) {
    const list = failing.map((b) => `Block #${b.block} (${b.modulesLabel})`).join(', ');
    verdict = `Failing Block(s) Under Load: ${list}`;
    recommendation = `Replace ${list} with capacity-matched NiMH modules, clean all 28 copper busbars, then top-balance the full pack (~350 mA grid charge) and clear HV codes.`;
  } else if (weak.length > 0 || maxVoltageSpreadV >= 0.5) {
    const list = weak.map((b) => `#${b.block}`).join(', ');
    verdict = `Aging / Imbalanced Pack (${maxVoltageSpreadV.toFixed(2)} V Load Spread)`;
    recommendation = `Blocks ${list || 'in the center'} sag noticeably faster under load. This pack is an ideal candidate for a 3-cycle NiMH grid-charge reconditioning before any cell shorts out.`;
  }

  return {
    completedAt: new Date().toLocaleTimeString('en-US', { hour12: false }),
    generation: loadSnap.generation,
    peakCurrentA: Number(peakCurrentA.toFixed(1)),
    maxVoltageSpreadV,
    estimatedLifePct,
    grade,
    verdict,
    recommendation,
    blocks,
  };
}

// ============================================================================
// Prius HV DTC Dictionary & Multi-ECU Parser
// ============================================================================

export const PRIUS_HV_DTC_DB: Record<
  string,
  Omit<PriusDtcEntry, 'code' | 'ecu'>
> = {
  P0A80: {
    title: 'Replace Hybrid Battery Pack',
    severity: 'critical',
    meaning:
      'HV ECU detected voltage difference exceeding ~1.20 V between the highest and lowest battery blocks during driving or load.',
    action:
      'Check live 14-block voltages and P3011–P3024 sub-codes to pinpoint the exact weak block(s), inspect corroded busbars, replace shorted module(s), and grid-balance the pack.',
  },
  P3000: {
    title: 'Battery Control System Malfunction',
    severity: 'critical',
    meaning:
      'HV Control ECU (7E2) received a fault request from the Battery Smart Unit (7E3). Always accompanied by a specific Battery ECU code.',
    action: 'Scan 7E3/7E2 for companion P0A80, P3011–P3024, or P0AFA codes and address root cause first.',
  },
  P0A7F: {
    title: 'Hybrid Battery Pack Deterioration',
    severity: 'warning',
    meaning:
      'Internal resistance across multiple blocks has risen past Toyota’s aging threshold, limiting electric assist and regen power.',
    action: 'Run the Load Test to verify whether a 3-cycle NiMH reconditioning can lower internal resistance or if full pack replacement is best.',
  },
  P0A82: {
    title: 'Hybrid Battery Pack Cooling Fan 1 Performance / Stuck Off',
    severity: 'warning',
    meaning: 'HV battery cooling blower did not match commanded speed or airflow was restricted.',
    action:
      'Clean lint/pet hair from the right-rear seat intake vent and squirrel-cage fan wheel, then verify Fan Speeds 1–6 in the Cooling Fan tab.',
  },
  P0A84: {
    title: 'Hybrid Battery Cooling Fan 1 Control Circuit Low',
    severity: 'warning',
    meaning: 'Open or short to ground in the HV blower motor relay/PWM control circuit.',
    action: 'Check the 10A/15A HV blower fuse, blower connector corrosion, and fan resistor/controller.',
  },
  P0A93: {
    title: 'Inverter Cooling System Performance',
    severity: 'critical',
    meaning:
      'Inverter coolant temperature spiked — very common failed electric inverter water pump on 2008–2015 Priuses!',
    action:
      'Check for coolant turbulence inside the inverter reservoir with READY ON. If flat/still, replace the electric inverter coolant pump immediately.',
  },
  P0AA6: {
    title: 'Hybrid Battery Voltage System Isolation Fault',
    severity: 'critical',
    meaning:
      'High-voltage DC leak detected to chassis ground (compromised HV insulation inside pack, transaxle MG1/MG2, A/C compressor, or orange HV cable).',
    action:
      'Inspect for leaked NiMH electrolyte on the bottom of HV modules and check HV insulation with a 500 V megohmmeter using Class 0 insulated gloves.',
  },
  P0AFA: {
    title: 'Hybrid Battery System Voltage Low',
    severity: 'critical',
    meaning:
      'Voltage sense wire corrosion or severely discharged HV pack caused one or more sense lines to read abnormally low.',
    action:
      'Inspect the orange voltage-sense harness connector at the Battery Smart Unit for green/blue corrosion or melted pins.',
  },
  P0A0D: {
    title: 'High Voltage System Interlock Circuit High',
    severity: 'critical',
    meaning: 'Orange HV safety service plug is not fully seated and slid down into the locked position.',
    action:
      'Push the orange service plug firmly in, flip lever up 90°, then slide the lever DOWN until it clicks cleanly.',
  },
  C1259: {
    title: 'HV System Regenerative Malfunction (Skid Control ECU)',
    severity: 'info',
    meaning:
      'Companion code stored by ABS/Skid Control whenever the HV ECU triggers a Check Hybrid System warning (e.g. P0A80).',
    action: 'Will clear once the underlying HV Battery ECU fault is resolved.',
  },
  C1310: {
    title: 'Malfunction in HV System (ABS / Brake ECU)',
    severity: 'info',
    meaning: 'Companion warning logged by Brake ECU because HV ECU disabled regenerative braking.',
    action: 'Fix and clear the primary HV ECU fault first.',
  },
};

// Populate Toyota P3011..P3024 (Battery Block 1..14 Becomes Weak)
for (let block = 1; block <= 14; block++) {
  const code = `P${3010 + block}`;
  const m1 = block * 2 - 1;
  const m2 = block * 2;
  PRIUS_HV_DTC_DB[code] = {
    title: `Battery Block #${block} Becomes Weak (Modules ${m1} & ${m2})`,
    severity: 'critical',
    affectedBlock: block,
    meaning: `Toyota HV ECU flagged Block #${block} (physical NiMH Modules #${m1} & #${m2}) for excessive voltage drop or high internal resistance.`,
    action: `Inspect Modules ${m1} & ${m2} and their copper busbars. If resting voltage is ~1.2 V below neighbors, replace the shorted module and balance the pack.`,
  };
}

export function lookupPriusDtc(code: string, ecu: string): PriusDtcEntry {
  const norm = code.trim().toUpperCase();
  const known = PRIUS_HV_DTC_DB[norm];
  if (known) {
    return { code: norm, ecu, ...known };
  }
  return {
    code: norm,
    ecu,
    title: 'Toyota Hybrid / Powertrain Fault Code',
    severity: norm.startsWith('P0A') || norm.startsWith('P30') ? 'critical' : 'warning',
    meaning: `Diagnostic trouble code ${norm} reported by ${ecu}.`,
    action: 'Check live block voltages, temperatures, and Toyota Techstream freeze-frame details.',
  };
}

/**
 * Parses Mode 03 (`43`), Mode 07 (`47`), or Mode 0A (`4A`) CAN DTC frames from Prius ECUs.
 */
export function parseCanDtcs(raw: string, responseModeByte: number, ecuLabel: string): PriusDtcEntry[] {
  if (!raw || isElmError(raw)) return [];
  const bytes = reassembleIsoTpBytes(raw);
  const idx = bytes.indexOf(responseModeByte);
  if (idx === -1) return [];

  const body = bytes.slice(idx + 1);
  if (body.length < 2) return [];

  // CAN Mode 03/07/0A uses 1-byte count prefix: 43 <count> <hi> <lo>...
  const count = body[0];
  const pairs = body.slice(1);
  const maxPairs = Math.min(count, Math.floor(pairs.length / 2));
  const prefixMap = ['P', 'C', 'B', 'U'];
  const out: PriusDtcEntry[] = [];

  for (let i = 0; i < maxPairs; i++) {
    const hi = pairs[i * 2];
    const lo = pairs[i * 2 + 1];
    if (hi === 0 && lo === 0) continue;
    const code = `${prefixMap[(hi >> 6) & 3]}${(hi >> 4) & 3}${(hi & 0x0f).toString(16).toUpperCase()}${lo.toString(16).toUpperCase().padStart(2, '0')}`;
    if (!out.some((d) => d.code === code)) {
      out.push(lookupPriusDtc(code, ecuLabel));
    }
  }
  return out;
}
