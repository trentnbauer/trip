import { createHash, randomUUID } from 'node:crypto';

export type PhotoMimeType = 'image/jpeg' | 'image/png' | 'image/webp';
export interface ValidatedPhotoUpload {
  mimeType: PhotoMimeType;
  extension: 'jpg' | 'png' | 'webp';
  byteLength: number;
  sha256: string;
  storageName: string;
}
const MAX_PHOTO_BYTES = 20 * 1024 * 1024;
const matches = (data: Uint8Array, signature: readonly number[], offset = 0) =>
  data.length >= offset + signature.length && signature.every((byte, index) => data[offset + index] === byte);

/** Validates actual file signatures; caller-supplied names are never used for storage paths. */
export function validatePhotoUpload(data: Uint8Array, declaredMimeType?: string, maxBytes = MAX_PHOTO_BYTES): ValidatedPhotoUpload {
  if (!(data instanceof Uint8Array) || data.byteLength === 0) throw new RangeError('Photo file is empty.');
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || data.byteLength > maxBytes) throw new RangeError('Photo file exceeds the upload size limit.');
  let mimeType: PhotoMimeType, extension: ValidatedPhotoUpload['extension'];
  if (matches(data, [0xff, 0xd8, 0xff])) { mimeType = 'image/jpeg'; extension = 'jpg'; }
  else if (matches(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) { mimeType = 'image/png'; extension = 'png'; }
  else if (matches(data, [0x52, 0x49, 0x46, 0x46]) && matches(data, [0x57, 0x45, 0x42, 0x50], 8)) { mimeType = 'image/webp'; extension = 'webp'; }
  else throw new TypeError('Photo file must be a JPEG, PNG or WebP image.');
  if (declaredMimeType && declaredMimeType.toLowerCase().split(';', 1)[0].trim() !== mimeType) {
    throw new TypeError('Photo content type does not match the file signature.');
  }
  return {
    mimeType, extension, byteLength: data.byteLength,
    sha256: createHash('sha256').update(data).digest('hex'),
    storageName: `${randomUUID()}.${extension}`,
  };
}
