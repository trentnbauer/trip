import type { Buffer } from 'node:buffer';

export interface JpegExifMetadata {
  /** EXIF wall-clock time in ISO-like form, with the camera's UTC offset when it wrote one. */
  takenAt?: string;
  latitude?: number;
  longitude?: number;
  orientation?: number;
}

type Entry = { type: number; count: number; valueOffset: number };
const TYPE_BYTES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4, 129: 1 }; // 13: a pointer to another list; 129: UTF-8 text (EXIF 3.0)

function tiffMetadata(data: Buffer): JpegExifMetadata {
  if (data.length < 8) return {};
  const order = data.toString('ascii', 0, 2);
  if (order !== 'II' && order !== 'MM') return {};
  const little = order === 'II';
  const u16 = (at: number) => {
    if (!Number.isInteger(at) || at < 0 || at + 2 > data.length) throw new RangeError();
    return little ? data.readUInt16LE(at) : data.readUInt16BE(at);
  };
  const u32 = (at: number) => {
    if (!Number.isInteger(at) || at < 0 || at + 4 > data.length) throw new RangeError();
    return little ? data.readUInt32LE(at) : data.readUInt32BE(at);
  };
  if (u16(2) !== 42) return {};
  const readIfd = (offset: number): Map<number, Entry> => {
    const count = u16(offset);
    if (count > 1024 || offset + 2 + count * 12 > data.length) throw new RangeError();
    const entries = new Map<number, Entry>();
    for (let i = 0; i < count; i++) {
      const at = offset + 2 + i * 12;
      const tag = u16(at), type = u16(at + 2), values = u32(at + 4);
      const bytes = TYPE_BYTES[type];
      if (!bytes || values > 65536 || values * bytes > data.length) continue;
      const valueOffset = values * bytes <= 4 ? at + 8 : u32(at + 8);
      if (valueOffset < 0 || valueOffset + values * bytes > data.length) continue;
      entries.set(tag, { type, count: values, valueOffset });
    }
    return entries;
  };
  const ascii = (entry?: Entry): string | undefined => {
    if (!entry || (entry.type !== 2 && entry.type !== 129) || entry.count < 1) return undefined;
    return data.toString('ascii', entry.valueOffset, entry.valueOffset + entry.count).replace(/\0+$/, '').trim() || undefined;
  };
  const number = (entry?: Entry): number | undefined => {
    if (!entry || entry.count < 1) return undefined;
    if (entry.type === 3) return u16(entry.valueOffset);
    if (entry.type === 4 || entry.type === 13) return u32(entry.valueOffset);
    return undefined;
  };
  const rationals = (entry?: Entry): number[] | undefined => {
    if (!entry || entry.type !== 5 || entry.count < 3) return undefined;
    const values: number[] = [];
    for (let i = 0; i < 3; i++) {
      const numerator = u32(entry.valueOffset + i * 8), denominator = u32(entry.valueOffset + i * 8 + 4);
      if (!denominator) return undefined;
      values.push(numerator / denominator);
    }
    return values;
  };
  // One list that can't be read, such as a location that was wiped, doesn't take the others with it.
  const part = (offset?: number) => { try { return offset ? readIfd(offset) : new Map<number, Entry>(); } catch { return new Map<number, Entry>(); } };
  try {
    const root = readIfd(u32(4));
    const exifOffset = number(root.get(0x8769));
    const gpsOffset = number(root.get(0x8825));
    const exif = part(exifOffset);
    const gps = part(gpsOffset);
    // When it was taken, digitised, or else last written, each with the tag that has its UTC offset.
    const [date, offsetTag] = ([[exif, 0x9003, 0x9011], [exif, 0x9004, 0x9012], [root, 0x0132, 0x9010]] as const)
      .map(([list, tag, zone]) => [ascii(list.get(tag)), zone] as const).find(([text]) => text) ?? [];
    let takenAt: string | undefined;
    const match = date?.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/);
    if (match) {
      const [, y, mo, d, h, mi, s] = match;
      const parts = [Number(y), Number(mo), Number(d), Number(h), Number(mi), Number(s)];
      const check = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], parts[3], parts[4], parts[5]));
      if (check.getUTCFullYear() === parts[0] && check.getUTCMonth() === parts[1] - 1
        && check.getUTCDate() === parts[2] && check.getUTCHours() === parts[3]
        && check.getUTCMinutes() === parts[4] && check.getUTCSeconds() === parts[5]) {
        const offset = ascii(exif.get(offsetTag!));
        takenAt = `${y}-${mo}-${d}T${h}:${mi}:${s}${offset && /^[+-](?:0\d|1[0-4]):[0-5]\d$/.test(offset) ? offset : ''}`;
      }
    }
    const coordinate = (values: number[] | undefined, ref: string | undefined, limit: number): number | undefined => {
      if (!values || !ref || values[1] > 60 || values[2] > 60) return undefined;
      let result = values[0] + values[1] / 60 + values[2] / 3600;
      if (result > limit) return undefined;
      if (ref === 'S' || ref === 'W') result = -result;
      else if (ref !== 'N' && ref !== 'E') return undefined;
      return result;
    };
    const latitude = coordinate(rationals(gps.get(0x0002)), ascii(gps.get(0x0001)), 90);
    const longitude = coordinate(rationals(gps.get(0x0004)), ascii(gps.get(0x0003)), 180);
    const orientation = number(root.get(0x0112));
    return {
      ...(takenAt ? { takenAt } : {}),
      ...(latitude !== undefined ? { latitude } : {}),
      ...(longitude !== undefined ? { longitude } : {}),
      ...(orientation && orientation >= 1 && orientation <= 8 ? { orientation } : {}),
    };
  } catch {
    return {};
  }
}

