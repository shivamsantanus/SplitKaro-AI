// Dependency-free so a Node script can exercise it (node --experimental-strip-types).

export type SseEvent = { event: string; data: string };

type SseHandlers = {
  onEvent: (event: SseEvent) => void;
  onRetry: (ms: number) => void;
};

// The server's frames are under 1 KB; a frame this big means the stream is not ours or is broken.
const MAX_BUFFERED_CHARS = 256 * 1024;

export class SseParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SseParseError';
  }
}

// The WHATWG event-stream rules, minus `id:` (the server sends none): lines end in \r\n, \n or \r,
// a blank line dispatches, `:` lines are comments, `retry:` applies even without a dispatch.
export function createSseParser({ onEvent, onRetry }: SseHandlers) {
  // Streaming mode keeps a multi-byte character split across chunks until its last byte arrives.
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let eventName = '';
  let dataLines: string[] = [];
  let bufferedChars = 0;

  function processLine(line: string) {
    if (line === '') {
      if (dataLines.length > 0) onEvent({ event: eventName || 'message', data: dataLines.join('\n') });
      eventName = '';
      dataLines = [];
      bufferedChars = 0;
      return;
    }
    if (line.startsWith(':')) return;

    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'event') eventName = value;
    else if (field === 'data') {
      dataLines.push(value);
      bufferedChars += value.length;
    } else if (field === 'retry' && /^\d+$/.test(value)) onRetry(Number(value));
  }

  function drain() {
    let start = 0;
    for (let i = 0; i < buffer.length; i++) {
      const char = buffer[i];
      if (char !== '\n' && char !== '\r') continue;
      // A trailing \r may be the first half of a \r\n split across chunks: wait for the next one.
      if (char === '\r' && i === buffer.length - 1) break;
      processLine(buffer.slice(start, i));
      if (char === '\r' && buffer[i + 1] === '\n') i++;
      start = i + 1;
    }
    buffer = buffer.slice(start);
    if (buffer.length + bufferedChars > MAX_BUFFERED_CHARS) throw new SseParseError('Event frame too large');
  }

  return {
    push(chunk: Uint8Array) {
      buffer += decoder.decode(chunk, { stream: true });
      drain();
    },
  };
}
