# Prius HV Doctor (2008–2015)

Standalone hybrid battery diagnostic analyzer, guided load tester, HV cooling fan controller, and NiMH reconditioning logger built specifically for **2008–2015 Toyota Prius** vehicles:

- **2008–2009 Gen 2 (NHW20)** — HV Battery ECU `7E3` / `7EB` (`21CE`, `21CF`, `21D0`, Mode 30 Fan `30810600..06`)
- **2010–2015 Gen 3 (ZVW30)** — HV Control / Battery ECU `7E2` / `7EA` (`2181`, `2187`, `218E`, `2195`, `2198`, Mode 30 Fan `30810600..06`)

> **Important Scope & Safety Note:** Designed for standard 28-module / 14-block **NiMH** Prius packs. Do **not** trickle-overcharge or grid-balance 2012–2015 Prius Plug-In **Lithium-Ion** packs. High-voltage packs carry lethal ~201–240 V DC potential; always wear Class 0 (1000 V) insulated gloves and pull the orange HV service plug before servicing hardware.

## Features

1. **14-Block Live Monitor** — Live voltage (`V`) and internal resistance (`mΩ`) across all 14 blocks (28 modules / 168 NiMH cells), tightly scaled bar visualization with average line, live pack KPIs (Pack V, Current A, Power kW, SOC / ΔSOC, Peak Temp, Fan Step, 12V Aux), and click-to-inspect module locator (`P3011–P3024`).
2. **Guided 15s Load & Life Expectancy Test** — Captures resting baseline, heavy discharge load (`ΔV / ΔI` calculated internal resistance per block), and voltage recovery to pinpoint failing blocks before a `P0A80` Master Warning triggers. Exports `.txt` reports.
3. **HV Cooling Fan Controller** — Direct Toyota Mode 30 active override (`Speed 1–6` or `0` OEM Auto) with automatic 2.5s keep-alive heartbeat, Smart Thermal Auto-Fan curve (`28–36 °C` target), live 4-sensor heat profile, Arrhenius lifespan gain estimator, and rear-seat blower cleaning checklist.
4. **HV Faults & Live CAN Console** — Scans Engine (`7E0`), HV Control (`7E2`), and HV Battery (`7E3`) DTCs with plain-English Prius hybrid explanations (`P0A80`, `P3011–P3024`, `P0A93`, `P0A82`, `P0AA6`, `P0AFA`, `P0A0D`), safe confirmed Mode `04` clear, and raw ISO 15765-4 CAN bus console.
5. **NiMH 3-Cycle Reconditioning Tracker** — High-voltage safety checklist and persistent local logger for 3-cycle discharge (`134 V → 100 V → 84 V`) & ~350 mA top-balance recovery sessions with `.txt` export.
6. **Hardware & Virtual Bench** — Works offline as a PWA or native Android APK via Bluetooth LE ELM327 (Veepeak OBDCheck BLE, Vgate iCar Pro, OBDLink CX), USB/Serial ELM327 (`38400` / `115200` baud), or the built-in 4-scenario Virtual Prius Bench Simulator.

## Ubuntu Desktop Install (.deb)

Download `prius-hv-doctor_1.0.0_all.deb` and install with:

```bash
sudo apt install ./prius-hv-doctor_1.0.0_all.deb
```

Then open **Prius HV Doctor** from your Ubuntu Applications menu or run `prius-hv-doctor` in a terminal.
For USB ELM327 OBD-II cables, add your user to `dialout` once (then log out and back in):

```bash
sudo usermod -aG dialout $USER
```

To stop the background local server at any time: `prius-hv-doctor --stop`.
To uninstall: `sudo apt remove prius-hv-doctor`.

## Development & Build

```bash
npm install
npm run dev             # Local development server
npm run typecheck       # TypeScript check
npm run lint            # oxlint check
npm test                # Vitest unit & integration suite
npm run build           # Production offline PWA build -> dist/
./build-ubuntu-deb.sh   # Native Ubuntu/Debian .deb package
./build-android-apk.sh  # Native Android APK build (requires Android SDK)
```
