// Reading a server-sent-events answer in the browser (UC-249). Pure apart from `readSse`, which only reads the body it is given.

/**
 * An incremental SSE reader. A network chunk can end anywhere (inside a line, or between the CR and the LF of a line break), so unfinished text waits for the next `feed`.
 * Comment lines (starting with ':') are ignored and an event without data is dropped.
 */
export class SseParser {
  constructor() {
    this.buf = '';
    this.event = '';
    this.data = [];
  }
  /** @param {string} chunk @returns {{ event: string, data: string }[]} */
  feed(chunk) {
    this.buf += chunk;
    const out = [];
    const keep = this.buf.endsWith('\r') ? 1 : 0; // a CR at the very end may be the first half of a CRLF
    const text = keep ? this.buf.slice(0, -1) : this.buf;
    const lines = text.split(/\r\n|\n|\r/);
    this.buf = (lines.pop() ?? '') + (keep ? '\r' : '');
    for (const line of lines) {
      if (line === '') {
        if (this.data.length) out.push({ event: this.event || 'message', data: this.data.join('\n') });
        this.event = '';
        this.data = [];
      } else if (line.startsWith(':')) {
        continue;
      } else {
        const i = line.indexOf(':');
        const field = i === -1 ? line : line.slice(0, i);
        const value = i === -1 ? '' : line.slice(i + 1).replace(/^ /, '');
        if (field === 'event') this.event = value;
        else if (field === 'data') this.data.push(value);
      }
    }
    return out;
  }
  /** The stream has ended: a CR held back in case an LF followed is now a line break, so the last event is not lost. */
  flush() {
    return this.buf.endsWith('\r') ? this.feed('\n') : [];
  }
}

/**
 * Reads a fetch Response whose body is an event stream and calls `onEvent(name, data)` for each event, with the data parsed from JSON. Resolves when the stream ends.
 * An event whose data is not JSON is skipped (a broken event must not stop the words that follow it).
 */
export async function readSse(response, onEvent) {
  if (!response.body) throw new Error('the browser cannot read a streamed answer');
  const reader = response.body.getReader();
  const dec = new TextDecoder();
  const parser = new SseParser();
  const emit = (events) => {
    for (const e of events) {
      let data;
      try {
        data = JSON.parse(e.data);
      } catch {
        continue;
      }
      onEvent(e.event, data);
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    emit(parser.feed(dec.decode(value, { stream: true })));
  }
  emit(parser.feed(dec.decode()));
  emit(parser.flush());
}
