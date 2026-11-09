# D3404 — Barcode, Printer, Scale & POS Hardware

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored device abstraction design. Supported models are **not** selected (ADR-B3). Not approved. |
| Owner / reviewers | Hardware/edge lead (owner); Product owner, QA lead, Legal (metrology) |
| Sources | D3202, D3401, D3104; UC-059, 089, 120, UC-G15–G19; features SRC-018, 023–024, 030, 252–257 |
| Depends on | POS; edge architecture |
| Required before | Hardware integration (R1 barcode/printer basics, R8 advanced) |

## 1. Principle
Hardware is an **input/output adapter**. A device reading (scan, weight, tag, sensor value) becomes a canonical event consumed by a validated business command; a device never changes stock or money directly.

## 2. Device classes and canonical events
| Class | Events / operations | Priority |
|---|---|---|
| Barcode scanner (USB HID keyboard-wedge, Bluetooth, camera) | `BarcodeScanned(value, symbology, device)` | R1 |
| Receipt printer (thermal 58/80 mm; ESC/POS) | `PrintRequested(template, data)`, `PrintCompleted/Failed` | R3 |
| Label printer | print barcode labels (UC-059) | R1–R3 |
| Cash drawer | open on cash tender (via printer kick or USB) | R3 |
| Customer display / scanner-scale | optional | later |
| Weighing scale (serial/USB/Bluetooth) | `WeightCaptured(value, unit, stable, tare)` | R8 |
| RFID reader | `RFIDTagObserved(tag, reader)` | R8 |
| Electronic shelf labels | price update jobs | R8 |
| IoT sensors (temperature/humidity) | `SensorReadingReceived(value, unit, sensor)` | R8 |

## 3. Architecture
Device adapters live in the edge/local agent (and browser WebHID/WebUSB/WebSerial/Bluetooth where supported); drivers implement interface `Device{connect, status, capabilities, onEvent}`; configuration in tenant settings (device registry per branch/counter); heartbeat and diagnostics; hot-plug handling; offline-capable (works without central connectivity); logging without personal data.

## 4. Behavioural rules
1. **Barcode:** scans resolve through `ProductLookup`; unknown barcode → prompt; multi-match (pack/barcode) → chooser; duplicates within a debounce window are ignored; symbologies supported configurable; focus management keeps scan input active.
2. **Printing:** asynchronous; spool and retry; print failure never rolls back a sale; reprint logged as copy; Devanagari rendering verified per model (bitmap fallback); paper-out and cover-open states surfaced.
3. **Scale:** capture only when stable; tare handling; legal-for-trade flag and calibration record (certificate, due date); manual override permissioned and audited; unit conversion from scale unit to SKU UOM.
4. **RFID/ESL/IoT:** see UC-G17/G18/G19; events authenticated per device; idempotent processing; mismatches become tasks.
5. **Security:** device pairing by admin; per-device identity for networked devices; firmware/driver versions tracked; no unauthenticated network listeners on POS machines.

## 5. Compatibility programme
Maintain a **supported hardware list** with tested models, firmware, connection types, known limitations and setup guides; test lab matrix: OS versions × devices × connection types; certification checklist for adding a model; low-end PC performance tests; fallback to browser/system print dialog when no driver.

## 6. Calibration and maintenance
Scale calibration schedule and records; printer maintenance reminders; device health report (offline devices, error rates); replacement procedure with re-pairing.

## 7. Tests
Adapter contract tests with simulators; scan flood/duplicate debounce; print queue under failure; scale unstable/disconnect; RFID duplicate reads; sensor late readings; permission for manual override; hot-plug; Devanagari print samples; offline operation.

## 8. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3404-OD-01 | Supported models and connection types (ADR-B3) | Product + Engineering |
| D3404-OD-02 | Browser vs desktop-shell device access | Architect |
| D3404-OD-03 | Legal-metrology requirements for scales | Legal |
| D3404-OD-04 | Hardware procurement/support model | Commercial |

## 9. Acceptance criteria
- AC-D3404-01: Supported list exists with tested devices; each passes the adapter contract tests.
- AC-D3404-02: No device event path mutates stock or money without a validated command.
- AC-D3404-03: Reviewer records decision.

## 10. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
