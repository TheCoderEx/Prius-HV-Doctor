import {
  buildBlocks,
  buildFanSpeedCommand,
  decodeGen2_21CE,
  decodeGen2_21CF,
  decodeGen2_21D0,
  decodeGen3_2181,
  decodeGen3_2187,
  decodeGen3_218E,
  decodeGen3_2195,
  decodeGen3_2198,
  getPriusEcuHeaders,
  isElmError,
  parseCanDtcs,
} from './protocol';
import type {
  PriusDtcEntry,
  PriusGeneration,
  PriusPackSnapshot,
  SimDriveLoad,
  SimScenarioId,
  TransportMode,
} from './types';

interface BleProfile {
  name: string;
  service: string;
  notifyChar: string;
  writeChar: string;
}

const ELM327_BLE_PROFILES: BleProfile[] = [
  {
    name: 'ELM327 FFF0 (Veepeak / Generic BLE)',
    service: '0000fff0-0000-1000-8000-00805f9b34fb',
    notifyChar: '0000fff1-0000-1000-8000-00805f9b34fb',
    writeChar: '0000fff2-0000-1000-8000-00805f9b34fb',
  },
  {
    name: 'ELM327 18F0 (Vgate iCar Pro / OBDLink CX)',
    service: '000018f0-0000-1000-8000-00805f9b34fb',
    notifyChar: '00002af0-0000-1000-8000-00805f9b34fb',
    writeChar: '00002af1-0000-1000-8000-00805f9b34fb',
  },
  {
    name: 'HM-10 / FFE0 UART Bridge',
    service: '0000ffe0-0000-1000-8000-00805f9b34fb',
    notifyChar: '0000ffe1-0000-1000-8000-00805f9b34fb',
    writeChar: '0000ffe1-0000-1000-8000-00805f9b34fb',
  },
  {
    name: 'Nordic UART Service (NUS)',
    service: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
    notifyChar: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
    writeChar: '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
  },
];

interface CapacitorBlePlugin {
  initialize: (opts?: { androidNeverForLocation?: boolean }) => Promise<void>;
  requestDevice: (opts?: { optionalServices?: string[] }) => Promise<{ deviceId: string; name?: string }>;
  connect: (opts: { deviceId: string }) => Promise<void>;
  disconnect: (opts: { deviceId: string }) => Promise<void>;
  getServices: (opts: { deviceId: string }) => Promise<{
    services: Array<{
      uuid: string;
      characteristics?: Array<{ uuid: string; properties?: { writeWithoutResponse?: boolean } }>;
    }>;
  }>;
  startNotifications: (opts: { deviceId: string; service: string; characteristic: string }) => Promise<void>;
  stopNotifications: (opts: { deviceId: string; service: string; characteristic: string }) => Promise<void>;
  write: (opts: { deviceId: string; service: string; characteristic: string; value: string }) => Promise<void>;
  writeWithoutResponse?: (opts: {
    deviceId: string;
    service: string;
    characteristic: string;
    value: string;
  }) => Promise<void>;
  addListener?: (
    eventName: string,
    fn: (event: { value?: string | DataView | ArrayBuffer }) => void
  ) => Promise<{ remove: () => Promise<void> | void }> | { remove: () => Promise<void> | void };
}

interface WebBleDevice {
  name?: string;
  gatt?: {
    connected: boolean;
    connect: () => Promise<{
      getPrimaryService: (uuid: string) => Promise<{
        getCharacteristic: (uuid: string) => Promise<WebBleChar>;
      }>;
    }>;
    disconnect: () => void;
  };
  addEventListener: (ev: string, fn: () => void) => void;
  removeEventListener?: (ev: string, fn: () => void) => void;
}

interface WebBleChar {
  value?: DataView;
  properties?: { writeWithoutResponse?: boolean };
  startNotifications: () => Promise<WebBleChar>;
  writeValue: (data: BufferSource) => Promise<void>;
  writeValueWithResponse?: (data: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (data: BufferSource) => Promise<void>;
  addEventListener: (ev: string, fn: (e: Event) => void) => void;
  removeEventListener?: (ev: string, fn: (e: Event) => void) => void;
}

interface WebSerialPort {
  open: (opts: { baudRate: number }) => Promise<void>;
  close: () => Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

type FrameListener = (dir: 'tx' | 'rx' | 'info' | 'error', payload: string, note?: string) => void;

/**
 * Compact even-length hex encoding strictly required by `@capacitor-community/bluetooth-le` v8
 * (`Conversion.kt` `stringToBytes` rejects spaces and odd lengths).
 */
export function bytesToCompactHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function decodeBleNotificationValue(value: string | DataView | ArrayBuffer | undefined): Uint8Array {
  if (!value) return new Uint8Array(0);
  if (value instanceof DataView) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  const clean = value.replace(/[^0-9A-Fa-f]/g, '');
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function getCapacitorBlePlugin(): CapacitorBlePlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { BluetoothLe?: CapacitorBlePlugin } };
  }).Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  return cap.Plugins?.BluetoothLe ?? null;
}

function chunkBytes(bytes: Uint8Array, size = 20): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += size) {
    chunks.push(bytes.slice(i, i + size));
  }
  return chunks;
}

