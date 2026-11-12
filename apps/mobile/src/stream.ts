export interface StreamFrame { event: string; data: unknown }

/** Incremental SSE decoding: preserves UTF-8 and frames split across arbitrary network chunks. */
export function createEventDecoder() {
  const decoder = new TextDecoder();
  let buffer = '', event = 'message', data: string[] = [];
  const emit = (frames: StreamFrame[]) => {
    if (data.length) frames.push({ event, data: JSON.parse(data.join('\n')) });
    event = 'message'; data = [];
  };
  return (chunk?: Uint8Array, final = false): StreamFrame[] => {
    buffer += decoder.decode(chunk, { stream: !final });
    const frames: StreamFrame[] = [];
    let end: number;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).replace(/\r$/, ''); buffer = buffer.slice(end + 1);
      if (!line) emit(frames);
      else if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      // Comments, retry, and id fields are transport metadata, not assistant text.
    }
    if (final && (buffer.trim() || data.length)) throw new Error('The response ended before its last event was complete.');
    return frames;
  };
}

export async function consumeEvents(body: ReadableStream<Uint8Array>, onFrame: (frame: StreamFrame) => void) {
  const reader = body.getReader(), decode = createEventDecoder();
  try {
    while (true) {
      const { value, done } = await reader.read();
      for (const frame of decode(value, done)) onFrame(frame);
      if (done) break;
    }
  } finally { reader.releaseLock(); }
}
