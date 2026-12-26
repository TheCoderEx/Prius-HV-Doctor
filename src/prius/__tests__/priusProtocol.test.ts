import { describe, expect, it } from 'vitest';
import {
  bytesToCompactHex,
  decodeBleNotificationValue,
  PriusElmEngine,
} from '../elmTransport';
import {
  analyzePriusPack,
  buildBlocks,
  buildFanSpeedCommand,
  computeRecommendedFanSpeed,
  decodeGen2_21CE,
  decodeGen2_21CF,
  decodeGen2_21D0,
  decodeGen3_2181,
  decodeGen3_2187,
  decodeGen3_218E,
  decodeGen3_2195,
  decodeGen3_2198,
  estimateThermalLifeMultiplier,
  evaluateLoadTest,
  parseCanDtcs,
  reassembleIsoTpBytes,
} from '../protocol';
import type { PriusPackSnapshot } from '../types';

function hexByte(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .toUpperCase()
    .padStart(2, '0');
}

function hexU16(n: number): string {
  const c = Math.max(0, Math.min(65535, Math.round(n)));
  return `${hexByte(c >> 8)} ${hexByte(c & 0xff)}`;
}

function makeIsoTp(bytes: string[]): string {
  const lenHex = bytes.length.toString(16).toUpperCase().padStart(3, '0');
  const lines = [lenHex, `0: ${bytes.slice(0, 6).join(' ')}`];
  let idx = 6;
  let seq = 1;
  while (idx < bytes.length) {
    lines.push(`${(seq & 0x0f).toString(16).toUpperCase()}: ${bytes.slice(idx, idx + 7).join(' ')}`);
    idx += 7;
    seq += 1;
  }
  return lines.join('\n');
}

describe('Prius HV Doctor — ISO-TP & Gen 2 / Gen 3 Decoders', () => {
  it('reassembles ISO-TP multi-frame frames with banners and trims exact payload length', () => {
    const raw = `SEARCHING...\n009\n0: 61 98 7F FF AA B2\n1: 0A 78 7E 72 00 00 00`;
    const bytes = reassembleIsoTpBytes(raw);
    expect(bytes).toHaveLength(9);
    expect(bytes[0]).toBe(0x61);
    expect(bytes[1]).toBe(0x98);
  });

  it('decodes Gen 2 (2008–2009 NHW20) 21CE SOC, Current, and 14 Block Voltages with 0x8000 offset', () => {
    const voltages = [
      15.5, 15.48, 15.49, 15.45, 15.42, 15.4, 15.35, 14.1, 15.36, 15.41, 15.46, 15.47, 15.48, 15.5,
    ];
    const payload = [
      '61',
      'CE',
      hexByte(58.5 * 2), // SOC = 58.5%
      ...hexU16((-24.5 + 327.68) * 100).split(' '), // Current = -24.50 A
      ...voltages.flatMap((v) => hexU16((v + 327.68) * 100).split(' ')),
    ];
    const decoded = decodeGen2_21CE(makeIsoTp(payload));
    expect(decoded).not.toBeNull();
    expect(decoded!.socPct).toBeCloseTo(58.5, 1);
    expect(decoded!.currentA).toBeCloseTo(-24.5, 1);
    expect(decoded!.blockVoltages).toHaveLength(14);
    expect(decoded!.blockVoltages[0]).toBeCloseTo(15.5, 2);
    expect(decoded!.blockVoltages[7]).toBeCloseTo(14.1, 2);
  });

  it('decodes Gen 2 21CF temps, fan speed, aux 12V, and charge/discharge limits', () => {
    const encT = (c: number) => hexU16((c + 327.68) * 100).split(' ');
    const payload = [
      '61',
      'CF',
      ...encT(24.5), // intake
      hexByte((9.2 + 25.6) / 0.2), // fanV
      hexByte((13.8 + 25.6) / 0.2), // aux12V
      hexByte(21 + 64), // chg limit
      hexByte(25 + 64), // disch limit
      hexByte(12.5 * 2), // delta SOC
      '00',
      hexByte(4), // fan speed 4
      '00',
      ...encT(32.1),
      ...encT(38.4),
      ...encT(33.0),
    ];
    const decoded = decodeGen2_21CF(makeIsoTp(payload));
    expect(decoded).not.toBeNull();
    expect(decoded!.intakeTempC).toBeCloseTo(24.5, 1);
    expect(decoded!.aux12V).toBeCloseTo(13.8, 1);
    expect(decoded!.chargeLimitKw).toBe(21);
    expect(decoded!.dischargeLimitKw).toBe(25);
    expect(decoded!.fanSpeed).toBe(4);
    expect(decoded!.tempsC).toEqual([32.1, 38.4, 33.0]);
  });

  it('decodes Gen 2 21D0 14 block internal resistances', () => {
    const ir = [20, 21, 22, 23, 24, 26, 28, 39, 27, 25, 23, 22, 21, 20];
    const payload = [
      '61',
      'D0',
      '0E',
      '00', '0A', '00', '00', '00', '04', '00', '18',
      '85', '80', '07',
      '86', '0E', '00',
      ...ir.map((r) => hexByte(r)),
    ];
    const decoded = decodeGen2_21D0(makeIsoTp(payload));
    expect(decoded).not.toBeNull();
    expect(decoded!.blockCount).toBe(14);
    expect(decoded!.resistancesMOhm).toEqual(ir);
  });

  it('decodes Gen 3 (2010–2015 ZVW30) 2181, 2187, 218E, 2195, and 2198 PIDs', () => {
    const targetV = Array.from({ length: 14 }, (_, i) => Number((15.6 - i * 0.02).toFixed(2)));
    const p81 = [
      '61',
      '81',
      ...targetV.flatMap((v) => hexU16((v * 65535) / 79.99).split(' ')),
      ...hexU16(((13.95 + 40) * 65535) / 79.9).split(' '),
    ];
    const d81 = decodeGen3_2181(makeIsoTp(p81));
    expect(d81).not.toBeNull();
    expect(d81!.blockVoltages).toHaveLength(14);
    expect(d81!.blockVoltages[0]).toBeCloseTo(15.6, 2);
    expect(d81!.blockVoltages[13]).toBeCloseTo(15.34, 2);
    expect(d81!.aux12V).toBeCloseTo(13.95, 1);

    const encT = (c: number) => hexU16(((c + 50) * 65535) / 255.9).split(' ');
    const d87 = decodeGen3_2187(
      makeIsoTp(['61', '87', ...encT(23.5), ...encT(30.2), ...encT(37.6), ...encT(31.4)])
    );
    expect(d87).not.toBeNull();
    expect(d87!.intakeTempC).toBeCloseTo(23.5, 1);
    expect(d87!.tempsC[1]).toBeCloseTo(37.6, 1);

    const d8E = decodeGen3_218E('61 8E C8 80'); // 0xC8 = 200 -> 100% -> step 6
    expect(d8E).toEqual({ fanDutyPct: 100, fanSpeedStep: 6 });

    const ir = [19, 20, 21, 22, 23, 25, 29, 30, 26, 23, 21, 20, 20, 19];
    const d95 = decodeGen3_2195(makeIsoTp(['61', '95', ...ir.map(hexByte)]));
    expect(d95).toEqual(ir);

    const d98 = decodeGen3_2198(
      makeIsoTp([
        '61',
        '98',
        ...hexU16((-52.4 + 327.68) * 100).split(' '),
        hexByte((21 + 64) * 2),
        hexByte((25 + 64) * 2),
        hexByte(8.5 * 2),
        hexByte(60.5 * 2),
      ])
    );
    expect(d98).not.toBeNull();
    expect(d98!.currentA).toBeCloseTo(-52.4, 1);
    expect(d98!.deltaSocPct).toBeCloseTo(8.5, 1);
    expect(d98!.socPct).toBeCloseTo(60.5, 1);
  });
});