function hexByte(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .toUpperCase()
    .padStart(2, '0');
}

function hexU16(n: number): string {
  const clamped = Math.max(0, Math.min(65535, Math.round(n)));
  return `${hexByte(clamped >> 8)} ${hexByte(clamped & 0xff)}`;
}

function formatIsoTp(bytesHex: string[]): string {
  if (bytesHex.length <= 7) {
    return bytesHex.join(' ');
  }
  const lenHex = bytesHex.length.toString(16).toUpperCase().padStart(3, '0');
  const lines = [lenHex];
  lines.push(`0: ${bytesHex.slice(0, 6).join(' ')}`);
  let offset = 6;
  let seq = 1;
  while (offset < bytesHex.length) {
    lines.push(`${(seq & 0x0f).toString(16).toUpperCase()}: ${bytesHex.slice(offset, offset + 7).join(' ')}`);
    offset += 7;
    seq += 1;
  }
  return lines.join('\n');
}

interface SimPackState {
  generation: PriusGeneration;
  scenario: SimScenarioId;
  driveLoad: SimDriveLoad;
  socPct: number;
  baseBlockV: number[];
  baseIR: number[];
  tempsC: [number, number, number];
  intakeTempC: number;
  aux12V: number;
  fanOverride: number | null; // null = OEM auto, 0..6 = manual
  activeFanSpeed: number;
  dtcs: string[];
  activeHeader: string;
}

function createSimState(scenario: SimScenarioId): SimPackState {
  switch (scenario) {
    case 'healthy_gen3':
      return {
        generation: 'gen3',
        scenario,
        driveLoad: 'idle',
        socPct: 61.5,
        baseBlockV: [15.66, 15.68, 15.65, 15.67, 15.64, 15.63, 15.62, 15.63, 15.65, 15.66, 15.67, 15.68, 15.66, 15.67],
        baseIR: [20, 21, 20, 21, 22, 22, 22, 22, 21, 21, 20, 21, 20, 20],
        tempsC: [27.4, 29.1, 27.8],
        intakeTempC: 23.2,
        aux12V: 13.9,
        fanOverride: null,
        activeFanSpeed: 0,
        dtcs: [],
        activeHeader: '7E2',
      };
    case 'aging_center_gen3':
      return {
        generation: 'gen3',
        scenario,
        driveLoad: 'idle',
        socPct: 56.5,
        baseBlockV: [15.58, 15.56, 15.52, 15.46, 15.38, 15.26, 15.16, 15.14, 15.28, 15.42, 15.51, 15.55, 15.57, 15.59],
        baseIR: [21, 21, 22, 23, 25, 28, 30, 31, 27, 24, 22, 22, 21, 21],
        tempsC: [31.5, 36.8, 32.1],
        intakeTempC: 25.0,
        aux12V: 13.7,
        fanOverride: null,
        activeFanSpeed: 1,
        dtcs: ['P0A7F'],
        activeHeader: '7E2',
      };
    case 'failing_block8_gen2':
      return {
        generation: 'gen2',
        scenario,
        driveLoad: 'idle',
        socPct: 52.0,
        baseBlockV: [15.48, 15.46, 15.44, 15.40, 15.36, 15.32, 15.26, 14.08, 15.30, 15.36, 15.42, 15.45, 15.46, 15.49],
        baseIR: [22, 22, 23, 24, 25, 26, 27, 41, 26, 25, 23, 23, 22, 22],
        tempsC: [33.2, 39.4, 34.0],
        intakeTempC: 26.5,
        aux12V: 13.6,
        fanOverride: null,
        activeFanSpeed: 2,
        dtcs: ['P0A80', 'P3018', 'P3000'],
        activeHeader: '7E3',
      };
    case 'hot_fan_clogged':
      return {
        generation: 'gen3',
        scenario,
        driveLoad: 'drive_load',
        socPct: 58.0,
        baseBlockV: [15.54, 15.52, 15.50, 15.48, 15.44, 15.40, 15.36, 15.38, 15.42, 15.46, 15.50, 15.52, 15.53, 15.55],
        baseIR: [22, 22, 23, 23, 24, 25, 26, 26, 25, 24, 23, 23, 22, 22],
        tempsC: [39.8, 44.6, 40.5],
        intakeTempC: 28.4,
        aux12V: 13.8,
        fanOverride: null,
        activeFanSpeed: 1,
        dtcs: ['P0A82'],
        activeHeader: '7E2',
      };
  }
}

export class PriusElmEngine {
  public mode: TransportMode = 'disconnected';
  public adapterName = 'Not Connected';
  public firmware = '—';
  public generation: PriusGeneration = 'gen3';

  private sim: SimPackState = createSimState('aging_center_gen3');
  private listeners = new Set<FrameListener>();

  // BLE / Serial handles
  private bleDevice: WebBleDevice | null = null;
  private bleWriteChar: WebBleChar | null = null;
  private bleNotifyChar: WebBleChar | null = null;
  private bleValueListener: ((e: Event) => void) | null = null;
  private bleDisconnectListener: (() => void) | null = null;

