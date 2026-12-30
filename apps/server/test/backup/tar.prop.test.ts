// SPEC-072 §4.3: the tar writer and reader round trip, and nothing but whole regular files is read.
import { mkdtempSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { propertyParameters } from '@surface/config/properties';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  entryHeaders,
  readTarIndex,
  TarError,
  tarWriter,
  USTAR_MAX_SIZE,
} from '../../src/backup/tar.js';

const dir = mkdtempSync(path.join(tmpdir(), 'surface-tar-'));
let made = 0;

async function write(files: { name: string; content: Uint8Array }[]): Promise<string> {
  const file = path.join(dir, `${made++}.tar`);
  const handle = await open(file, 'wx');
  const tar = tarWriter(handle);
  for (const { name, content } of files) {
    await tar.add(name, content.length, Readable.from([Buffer.from(content)]));
  }
  await tar.finish();
  await handle.close();
  return file;
}

async function index(file: string) {
  const handle = await open(file, 'r');
  try {
    return await readTarIndex(handle);
  } finally {
    await handle.close();
  }
}

/** Rewrites a header field and its checksum, as a hostile archive would. */
function patchHeader(file: string, at: number, text: string): void {
  const bytes = readFileSync(file);
  const block = bytes.subarray(0, 512);
  block.write(text, at);
  block.write(' '.repeat(8), 148);
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  writeFileSync(file, bytes);
}

const files = fc.array(
  fc.record({
    name: fc.stringMatching(/^[a-z]{1,20}(\/[a-z0-9]{1,30}){0,2}$/),
    content: fc.uint8Array({ maxLength: 1500 }),
  }),
  { maxLength: 6 },
);

describe('the backup tar', () => {
  it('reads back every file that was written', async () => {
    await fc.assert(
      fc.asyncProperty(files, async (written) => {
        const file = await write(written);
        const bytes = readFileSync(file);
        const read = (await index(file)).map((e) => ({
          name: e.name,
          content: Buffer.from(bytes.subarray(e.offset, e.offset + e.size)),
        }));
        expect(read).toEqual(
          written.map((f) => ({ name: f.name, content: Buffer.from(f.content) })),
        );
      }),
      propertyParameters({ seed: 72, numRuns: 100 }),
    );
  });

  it('refuses an archive cut off anywhere', async () => {
    await fc.assert(
      fc.asyncProperty(
        files,
        fc.double({ min: 0, max: 1, maxExcluded: true }),
        async (written, at) => {
          const file = await write(written);
          truncateSync(file, Math.floor(readFileSync(file).length * at));
          await expect(index(file)).rejects.toThrow(TarError);
        },
      ),
      propertyParameters({ seed: 72, numRuns: 100 }),
    );
  });

  it.each([
    ['a symbolic link', 156, '2'],
    ['a hard link', 156, '1'],
    ['a directory', 156, '5'],
    ['a path prefix', 345, '../..'],
  ])('refuses %s', async (_, at, text) => {
    const file = await write([{ name: 'a', content: new Uint8Array(3) }]);
    patchHeader(file, at, text);
    await expect(index(file)).rejects.toThrow(TarError);
  });

  it('refuses a header whose checksum is wrong, and data after the end', async () => {
    const file = await write([{ name: 'a', content: new Uint8Array(3) }]);
    const bytes = readFileSync(file);
    writeFileSync(file, Buffer.concat([bytes, Buffer.from('more')]));
    await expect(index(file)).rejects.toThrow('after its end');
    bytes.write('b', 0);
    writeFileSync(file, bytes);
    await expect(index(file)).rejects.toThrow('header is not valid');
  });

  it('records a size over 8 GB in a pax header', async () => {
    const size = USTAR_MAX_SIZE + 1;
    const blocks = entryHeaders('database.dump', size);
    expect(blocks).toHaveLength(3);
    expect(String(blocks[1]).replace(/\0+$/, '')).toBe(`19 size=${size}\n`);
    const file = path.join(dir, 'pax.tar');
    writeFileSync(file, Buffer.concat([...blocks, Buffer.alloc(1024)]));
    // The reader took the size from the record: the content it promises isn't there.
    await expect(index(file)).rejects.toThrow('ends too early');
  });

  it('refuses a source that does not have the size it was given', async () => {
    const handle = await open(path.join(dir, 'short.tar'), 'wx');
    const tar = tarWriter(handle);
    await expect(tar.add('a', 5, Readable.from([Buffer.from('abc')]))).rejects.toThrow('changed');
    await handle.close();
  });
});
