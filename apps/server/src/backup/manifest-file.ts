/** Reads a backup file's manifest, for retention and doctor (SPEC-072 §4.4 step 8, §4.7). */
import { open } from 'node:fs/promises';
import { MANIFEST_NAME, manifestSchema, MAX_MANIFEST_BYTES, type Manifest } from './manifest.js';
import { readTarIndex } from './tar.js';

/** `undefined` for a file that can't be read as a backup of this format. */
export async function readManifest(file: string): Promise<Manifest | undefined> {
  try {
    const handle = await open(file, 'r');
    try {
      const [first] = await readTarIndex(handle);
      if (first?.name !== MANIFEST_NAME || first.size > MAX_MANIFEST_BYTES) return undefined;
      const buffer = Buffer.alloc(first.size);
      const { bytesRead } = await handle.read(buffer, 0, first.size, first.offset);
      if (bytesRead !== first.size) return undefined;
      return manifestSchema.safeParse(JSON.parse(buffer.toString('utf8'))).data;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}