/** Reads the first EXIF APP1 segment in a JPEG. Non-JPEG input returns null; absent or malformed EXIF returns an empty object. */
export function readJpegExif(buffer: Buffer): JpegExifMetadata | null {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) break;
    while (buffer[offset] === 0xff) offset++;
    const marker = buffer[offset++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > buffer.length) break;
    const length = buffer.readUInt16BE(offset);
    if (length < 2 || offset + length > buffer.length) break;
    const start = offset + 2, end = offset + length;
    if (marker === 0xe1 && end - start >= 6 && buffer.toString('ascii', start, start + 6) === 'Exif\0\0') {
      return tiffMetadata(buffer.subarray(start + 6, end));
    }
    offset = end;
  }
  return {};
}

const tiffOf = (chunk: Buffer) => tiffMetadata(chunk.toString('ascii', 0, 6) === 'Exif\0\0' ? chunk.subarray(6) : chunk);

/** Reads EXIF from a JPEG APP1 segment, a PNG `eXIf` chunk or a WebP `EXIF` chunk. Absent or malformed EXIF returns an empty object. */
export function readImageExif(buffer: Buffer): JpegExifMetadata {
  const jpeg = readJpegExif(buffer);
  if (jpeg) return jpeg;
  try {
    if (buffer.length > 8 && buffer.readUInt32BE(0) === 0x89504e47) {
      for (let at = 8; at + 12 <= buffer.length;) {
        const length = buffer.readUInt32BE(at), type = buffer.toString('ascii', at + 4, at + 8);
        if (at + 12 + length > buffer.length || type === 'IDAT' || type === 'IEND') break;
        if (type === 'eXIf') return tiffOf(buffer.subarray(at + 8, at + 8 + length));
        at += 12 + length;
      }
    } else if (buffer.length > 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
      for (let at = 12; at + 8 <= buffer.length;) {
        const type = buffer.toString('ascii', at, at + 4), length = buffer.readUInt32LE(at + 4);
        if (at + 8 + length > buffer.length) break;
        if (type === 'EXIF') return tiffOf(buffer.subarray(at + 8, at + 8 + length));
        at += 8 + length + (length & 1);
      }
    }
  } catch { /* malformed container: no metadata */ }
  return {};
}
