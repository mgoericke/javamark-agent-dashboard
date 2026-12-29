/**
 * Streams a JSONL file line by line without ever holding the whole file, and
 * without building strings for lines above `maxLineBytes` (a single line can be
 * longer than V8's maximum string length). For such lines only a head and a tail
 * are kept, so the caller can still tell what the line was.
 */
import { createReadStream, promises as fs } from "node:fs";

export async function byteAt(file: string, pos: number): Promise<number | undefined> {
  const fh = await fs.open(/*turbopackIgnore: true*/ file, "r");
  try {
    const buf = Buffer.alloc(1);
    const { bytesRead } = await fh.read(buf, 0, 1, pos);
    return bytesRead ? buf[0] : undefined;
  } finally {
    await fh.close();
  }
}

/**
 * `offset` is the byte position of the line in the file, `end` the position after
 * its newline; `terminated` is false for a last line without newline (maybe still
 * being written).
 */
export type Line =
  | { text: string; offset: number; end: number; terminated: boolean; oversized?: undefined }
  | { oversized: true; head: string; tail: string; bytes: number; offset: number; end: number; terminated: boolean };

const HEAD = 64 * 1024;
const TAIL = 8 * 1024;
const NL = 0x0a;

export async function* readLines(file: string, maxLineBytes: number, start = 0, highWaterMark = 1 << 20): AsyncGenerator<Line> {
  let parts: Buffer[] = [];
  let size = 0;
  // Oversized line state
  let over = false;
  let head: Buffer | undefined;
  let tail = Buffer.alloc(0);
  let pos = start; // file position of the current chunk
  let lineStart = start;

  const finishLine = (end: number, terminated: boolean): Line | undefined => {
    if (over) {
      const line: Line = { oversized: true, head: head!.toString("utf8"), tail: tail.toString("utf8"), bytes: size, offset: lineStart, end, terminated };
      over = false;
      head = undefined;
      tail = Buffer.alloc(0);
      parts = [];
      size = 0;
      return line;
    }
    if (!size) return undefined;
    const text = (parts.length === 1 ? parts[0] : Buffer.concat(parts)).toString("utf8");
    parts = [];
    size = 0;
    return { text, offset: lineStart, end, terminated };
  };

  const append = (chunk: Buffer) => {
    if (!chunk.length) return;
    size += chunk.length;
    if (over) {
      tail = chunk.length >= TAIL ? Buffer.from(chunk.subarray(chunk.length - TAIL)) : Buffer.concat([tail, chunk]).subarray(-TAIL);
      return;
    }
    parts.push(chunk);
    if (size > maxLineBytes) {
      const all = Buffer.concat(parts);
      head = Buffer.from(all.subarray(0, HEAD));
      tail = Buffer.from(all.subarray(Math.max(HEAD, all.length - TAIL)));
      parts = [];
      over = true;
    }
  };

  for await (const chunk of createReadStream(/*turbopackIgnore: true*/ file, { highWaterMark, start }) as AsyncIterable<Buffer>) {
    let from = 0;
    let nl: number;
    while ((nl = chunk.indexOf(NL, from)) !== -1) {
      append(chunk.subarray(from, nl));
      const line = finishLine(pos + nl + 1, true);
      if (line) yield line;
      from = nl + 1;
      lineStart = pos + from;
    }
    // Copy: the stream may reuse its buffer.
    if (from < chunk.length) append(Buffer.from(chunk.subarray(from)));
    pos += chunk.length;
  }
  const last = finishLine(pos, false);
  if (last) yield last;
}
