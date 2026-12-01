import { ImportError, MAX_FILE_BYTES } from './types.ts';

/**
 * Minimal zip reader: finds one entry by name via the central directory and inflates it with the
 * platform's DecompressionStream (browser and Node 18+). Only "stored" and "deflate" are supported;
 * ZIP64 and encrypted entries are refused. Enough for 1PUX and browser-history
 * archives, no dependency (ADR 0012, ADR 0029). `name` may be a predicate: the first match wins.
 */
export const isZip = (b: Uint8Array) =>
  b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;

export async function readZipEntry(
  bytes: Uint8Array,
  name: string | ((entryName: string) => boolean),
  maxBytes = MAX_FILE_BYTES,
): Promise<Uint8Array> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bad = () => new ImportError('invalid_file');
  // End of central directory: last 22..(22+65535) bytes.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw bad();
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || dv.getUint32(p, true) !== 0x02014b50) throw bad();
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const entryName = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (typeof name === 'string' ? entryName !== name : !name(entryName)) continue;
    if (flags & 1) throw new ImportError('encrypted_export');
    if (compSize === 0xffffffff || size === 0xffffffff || size > maxBytes) throw new ImportError('too_large');
    if (localOff + 30 > bytes.length || dv.getUint32(localOff, true) !== 0x04034b50) throw bad();
    const start = localOff + 30 + dv.getUint16(localOff + 26, true) + dv.getUint16(localOff + 28, true);
    const data = bytes.subarray(start, start + compSize);
    if (data.length !== compSize) throw bad();
    if (method === 0) return data;
    if (method !== 8) throw bad();
    return inflateRaw(data, maxBytes);
  }
  throw new ImportError('unknown_format');
}

async function inflateRaw(data: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const stream = new Blob([data.slice().buffer as ArrayBuffer])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ImportError('too_large');
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof ImportError) throw e;
    throw new ImportError('invalid_file');
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}
