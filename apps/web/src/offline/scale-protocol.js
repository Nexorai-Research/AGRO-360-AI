// Reading a weighing scale (UC-G15, D3404 s4). Scales talk over a serial port (USB-serial, RS-232, Bluetooth serial) in short text lines. This file turns the lines of the common
// protocols into one reading { weight, unit, stable, kind } that the server then validates (it never trusts a device: stable, tare, calibration and units are checked there too).
//   Generic continuous output, e.g.        "ST,GS,   12.500kg"   or "US,GS,    0.240 kg"     (ST stable / US unstable; GS gross / NT net)
//   CAS/Essae-style "weight" lines, e.g.   "  12.500 kg  S"  /  "   0.240 kg  M"            (S stable / M motion)
//   Plain number lines, e.g.               "12.500 kg"                                        (treated as UNSTABLE: nothing says it settled)
// A line this file does not understand is `null`, never a guessed weight.

const UNITS = { mg: 'mg', g: 'g', kg: 'kg', t: 't', ml: 'ml', l: 'l', lb: null };

function unitOf(u) {
  const k = String(u ?? '').toLowerCase();
  return k in UNITS ? UNITS[k] : null;
}

export function parseScaleLine(raw) {
  const line = String(raw ?? '')
    .replace(/\p{Cc}+/gu, ' ')
    .trim();
  if (!line) return null;
  let m = /^(ST|US|OL),\s*(GS|NT|TR)\s*,\s*([+-]?\s*\d+(?:\.\d+)?)\s*([A-Za-z]+)$/i.exec(line);
  if (m) {
    const unit = unitOf(m[4]);
    if (!unit || m[1].toUpperCase() === 'OL') return null; // OL = overload
    return { weight: m[3].replace(/[+\s]/g, ''), unit, stable: m[1].toUpperCase() === 'ST', kind: m[2].toUpperCase() === 'NT' ? 'NET' : 'GROSS' };
  }
  m = /^([+-]?\d+(?:\.\d+)?)\s*([A-Za-z]+)\s+([SM])$/i.exec(line);
  if (m) {
    const unit = unitOf(m[2]);
    return unit ? { weight: m[1].replace(/^\+/, ''), unit, stable: m[3].toUpperCase() === 'S', kind: 'GROSS' } : null;
  }
  m = /^([+-]?\d+(?:\.\d+)?)\s*([A-Za-z]+)$/.exec(line);
  if (m) {
    const unit = unitOf(m[2]);
    return unit ? { weight: m[1].replace(/^\+/, ''), unit, stable: false, kind: 'GROSS' } : null;
  }
  return null;
}

/**
 * Holds the last few lines and says when the reading has settled: the same weight, marked stable, in `need` consecutive lines (default 3). A scale that only ever sends one stable line is
 * accepted after it; a weight that keeps changing never is. Negative or zero weights are not a load.
 */
export function stableReading(lines, need = 3) {
  const parsed = lines.map(parseScaleLine).filter(Boolean);
  const tail = parsed.slice(-need);
  if (tail.length < need) return null;
  const first = tail[0];
  if (!tail.every((r) => r.stable && r.weight === first.weight && r.unit === first.unit && r.kind === first.kind)) return null;
  return Number(first.weight) > 0 ? first : null;
}

/** Browser side: opens the scale on a serial port the person chose (Web Serial, Chrome and Edge) and calls `onLine` for every line. Returns a function that closes the port. */
export async function openScale({ baudRate = 9600, onLine, onError }) {
  if (!('serial' in navigator)) throw new Error('this browser cannot talk to a scale (use Chrome or Edge)');
  const port = await navigator.serial.requestPort();
  await port.open({ baudRate });
  const reader = port.readable.pipeThrough(new TextDecoderStream()).getReader();
  let open = true;
  (async () => {
    let buf = '';
    try {
      while (open) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let i;
        while ((i = buf.search(/[\r\n]/)) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (line.trim()) onLine(line);
        }
        if (buf.length > 200) buf = ''; // a runaway line without an end is dropped
      }
    } catch (e) {
      if (onError) onError(e);
    }
  })();
  return async () => {
    open = false;
    try {
      await reader.cancel();
      await port.close();
    } catch {
      /* already closed */
    }
  };
}
