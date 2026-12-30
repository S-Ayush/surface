/**
 * The little of tar that backup files use (SPEC-072 §4.3): regular files in ustar format, with a
 * pax `size` record for a file over 8 GB. The reader accepts nothing else, so links, directories
 * and the other ways a tar can reach outside its folder are refused before any of it is used.
 */
import type { FileHandle } from 'node:fs/promises';

const BLOCK = 512;
/** The largest size the 11 octal digits of a ustar header hold. */
export const USTAR_MAX_SIZE = 8 ** 11 - 1;
const PAX_MAX_BYTES = 1024;

export class TarError extends Error {
  override name = 'TarError';
}

export interface TarEntry {
  readonly name: string;
  readonly size: number;
  /** Where the content starts in the archive. */
  readonly offset: number;
}

const padding = (size: number) => (BLOCK - (size % BLOCK)) % BLOCK;

function octal(value: number, width: number): string {
  return `${value.toString(8).padStart(width - 1, '0')}\0`;
}

function header(name: string, size: number, type: '0' | 'x'): Buffer {
  if (Buffer.byteLength(name) > 100) throw new TarError('An entry name is too long.');
  const block = Buffer.alloc(BLOCK);
  block.write(name, 0, 'utf8');
  block.write(octal(0o600, 8), 100);
  block.write(octal(0, 8), 108);
  block.write(octal(0, 8), 116);
  block.write(octal(size, 12), 124);
  block.write(octal(0, 12), 136);
  block.write(' '.repeat(8), 148);
  block.write(type, 156);
  block.write('ustar\0', 257);
  block.write('00', 263);
  block.write(`${checksum(block).toString(8).padStart(6, '0')}\0 `, 148);
  return block;
}

/** The sum of the header's bytes, its own checksum field counted as spaces. */
function checksum(block: Buffer): number {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : (block[i] ?? 0);
  return sum;
}

/** The headers of one file: a pax `size` record first when ustar can't hold the size. */
export function entryHeaders(name: string, size: number): Buffer[] {
  if (size <= USTAR_MAX_SIZE) return [header(name, size, '0')];
  const body = ` size=${size}\n`;
  // The record's length counts its own digits.
  let length = body.length;
  while (`${length}`.length + body.length !== length) length = `${length}`.length + body.length;
  const record = Buffer.alloc(length + padding(length));
  record.write(`${length}${body}`);
  return [header('PaxHeader', length, 'x'), record, header(name, 0, '0')];
}

export async function writeAll(handle: FileHandle, bytes: Uint8Array): Promise<void> {
  let done = 0;
  while (done < bytes.length) {
    const { bytesWritten } = await handle.write(bytes, done, bytes.length - done, null);
    done += bytesWritten;
  }
}

export interface TarWriter {
  /** Adds one file. `source` must yield exactly `size` bytes. */
  add(name: string, size: number, source: AsyncIterable<Uint8Array>): Promise<void>;
  /** Writes the end of the archive. Without it the reader refuses the file as incomplete. */
  finish(): Promise<void>;
}

export function tarWriter(handle: FileHandle): TarWriter {
  return {
    async add(name, size, source) {
      for (const block of entryHeaders(name, size)) await writeAll(handle, block);
      let written = 0;
      for await (const chunk of source) {
        written += chunk.length;
        if (written > size) break;
        await writeAll(handle, chunk);
      }
      if (written !== size) throw new TarError(`${name} changed while it was being copied.`);
      await writeAll(handle, Buffer.alloc(padding(size)));
    },
    async finish() {
      await writeAll(handle, Buffer.alloc(BLOCK * 2));
    },
  };
}

const INCOMPLETE = 'The backup file is incomplete: it ends too early.';
const DAMAGED = 'The backup file is damaged: an entry header is not valid.';

async function readAt(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await handle.read(buffer, done, length - done, offset + done);
    if (bytesRead === 0) throw new TarError(INCOMPLETE);
    done += bytesRead;
  }
  return buffer;
}

const isZero = (block: Buffer) => block.every((byte) => byte === 0);

/** A NUL-terminated field. */
function field(block: Buffer, start: number, length: number): string {
  const slice = block.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? length : end).toString('utf8');
}

function number(block: Buffer, start: number, length: number): number {
  const text = field(block, start, length).trim();
  if (!/^[0-7]+$/.test(text)) throw new TarError(DAMAGED);
  return Number.parseInt(text, 8);
}

function paxSize(record: string): number {
  const match = /^(\d+) size=(\d+)\n$/.exec(record);
  const size = Number(match?.[2]);
  if (match?.[1] !== `${record.length}` || !Number.isSafeInteger(size)) throw new TarError(DAMAGED);
  return size;
}

/**
 * Every entry of the archive, from its headers alone. Throws `TarError` unless the whole file is
 * regular files followed by the end-of-archive blocks and nothing else.
 */
export async function readTarIndex(
  handle: FileHandle,
  { maxEntries = 2_000_000 }: { maxEntries?: number } = {},
): Promise<TarEntry[]> {
  const { size: total } = await handle.stat();
  const entries: TarEntry[] = [];
  let at = 0;
  let pax: number | undefined;
  for (;;) {
    if (at + BLOCK > total) throw new TarError(INCOMPLETE);
    const block = await readAt(handle, at, BLOCK);
    if (isZero(block)) break;
    if (number(block, 148, 8) !== checksum(block)) throw new TarError(DAMAGED);
    if (field(block, 257, 6) !== 'ustar' || field(block, 345, 155) !== '') {
      throw new TarError(DAMAGED);
    }
    const type = String.fromCharCode(block[156] ?? 0);
    const name = field(block, 0, 100);
    const size = pax ?? number(block, 124, 12);
    at += BLOCK;
    if (type === 'x') {
      if (pax !== undefined || size > PAX_MAX_BYTES) throw new TarError(DAMAGED);
      pax = paxSize((await readAt(handle, at, size)).toString('utf8'));
    } else if (type === '0' || type === '\0') {
      if (entries.length >= maxEntries) throw new TarError('The backup file has too many entries.');
      if (size > total - at) throw new TarError(INCOMPLETE);
      entries.push({ name, size, offset: at });
      pax = undefined;
    } else {
      throw new TarError(
        `The backup file holds ${JSON.stringify(name)}, which is a link or another special entry.`,
      );
    }
    at += size + padding(size);
  }
  if (pax !== undefined || at + BLOCK * 2 > total) throw new TarError(INCOMPLETE);
  // Only zeros may follow (other tar programs pad to their record size).
  for (let rest = at; rest < total; rest += 64 * 1024) {
    if (!isZero(await readAt(handle, rest, Math.min(64 * 1024, total - rest)))) {
      throw new TarError('The backup file has data after its end.');
    }
  }
  return entries;
}