  private capDeviceId: string | null = null;
  private capService: string | null = null;
  private capNotify: string | null = null;
  private capWrite: string | null = null;
  private capNoResp = false;
  private capNotifyHandle: { remove: () => Promise<void> | void } | null = null;
  private capDisconnectHandle: { remove: () => Promise<void> | void } | null = null;

  private serialPort: WebSerialPort | null = null;
  private serialWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private serialReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private serialActive = false;

  private rxBuffer = '';
  private pendingResolve: ((resp: string) => void) | null = null;
  private pendingReject: ((err: Error) => void) | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private lastHeader = '';

  public onFrame(fn: FrameListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(dir: 'tx' | 'rx' | 'info' | 'error', payload: string, note?: string) {
    this.listeners.forEach((fn) => fn(dir, payload, note));
  }

  public isCapacitorBleAvailable(): boolean {
    return getCapacitorBlePlugin() !== null;
  }

  public isWebBluetoothAvailable(): boolean {
    return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
  }

  public isWebSerialAvailable(): boolean {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  public setSimScenario(scenario: SimScenarioId) {
    this.sim = createSimState(scenario);
    this.generation = this.sim.generation;
    this.emit('info', `Loaded Virtual Prius scenario: ${scenario} (${this.generation.toUpperCase()})`);
  }

  public setSimDriveLoad(load: SimDriveLoad) {
    this.sim.driveLoad = load;
  }

  public getSimScenario(): SimScenarioId {
    return this.sim.scenario;
  }

  public async connectSimulator(scenario: SimScenarioId = 'aging_center_gen3'): Promise<void> {
    await this.disconnect();
    this.sim = createSimState(scenario);
    this.generation = this.sim.generation;
    this.mode = 'simulator';
    this.adapterName = `Virtual Prius Bench (${this.generation === 'gen2' ? '2008–09 Gen 2' : '2010–15 Gen 3'})`;
    this.firmware = 'ELM327 v1.5 · ISO 15765-4 CAN 500k';
    this.lastHeader = '';
    this.emit('info', `Connected to ${this.adapterName}`);
    await this.sendCommand('ATSP6', 'Select CAN 11-bit 500 kbps (Prius HSD)');
  }

  public async connectBluetooth(gen: PriusGeneration): Promise<void> {
    this.generation = gen;
    if (this.isCapacitorBleAvailable()) {
      await this.connectCapacitorBle(gen);
      return;
    }
    if (!this.isWebBluetoothAvailable()) {
      throw new Error('Bluetooth LE is unavailable in this browser. Use Chrome/Edge or the Android APK.');
    }

    await this.disconnect();
    const bt = (navigator as unknown as {
      bluetooth: {
        requestDevice: (opts: { acceptAllDevices: boolean; optionalServices: string[] }) => Promise<WebBleDevice>;
      };
    }).bluetooth;

    const device = await bt.requestDevice({
      acceptAllDevices: true,
      optionalServices: ELM327_BLE_PROFILES.map((p) => p.service),
    });

    if (!device.gatt) throw new Error('Selected BLE device has no GATT server.');
    const server = await device.gatt.connect();

    let matchedWrite: WebBleChar | null = null;
    let matchedNotify: WebBleChar | null = null;
    let matchedName = '';

    for (const profile of ELM327_BLE_PROFILES) {
      try {
        const svc = await server.getPrimaryService(profile.service);
        matchedNotify = await svc.getCharacteristic(profile.notifyChar);
        matchedWrite = await svc.getCharacteristic(profile.writeChar);
        matchedName = profile.name;
        break;
      } catch {
        // try next profile
      }
    }

    if (!matchedWrite || !matchedNotify) {
      device.gatt.disconnect();
      throw new Error('No compatible ELM327 GATT UART service found on this adapter.');
    }

    const decoder = new TextDecoder();
    this.bleValueListener = (ev: Event) => {
      const target = ev.target as unknown as WebBleChar;
      if (!target?.value) return;
      const bytes = new Uint8Array(target.value.buffer, target.value.byteOffset, target.value.byteLength);
      this.handleIncomingData(decoder.decode(bytes, { stream: true }));
    };
    matchedNotify.addEventListener('characteristicvaluechanged', this.bleValueListener);
    await matchedNotify.startNotifications();

    this.bleDisconnectListener = () => {
      this.emit('error', 'Bluetooth LE adapter disconnected.');
      void this.disconnect();
    };
    device.addEventListener('gattserverdisconnected', this.bleDisconnectListener);

    this.bleDevice = device;
    this.bleWriteChar = matchedWrite;
    this.bleNotifyChar = matchedNotify;
    this.mode = 'ble';
    this.adapterName = device.name || 'ELM327 BLE';
    this.emit('info', `Bound BLE profile: ${matchedName}`);
    await this.initElmForPrius();
  }

  private async connectCapacitorBle(gen: PriusGeneration): Promise<void> {
    const plugin = getCapacitorBlePlugin();
    if (!plugin) throw new Error('Native Android Capacitor BLE plugin unavailable.');

    await this.disconnect();
    this.generation = gen;
    await plugin.initialize({ androidNeverForLocation: true });

    const device = await plugin.requestDevice({
      optionalServices: ELM327_BLE_PROFILES.map((p) => p.service),
    });

    await plugin.connect({ deviceId: device.deviceId });

    try {
      const { services } = await plugin.getServices({ deviceId: device.deviceId });
      let matched: { service: string; notify: string; write: string; noResp: boolean; name: string } | null = null;
      for (const profile of ELM327_BLE_PROFILES) {
        const svc = services.find((s) => s.uuid.toLowerCase() === profile.service.toLowerCase());
        if (!svc) continue;
        const chars = svc.characteristics ?? [];
        const nChar = chars.find((c) => c.uuid.toLowerCase() === profile.notifyChar.toLowerCase());
        const wChar = chars.find((c) => c.uuid.toLowerCase() === profile.writeChar.toLowerCase());
        if (nChar && wChar) {
          matched = {
            service: svc.uuid,
            notify: nChar.uuid,
            write: wChar.uuid,
            noResp: Boolean(wChar.properties?.writeWithoutResponse),
            name: profile.name,
          };
          break;
        }
      }
      if (!matched) {
        throw new Error('No compatible ELM327 GATT UART service found on Android BLE device.');
      }

      const decoder = new TextDecoder();
      if (plugin.addListener) {
        this.capNotifyHandle = await plugin.addListener(
          `notification|${device.deviceId}|${matched.service.toLowerCase()}|${matched.notify.toLowerCase()}`,
          (ev) => {
            const bytes = decodeBleNotificationValue(ev?.value);
            if (bytes.length > 0) this.handleIncomingData(decoder.decode(bytes, { stream: true }));
          }
        );
        this.capDisconnectHandle = await plugin.addListener(`disconnected|${device.deviceId}`, () => {
          this.emit('error', 'Android BLE adapter disconnected.');
          void this.disconnect();
        });
      }

      await plugin.startNotifications({
        deviceId: device.deviceId,
        service: matched.service,
        characteristic: matched.notify,
      });

      this.capDeviceId = device.deviceId;
      this.capService = matched.service;
      this.capNotify = matched.notify;
      this.capWrite = matched.write;
      this.capNoResp = matched.noResp;
      this.mode = 'capacitor-ble';
      this.adapterName = `${device.name || 'ELM327'} (Android BLE)`;
      this.emit('info', `Bound Android BLE: ${matched.name}`);
      await this.initElmForPrius();
    } catch (err) {
      await plugin.disconnect({ deviceId: device.deviceId }).catch(() => {});
      await this.disconnect();
      throw err;
    }
  }

  public async connectWebSerial(gen: PriusGeneration, baudRate: 38400 | 115200 = 115200): Promise<void> {
    if (!this.isWebSerialAvailable()) {
      throw new Error('Web Serial is unavailable. Use Chrome or Edge on desktop.');
    }
    await this.disconnect();
    this.generation = gen;

    const serial = (navigator as unknown as { serial: { requestPort: () => Promise<WebSerialPort> } }).serial;
    const port = await serial.requestPort();
    await port.open({ baudRate });
    if (!port.readable || !port.writable) {
      await port.close();
      throw new Error('Serial port lacks readable/writable streams.');
    }

    this.serialPort = port;
    this.serialWriter = port.writable.getWriter();
    this.serialReader = port.readable.getReader();
    this.serialActive = true;
    this.mode = 'serial';
    this.adapterName = `USB / SPP Serial (${baudRate} baud)`;
    void this.readSerialLoop();
    await this.initElmForPrius();
  }

  private async readSerialLoop() {
    const decoder = new TextDecoder();
    try {
      while (this.serialActive && this.serialReader) {
        const { value, done } = await this.serialReader.read();
        if (done) break;
        if (value) this.handleIncomingData(decoder.decode(value, { stream: true }));
      }
    } catch {
      if (this.serialActive) {
        this.emit('error', 'Serial OBD adapter disconnected.');
        void this.disconnect();
      }
    }
  }

  private async initElmForPrius() {
    const reset = await this.sendCommand('ATZ', 'Reset ELM327 IC', 5000);
    const m = reset.match(/ELM327\s+v[\d.]+/i);
    this.firmware = m ? m[0] : 'ELM327 v1.5';
    await this.sendCommand('ATE0', 'Disable echo');
    await this.sendCommand('ATL0', 'Disable linefeeds');
    await this.sendCommand('ATS1', 'Enable byte spacing');
    await this.sendCommand('ATH0', 'Hide CAN headers');
    await this.sendCommand('ATCAF1', 'Enable ISO-TP auto formatting');
    await this.sendCommand('ATSP6', 'Select ISO 15765-4 CAN 11-bit 500k (Prius)');
    this.lastHeader = '';
  }

  public async disconnect(): Promise<void> {
    this.serialActive = false;
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    if (this.pendingReject) {
      this.pendingReject(new Error('Disconnected'));
      this.pendingResolve = null;
      this.pendingReject = null;
    }
    try {
      if (this.bleNotifyChar && this.bleValueListener) {
        this.bleNotifyChar.removeEventListener?.('characteristicvaluechanged', this.bleValueListener);
      }
      if (this.bleDevice && this.bleDisconnectListener) {
        this.bleDevice.removeEventListener?.('gattserverdisconnected', this.bleDisconnectListener);
      }
      if (this.bleDevice?.gatt?.connected) this.bleDevice.gatt.disconnect();
    } catch {
      // ignore
    }
    try {
      if (this.capNotifyHandle) await this.capNotifyHandle.remove();
      if (this.capDisconnectHandle) await this.capDisconnectHandle.remove();
      const plugin = getCapacitorBlePlugin();
      if (plugin && this.capDeviceId) {
        if (this.capService && this.capNotify) {
          await plugin.stopNotifications({
            deviceId: this.capDeviceId,
            service: this.capService,
            characteristic: this.capNotify,
          }).catch(() => {});
        }
        await plugin.disconnect({ deviceId: this.capDeviceId }).catch(() => {});
      }
    } catch {
      // ignore
    }
    try {
      if (this.serialReader) {
        await this.serialReader.cancel();
        this.serialReader.releaseLock();
      }
      if (this.serialWriter) this.serialWriter.releaseLock();
      if (this.serialPort) await this.serialPort.close();
    } catch {
      // ignore
    }

    this.bleDevice = null;
    this.bleWriteChar = null;
    this.bleNotifyChar = null;
    this.bleValueListener = null;
    this.bleDisconnectListener = null;
    this.capDeviceId = null;
    this.capService = null;
    this.capNotify = null;
    this.capWrite = null;
    this.capNotifyHandle = null;
    this.capDisconnectHandle = null;
    this.serialPort = null;
    this.serialWriter = null;
    this.serialReader = null;
    this.rxBuffer = '';
    this.lastHeader = '';
    this.mode = 'disconnected';
    this.adapterName = 'Not Connected';
  }

  public sendCommand(cmd: string, note?: string, timeoutMs = 3500): Promise<string> {
    const clean = cmd.trim().toUpperCase();
    const job = this.queue.then(() => this.executeCommand(clean, note, timeoutMs));
    this.queue = job.catch(() => {});
    return job;
  }

  private async setHeaderIfNeeded(txHeader: string, rxFilter: string) {
    const key = `${txHeader}:${rxFilter}`;
    if (this.lastHeader === key) return;
    await this.sendCommand(`ATSH ${txHeader}`, `Target ECU ${txHeader}`);
    await this.sendCommand(`ATCRA ${rxFilter}`, `Filter RX ${rxFilter}`);
    this.lastHeader = key;
  }

  public async pollPackSnapshot(gen: PriusGeneration = this.generation): Promise<PriusPackSnapshot> {
    const hdr = getPriusEcuHeaders(gen);
    await this.setHeaderIfNeeded(hdr.hvBatteryTx, hdr.hvBatteryRx);

    if (gen === 'gen2') {
      const rawCE = await this.sendCommand('21CE', 'Gen 2: SOC, Current & 14 Block Voltages');
      const rawCF = await this.sendCommand('21CF', 'Gen 2: Pack Temps, Fan Speed & Limits');
      const rawD0 = await this.sendCommand('21D0', 'Gen 2: 14 Block Internal Resistances');

      const ce = decodeGen2_21CE(rawCE);
      const cf = decodeGen2_21CF(rawCF);
      const d0 = decodeGen2_21D0(rawD0);

      if (!ce) {
        throw new Error('No Gen 2 HV Battery (7E3 / 21CE) response. Ensure Prius is in READY mode.');
      }
      const blocks = buildBlocks(ce.blockVoltages, d0?.resistancesMOhm ?? null);
      const packVoltageV = Number(blocks.reduce((sum, b) => sum + b.voltageV, 0).toFixed(1));
      const powerKw = Number(((packVoltageV * ce.currentA) / 1000).toFixed(2));
      const temps = cf?.tempsC ?? [];
      return {
        timestamp: Date.now(),
        generation: 'gen2',
        blocks,
        packVoltageV,
        currentA: ce.currentA,
        powerKw,
        socPct: ce.socPct,
        deltaSocPct: cf?.deltaSocPct ?? null,
        intakeTempC: cf?.intakeTempC ?? null,
        tempsC: temps,
        maxTempC: temps.length ? Math.max(...temps) : null,
        fanSpeed: cf?.fanSpeed ?? 0,
        fanDutyPct: cf ? Math.round((cf.fanSpeed / 6) * 100) : null,
        aux12V: cf?.aux12V ?? null,
        chargeLimitKw: cf?.chargeLimitKw ?? null,
        dischargeLimitKw: cf?.dischargeLimitKw ?? null,
      };
    }

    // Gen 3 (2010–2015 ZVW30): 7E2 / 7EA
    const raw81 = await this.sendCommand('2181', 'Gen 3: 14 Block Voltages & Aux 12V');
    const raw87 = await this.sendCommand('2187', 'Gen 3: Intake & 3 HV Pack Temperatures');
    const raw95 = await this.sendCommand('2195', 'Gen 3: 14 Block Internal Resistances');
    const raw98 = await this.sendCommand('2198', 'Gen 3: Current, SOC, Delta SOC & Limits');
    const raw8E = await this.sendCommand('218E', 'Gen 3: HV Cooling Fan Speed').catch(() => '');

    const d81 = decodeGen3_2181(raw81);
    const d87 = decodeGen3_2187(raw87);
    const d95 = decodeGen3_2195(raw95);
    const d98 = decodeGen3_2198(raw98);
    const d8E = decodeGen3_218E(raw8E);

    if (!d81) {
      throw new Error('No Gen 3 HV Control (7E2 / 2181) response. Ensure Prius is in READY mode.');
    }

    const blocks = buildBlocks(d81.blockVoltages, d95);
    const packVoltageV = Number(blocks.reduce((sum, b) => sum + b.voltageV, 0).toFixed(1));
    const currentA = d98?.currentA ?? 0;
    const powerKw = Number(((packVoltageV * currentA) / 1000).toFixed(2));
    const temps = d87?.tempsC ?? [];

    return {
      timestamp: Date.now(),
      generation: 'gen3',
      blocks,
      packVoltageV,
      currentA,
      powerKw,
      socPct: d98?.socPct ?? 60,
      deltaSocPct: d98?.deltaSocPct ?? null,
      intakeTempC: d87?.intakeTempC ?? null,
      tempsC: temps,
      maxTempC: temps.length ? Math.max(...temps) : null,
      fanSpeed: d8E?.fanSpeedStep ?? 0,
      fanDutyPct: d8E?.fanDutyPct ?? null,
      aux12V: d81.aux12V,
      chargeLimitKw: d98?.chargeLimitKw ?? null,
      dischargeLimitKw: d98?.dischargeLimitKw ?? null,
    };
  }

  public async setCoolingFanSpeed(
    speed: 0 | 1 | 2 | 3 | 4 | 5 | 6,
    gen: PriusGeneration = this.generation
  ): Promise<{ ok: boolean; raw: string; command: string }> {
    const spec = buildFanSpeedCommand(gen, speed);
    await this.setHeaderIfNeeded(spec.header, spec.rxFilter);
    const raw = await this.sendCommand(spec.cmd, spec.label, 2500);
    const ok = !isElmError(raw) && (raw.toUpperCase().includes('70') || raw.toUpperCase().includes('OK'));
    return { ok, raw, command: `${spec.header} -> ${spec.cmd}` };
  }

  public async scanPriusDtcs(gen: PriusGeneration = this.generation): Promise<PriusDtcEntry[]> {
    const found: PriusDtcEntry[] = [];
    const targets: Array<{ tx: string; rx: string; label: string }> =
      gen === 'gen2'
        ? [
            { tx: '7E3', rx: '7EB', label: 'HV Battery ECU (7E3)' },
            { tx: '7E2', rx: '7EA', label: 'HV Control ECU (7E2)' },
            { tx: '7E0', rx: '7E8', label: 'Engine ECU (7E0)' },
          ]
        : [
            { tx: '7E2', rx: '7EA', label: 'HV Control / Battery ECU (7E2)' },
            { tx: '7E0', rx: '7E8', label: 'Engine ECU (7E0)' },
          ];

    for (const t of targets) {
      try {
        await this.setHeaderIfNeeded(t.tx, t.rx);
        const raw03 = await this.sendCommand('03', `Scan Stored DTCs (${t.label})`, 2500);
        for (const dtc of parseCanDtcs(raw03, 0x43, t.label)) {
          if (!found.some((f) => f.code === dtc.code)) found.push(dtc);
        }
      } catch {
        // continue to next ECU
      }
    }
    return found;
  }

  public async clearPriusDtcs(gen: PriusGeneration = this.generation): Promise<{ ok: boolean; message: string }> {
    const hdr = getPriusEcuHeaders(gen);
    await this.setHeaderIfNeeded(hdr.hvBatteryTx, hdr.hvBatteryRx);
    const raw = await this.sendCommand('04', 'Clear HV Battery & Powertrain DTCs', 3500);
    if (isElmError(raw) || raw.toUpperCase().includes('7F')) {
      return {
        ok: false,
        message: `ECU rejected clear (${raw || 'No response'}). Keep Prius in IG-ON (READY OFF) or check adapter.`,
      };
    }
    return { ok: true, message: 'HV DTCs and learned Delta-SOC counters cleared (Mode 04 ACK).' };
  }

  private async executeCommand(cmd: string, note: string | undefined, timeoutMs: number): Promise<string> {
    if (this.mode === 'disconnected') throw new Error('OBD adapter is not connected.');
    this.emit('tx', cmd, note);

    if (this.mode === 'simulator') {
      await new Promise((r) => setTimeout(r, 12));
      const resp = this.simulateCommand(cmd);
      this.emit('rx', resp);
      return resp;
    }

    return new Promise<string>((resolve, reject) => {
      this.rxBuffer = '';
      this.pendingResolve = resolve;
      this.pendingReject = reject;
      this.pendingTimer = setTimeout(() => {
        this.pendingResolve = null;
        this.pendingReject = null;
        this.emit('error', `Timeout waiting for '>' on ${cmd}`);
        reject(new Error(`Command timeout: ${cmd}`));
      }, timeoutMs);

      void (async () => {
        try {
          const bytes = new TextEncoder().encode(`${cmd}\r`);
          if (this.mode === 'capacitor-ble') {
            const plugin = getCapacitorBlePlugin();
            if (!plugin || !this.capDeviceId || !this.capService || !this.capWrite) {
              throw new Error('Android BLE write handle unavailable.');
            }
            for (const chunk of chunkBytes(bytes, 20)) {
              const hex = bytesToCompactHex(chunk);
              if (this.capNoResp && plugin.writeWithoutResponse) {
                await plugin.writeWithoutResponse({
                  deviceId: this.capDeviceId,
                  service: this.capService,
                  characteristic: this.capWrite,
                  value: hex,
                });
              } else {
                await plugin.write({
                  deviceId: this.capDeviceId,
                  service: this.capService,
                  characteristic: this.capWrite,
                  value: hex,
                });
              }
            }
          } else if (this.mode === 'ble' && this.bleWriteChar) {
            for (const chunk of chunkBytes(bytes, 20)) {
              const payload = new Uint8Array(chunk);
              if (this.bleWriteChar.properties?.writeWithoutResponse && this.bleWriteChar.writeValueWithoutResponse) {
                await this.bleWriteChar.writeValueWithoutResponse(payload);
              } else if (this.bleWriteChar.writeValueWithResponse) {
                await this.bleWriteChar.writeValueWithResponse(payload);
              } else {
                await this.bleWriteChar.writeValue(payload);
              }
            }
          } else if (this.mode === 'serial' && this.serialWriter) {
            await this.serialWriter.write(bytes);
          } else {
            throw new Error('No active adapter write channel.');
          }
        } catch (err) {
          if (this.pendingTimer) clearTimeout(this.pendingTimer);
          this.pendingTimer = null;
          this.pendingResolve = null;
          this.pendingReject = null;
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      })();
    });
  }

  private handleIncomingData(chunk: string) {
    this.rxBuffer += chunk;
    while (true) {
      const idx = this.rxBuffer.indexOf('>');
      if (idx === -1) break;
      const full = this.rxBuffer
        .slice(0, idx)
        .replace(/\r+/g, '\n')
        .split('\n')
        .map((l) => l.replace(/[ \t]+/g, ' ').trim())
        .filter(Boolean)
        .join('\n');
      this.rxBuffer = this.rxBuffer.slice(idx + 1);
      if (this.pendingTimer) {
        clearTimeout(this.pendingTimer);
        this.pendingTimer = null;
      }
      const res = this.pendingResolve;
      this.pendingResolve = null;
      this.pendingReject = null;
      if (res) {
        this.emit('rx', full || 'OK');
        res(full);
      }
    }
  }

  // ============================================================================
  // Realistic 2008–2015 Prius HV Battery Bench Simulator (Exact Toyota Hex!)
  // ============================================================================

  private stepSimPhysics(): { currentA: number; blockV: number[]; ir: number[] } {
    const t = Date.now() / 1000;
    const targetA =
      this.sim.driveLoad === 'brake_load_test'
        ? -62.5 + Math.sin(t * 2.4) * 3.0
        : this.sim.driveLoad === 'drive_load'
          ? -34.0 + Math.sin(t * 1.1) * 8.0
          : this.sim.driveLoad === 'regen'
            ? 32.0 + Math.sin(t * 1.5) * 4.0
            : -1.4 + Math.sin(t * 0.7) * 0.5;

    // Gentle thermal dynamics: fan override actively cools the middle blocks!
    const oemAutoFan =
      this.sim.tempsC[1] >= 44
        ? 4
        : this.sim.tempsC[1] >= 40
          ? 2
          : this.sim.tempsC[1] >= 36
            ? 1
            : 0;
    this.sim.activeFanSpeed = this.sim.fanOverride !== null ? this.sim.fanOverride : oemAutoFan;

    const heatRate = Math.abs(targetA) > 25 ? 0.08 : 0.01;
    const coolRate = this.sim.activeFanSpeed * 0.045;
    for (let i = 0; i < 3; i++) {
      const centerFactor = i === 1 ? 1.25 : 0.95;
      const nextT = this.sim.tempsC[i] + (heatRate * centerFactor - coolRate);
      this.sim.tempsC[i] = Math.max(this.sim.intakeTempC + 2.0, Math.min(52.0, nextT));
    }

    // Apply V = V_ocv + I * R_int (currentA < 0 means discharging -> voltage sags!)
    const blockV = this.sim.baseBlockV.map((ocv, i) => {
      const irOhm = this.sim.baseIR[i] / 1000;
      const weakMultiplier =
        this.sim.scenario === 'failing_block8_gen2' && i === 7
          ? 1.9
          : this.sim.scenario === 'aging_center_gen3' && (i === 6 || i === 7)
            ? 1.35
            : 1.0;
      const sag = targetA * irOhm * weakMultiplier;
      const noise = Math.sin(t * 1.7 + i * 0.6) * 0.015;
      return Math.max(10.5, Math.min(17.6, ocv + sag + noise));
    });

    return { currentA: targetA, blockV, ir: this.sim.baseIR };
  }

  private simulateCommand(cmd: string): string {
    if (cmd === 'ATZ' || cmd === 'ATI') return 'ELM327 v1.5';
    if (cmd.startsWith('ATSH')) {
      this.sim.activeHeader = cmd.replace(/^ATSH\s*/, '').trim();
      return 'OK';
    }
    if (cmd.startsWith('AT')) return 'OK';

    // Mode 30 HV Fan Speed Override (`30810600`..`30810606`)
    const fanMatch = cmd.replace(/\s+/g, '').match(/^3081060([0-6])$/);
    if (fanMatch) {
      const step = parseInt(fanMatch[1], 10);
      this.sim.fanOverride = step === 0 ? null : step;
      if (step > 0) this.sim.activeFanSpeed = step;
      return `70 81 06 0${step}`;
    }

    // Mode 03 Stored DTCs
    if (cmd === '03') {
      if (this.sim.dtcs.length === 0) return '43 00';
      const encoded = this.sim.dtcs.flatMap((c) => {
        const prefixMap: Record<string, number> = { P: 0, C: 1, B: 2, U: 3 };
        const hi = ((prefixMap[c[0]] ?? 0) << 6) | ((parseInt(c[1], 16) & 3) << 4) | (parseInt(c[2], 16) & 0x0f);
        const lo = parseInt(c.slice(3, 5), 16) & 0xff;
        return [hexByte(hi), hexByte(lo)];
      });
      return formatIsoTp(['43', hexByte(this.sim.dtcs.length), ...encoded]);
    }

    if (cmd === '04') {
      this.sim.dtcs = [];
      return '44';
    }

    const { currentA, blockV, ir } = this.stepSimPhysics();
    const minV = Math.min(...blockV);
    const maxV = Math.max(...blockV);
    const deltaSoc = Math.min(45, Number(((maxV - minV) * 18).toFixed(1)));

    // Gen 2 PIDs (7E3)
    if (cmd === '21CE') {
      const bytes: string[] = ['61', 'CE', hexByte(this.sim.socPct * 2)];
      bytes.push(...hexU16((currentA + 327.68) * 100).split(' '));
      for (const v of blockV) {
        bytes.push(...hexU16((v + 327.68) * 100).split(' '));
      }
      return formatIsoTp(bytes);
    }

    if (cmd === '21CF') {
      const encTemp = (c: number) => hexU16((c + 327.68) * 100).split(' ');
      const fanV = this.sim.activeFanSpeed > 0 ? 7.5 + this.sim.activeFanSpeed * 0.9 : 0;
      const bytes: string[] = [
        '61',
        'CF',
        ...encTemp(this.sim.intakeTempC),
        hexByte((fanV + 25.6) / 0.2),
        hexByte((this.sim.aux12V + 25.6) / 0.2),
        hexByte(21 + 64),
        hexByte(25 + 64),
        hexByte(deltaSoc * 2),
        '00',
        hexByte(this.sim.activeFanSpeed),
        '00',
        ...encTemp(this.sim.tempsC[0]),
        ...encTemp(this.sim.tempsC[1]),
        ...encTemp(this.sim.tempsC[2]),
      ];
      return formatIsoTp(bytes);
    }

    if (cmd === '21D0') {
      const minIdx = blockV.indexOf(minV);
      const maxIdx = blockV.indexOf(maxV);
      const bytes: string[] = [
        '61',
        'D0',
        '0E',
        '00', '0A',
        '00', '00',
        '00', '04',
        '00', '18',
        ...hexU16((minV + 327.68) * 100).split(' '),
        hexByte(minIdx),
        ...hexU16((maxV + 327.68) * 100).split(' '),
        hexByte(maxIdx),
        ...ir.map((r) => hexByte(r)),
      ];
      return formatIsoTp(bytes);
    }

    // Gen 3 PIDs (7E2)
    if (cmd === '2181') {
      const bytes: string[] = ['61', '81'];
      for (const v of blockV) {
        bytes.push(...hexU16((v * 65535) / 79.99).split(' '));
      }
      bytes.push(...hexU16(((this.sim.aux12V + 40) * 65535) / 79.9).split(' '));
      return formatIsoTp(bytes);
    }

    if (cmd === '2187') {
      const encT = (c: number) => hexU16(((c + 50) * 65535) / 255.9).split(' ');
      const bytes: string[] = [
        '61',
        '87',
        ...encT(this.sim.intakeTempC),
        ...encT(this.sim.tempsC[0]),
        ...encT(this.sim.tempsC[1]),
        ...encT(this.sim.tempsC[2]),
      ];
      return formatIsoTp(bytes);
    }

    if (cmd === '218E') {
      const dutyPct = Math.round((this.sim.activeFanSpeed / 6) * 100);
      return `61 8E ${hexByte(dutyPct * 2)} 80`;
    }

    if (cmd === '2195') {
      return formatIsoTp(['61', '95', ...ir.map((r) => hexByte(r))]);
    }

    if (cmd === '2198') {
      const bytes: string[] = [
        '61',
        '98',
        ...hexU16((currentA + 327.68) * 100).split(' '),
        hexByte((21 + 64) * 2),
        hexByte((25 + 64) * 2),
        hexByte(deltaSoc * 2),
        hexByte(this.sim.socPct * 2),
        hexByte(Math.min(80, this.sim.socPct + 3) * 2),
        hexByte(Math.max(38, this.sim.socPct - 3) * 2),
      ];
      return formatIsoTp(bytes);
    }

    return 'NO DATA';
  }
}

export const priusEngine = new PriusElmEngine();