describe('Prius HV Doctor — Fan Override, Thermal Curve & BLE Hex Encoding', () => {
  it('builds exact Toyota Mode 30 cooling fan frames for Gen 2 (7E3) and Gen 3 (7E2)', () => {
    expect(buildFanSpeedCommand('gen2', 6)).toMatchObject({
      header: '7E3',
      rxFilter: '7EB',
      cmd: '30810606',
    });
    expect(buildFanSpeedCommand('gen3', 0)).toMatchObject({
      header: '7E2',
      rxFilter: '7EA',
      cmd: '30810600',
    });
  });

  it('computes thermal auto-fan steps and Arrhenius lifespan multiplier', () => {
    expect(computeRecommendedFanSpeed(29, 32)).toBe(0);
    expect(computeRecommendedFanSpeed(32, 32)).toBe(3);
    expect(computeRecommendedFanSpeed(40.5, 32)).toBe(6);
    expect(estimateThermalLifeMultiplier(42, 32)).toBe(2);
  });

  it('encodes Android Capacitor BLE writes as compact even-length hex with zero spaces', () => {
    const bytes = new TextEncoder().encode('30810606\r');
    const hex = bytesToCompactHex(bytes);
    expect(hex).toBe('33303831303630360d');
    expect(hex).not.toContain(' ');
    expect(hex.length % 2).toBe(0);

    const roundTrip = new TextDecoder().decode(decodeBleNotificationValue(hex));
    expect(roundTrip).toBe('30810606\r');
  });
});

describe('Prius HV Doctor — Health Analysis, Load Test & HV DTC Parsing', () => {
  it('flags Block #8 failing under both resting diagnosis and Ohm-law load test', () => {
    const restVoltages = [
      15.5, 15.49, 15.48, 15.47, 15.46, 15.44, 15.42, 14.12, 15.43, 15.45, 15.47, 15.48, 15.49,
      15.5,
    ];
    const loadVoltages = restVoltages.map((v, idx) => (idx === 7 ? v - 2.35 : v - 1.1));
    const ir = [21, 21, 22, 22, 23, 24, 25, 42, 24, 23, 22, 22, 21, 21];

    const restSnap: PriusPackSnapshot = {
      timestamp: 1000,
      generation: 'gen2',
      blocks: buildBlocks(restVoltages, ir),
      packVoltageV: 215.2,
      currentA: -1.5,
      powerKw: -0.32,
      socPct: 54,
      deltaSocPct: 24,
      intakeTempC: 25,
      tempsC: [32, 38, 33],
      maxTempC: 38,
      fanSpeed: 2,
      fanDutyPct: 33,
      aux12V: 13.7,
      chargeLimitKw: 21,
      dischargeLimitKw: 25,
    };

    const loadSnap: PriusPackSnapshot = {
      ...restSnap,
      timestamp: 5000,
      blocks: buildBlocks(loadVoltages, ir),
      currentA: -62.5,
      powerKw: -12.4,
    };

    const diag = analyzePriusPack(restSnap);
    expect(diag.status).toBe('critical');
    expect(diag.minBlock).toBe(8);
    expect(diag.deltaV).toBeCloseTo(1.38, 2);
    expect(diag.suspectBlocks).toContain(8);

    const report = evaluateLoadTest(restSnap, loadSnap, restSnap, -62.5);
    expect(report.blocks[7].status).toBe('failing');
    expect(report.blocks[7].sagV).toBeCloseTo(2.35, 2);
    expect(report.blocks[7].calculatedIR_mOhm).toBeGreaterThan(35);
    expect(report.verdict).toContain('Block #8');
    expect(report.grade).toMatch(/[DF]/);
  });

  it('decodes P0A80, P3018 (Block #8), P0A93, and P0A82 from CAN Mode 03 responses', () => {
    // P0A80 = 0A 80, P3018 = 30 18, P0A93 = 0A 93, P0A82 = 0A 82
    const raw = makeIsoTp(['43', '04', '0A', '80', '30', '18', '0A', '93', '0A', '82']);
    const dtcs = parseCanDtcs(raw, 0x43, 'HV Battery ECU (7E3)');
    expect(dtcs.map((d) => d.code)).toEqual(['P0A80', 'P3018', 'P0A93', 'P0A82']);
    const b8 = dtcs.find((d) => d.code === 'P3018');
    expect(b8?.affectedBlock).toBe(8);
    expect(b8?.title).toContain('Modules 15 & 16');
  });
});

describe('Prius HV Doctor — End-to-End Simulator Engine Integration', () => {
  it('polls Gen 2 failing_block8_gen2, detects P0A80/P3018, overrides Fan Speed 6, and clears DTCs', async () => {
    const engine = new PriusElmEngine();
    await engine.connectSimulator('failing_block8_gen2');

    const snap = await engine.pollPackSnapshot('gen2');
    expect(snap.generation).toBe('gen2');
    expect(snap.blocks).toHaveLength(14);
    expect(snap.blocks[7].voltageV).toBeLessThan(snap.blocks[0].voltageV - 1.0);

    const fanRes = await engine.setCoolingFanSpeed(6, 'gen2');
    expect(fanRes.ok).toBe(true);
    expect(fanRes.command).toBe('7E3 -> 30810606');

    const snapAfterFan = await engine.pollPackSnapshot('gen2');
    expect(snapAfterFan.fanSpeed).toBe(6);

    const dtcsBefore = await engine.scanPriusDtcs('gen2');
    expect(dtcsBefore.some((d) => d.code === 'P0A80')).toBe(true);
    expect(dtcsBefore.some((d) => d.code === 'P3018')).toBe(true);

    const clearRes = await engine.clearPriusDtcs('gen2');
    expect(clearRes.ok).toBe(true);

    const dtcsAfter = await engine.scanPriusDtcs('gen2');
    expect(dtcsAfter).toHaveLength(0);

    await engine.disconnect();
  });

  it('polls Gen 3 hot_fan_clogged scenario and actively cools center temp with Fan Speed 6', async () => {
    const engine = new PriusElmEngine();
    await engine.connectSimulator('hot_fan_clogged');

    const hotSnap = await engine.pollPackSnapshot('gen3');
    expect(hotSnap.generation).toBe('gen3');
    expect(hotSnap.maxTempC!).toBeGreaterThan(42);

    await engine.setCoolingFanSpeed(6, 'gen3');
    engine.setSimDriveLoad('idle');
    let cooledSnap = hotSnap;
    for (let i = 0; i < 6; i++) {
      cooledSnap = await engine.pollPackSnapshot('gen3');
    }
    expect(cooledSnap.fanSpeed).toBe(6);
    expect(cooledSnap.maxTempC!).toBeLessThan(hotSnap.maxTempC!);

    await engine.disconnect();
  });
});
