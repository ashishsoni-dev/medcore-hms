import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
} from 'node:crypto';
import { lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { crc32 } from 'node:zlib';
import { AuthHttpError } from '../auth/http-policy';
import { isAuthId } from '../auth/auth-secrets';
import { validClinicalKey } from '../database/clinical-key';
import type { RecordAttachment } from '@medcore/types';
import { s3AttachmentTransport, type CloudAttachmentTransport } from './s3-attachment-transport';

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const uploadPath =
  /^\/(?:medical-records|lab-orders|insurance-claims)\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/attachments$/;
export function multipartType(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    /^multipart\/form-data;\s*boundary=(?:[A-Za-z0-9_-]{1,70}|"[A-Za-z0-9_-]{1,70}")$/i.test(
      value,
    )
  );
}
export function attachmentName(name: unknown, mime: unknown): name is string {
  if (
    typeof name !== 'string' ||
    name.length > 120 ||
    !/^([A-Za-z0-9][A-Za-z0-9 _-]{0,110})\.(pdf|png|jpg|jpeg)$/i.test(name)
  )
    return false;
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return (
    mime ===
      (extension === 'pdf'
        ? 'application/pdf'
        : extension === 'png'
          ? 'image/png'
          : 'image/jpeg') &&
    !/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])\./i.test(name)
  );
}
function pngValid(bytes: Buffer): boolean {
  if (
    bytes.length < 45 ||
    !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  )
    return false;
  let cursor = 8,
    first = true,
    data = false,
    chunks = 0;
  while (cursor + 12 <= bytes.length) {
    const len = bytes.readUInt32BE(cursor),
      type = bytes.toString('ascii', cursor + 4, cursor + 8),
      end = cursor + 12 + len;
    if (
      ++chunks > 10000 ||
      end > bytes.length ||
      !/^[A-Za-z]{4}$/.test(type) ||
      crc32(bytes.subarray(cursor + 4, end - 4)) !== bytes.readUInt32BE(end - 4)
    )
      return false;
    if (first) {
      if (type !== 'IHDR' || len !== 13) return false;
      const w = bytes.readUInt32BE(cursor + 8),
        h = bytes.readUInt32BE(cursor + 12);
      const depth = bytes[cursor + 16],
        color = bytes[cursor + 17],
        allowed: Record<number, number[]> = {
          0: [1, 2, 4, 8, 16],
          2: [8, 16],
          3: [1, 2, 4, 8],
          4: [8, 16],
          6: [8, 16],
        };
      if (
        !w ||
        !h ||
        w * h > 100_000_000 ||
        !allowed[color]?.includes(depth) ||
        bytes[cursor + 18] !== 0 ||
        bytes[cursor + 19] !== 0 ||
        bytes[cursor + 20] > 1
      )
        return false;
      first = false;
    } else if (type === 'IHDR') return false;
    if (type === 'IDAT' && len > 0) data = true;
    if (type === 'IEND') return len === 0 && data && end === bytes.length;
    cursor = end;
  }
  return false;
}
function jpegValid(bytes: Buffer): boolean {
  if (bytes.length < 16 || bytes[0] !== 255 || bytes[1] !== 216) return false;
  let cursor = 2,
    frame = false,
    scan = false,
    entropy = false;
  while (cursor < bytes.length) {
    if (entropy) {
      while (cursor < bytes.length && bytes[cursor] !== 255) cursor++;
    }
    if (bytes[cursor++] !== 255) return false;
    while (bytes[cursor] === 255) cursor++;
    const marker = bytes[cursor++];
    if (entropy && (marker === 0 || (marker >= 208 && marker <= 215))) continue;
    entropy = false;
    if (marker === 217) return frame && scan && cursor === bytes.length;
    if (
      marker === undefined ||
      marker === 0 ||
      marker === 216 ||
      marker === 1 ||
      (marker >= 208 && marker <= 215) ||
      cursor + 2 > bytes.length
    )
      return false;
    const len = bytes.readUInt16BE(cursor);
    if (len < 2 || cursor + len > bytes.length) return false;
    if (
      [
        192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207,
      ].includes(marker)
    ) {
      if (len < 8) return false;
      const h = bytes.readUInt16BE(cursor + 3),
        w = bytes.readUInt16BE(cursor + 5);
      if (!h || !w || w * h > 100_000_000) return false;
      frame = true;
    }
    if (marker === 218) {
      if (!frame || len < 6) return false;
      scan = true;
      entropy = true;
    }
    cursor += len;
  }
  return false;
}
function pdfValid(bytes: Buffer): boolean {
  // Deliberately conservative: reject common active/embedded/encrypted content and compressed object dictionaries.
  // This is not a full PDF parser or malware scanner. Files are always downloaded, never rendered by the application.
  const text = bytes.toString('latin1');
  const ending = /startxref\s+(\d{1,10})\s+%%EOF[\t\r\n ]*$/.exec(text);
  if (!/^%PDF-(?:1\.[0-7]|2\.0)(?:\r\n|\r|\n)/.test(text) || !ending)
    return false;
  const xref = Number(ending[1]);
  if (
    xref < 9 ||
    xref >= text.length ||
    !/^xref\s/.test(text.slice(xref, xref + 16))
  )
    return false;
  const decoded = text
    .replace(/#([0-9a-f]{2})/gi, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .split('\0')
    .join(' ');
  return !/\/(?:JavaScript|JS|Launch|EmbeddedFile|EmbeddedFiles|OpenAction|AA|RichMedia|XFA|SubmitForm|ImportData|GoToR|GoToE|Encrypt|ObjStm|Sound|Movie|3D|AcroForm|Filespec)(?=[\s()[\]<>/%]|$)/i.test(
    decoded,
  );
}
export interface UploadedAttachment {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}
export function validatedAttachment(value: unknown): UploadedAttachment | null {
  if (!value || typeof value !== 'object') return null;
  const file = value as Partial<UploadedAttachment>;
  if (
    !attachmentName(file.originalname, file.mimetype) ||
    typeof file.mimetype !== 'string' ||
    !Buffer.isBuffer(file.buffer) ||
    !Number.isSafeInteger(file.size) ||
    typeof file.size !== 'number' ||
    file.size !== file.buffer.length ||
    !file.size ||
    file.size > MAX_ATTACHMENT_BYTES
  )
    return null;
  const valid =
    file.mimetype === 'image/png'
      ? pngValid(file.buffer)
      : file.mimetype === 'image/jpeg'
        ? jpegValid(file.buffer)
        : pdfValid(file.buffer);
  return valid
    ? {
        originalname: file.originalname,
        mimetype: file.mimetype,
        size: file.size,
        buffer: file.buffer,
      }
    : null;
}
export function attachmentHash(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}
export function storageKey(hospitalId: string, id: string) {
  if (!isAuthId(hospitalId) || !isAuthId(id))
    throw new Error('Invalid storage identity');
  return `local-v1/${hospitalId}/${id}`;
}
function unavailable(): never {
  throw new AuthHttpError(
    503,
    'SERVICE_UNAVAILABLE',
    'Attachment storage unavailable.',
  );
}
function encryptionKey(key: unknown) {
  if (!validClinicalKey(key)) unavailable();
  return createHmac('sha256', Buffer.from(key, 'hex'))
    .update('medcore-private-attachment-v1')
    .digest();
}
async function directory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) unavailable();
  const resolved = await realpath(path);
  const normalize = (value: string) =>
    process.platform === 'win32'
      ? resolve(value).toLowerCase()
      : resolve(value);
  if (normalize(resolved) !== normalize(path)) unavailable();
  return resolved;
}
type AttachmentMetadata = Pick<RecordAttachment, 'id' | 'hospitalId' | 'fileName' | 'mimeType' | 'sizeBytes'>;
export interface AttachmentStorage {
  write(hospitalId: string, id: string, bytes: Buffer, key: unknown): Promise<void>;
  read(attachment: AttachmentMetadata, key: unknown, sha256: string): Promise<Buffer>;
}
function envelopeSize(attachment: AttachmentMetadata): number {
  if (!Number.isSafeInteger(attachment.sizeBytes) || attachment.sizeBytes < 1 || attachment.sizeBytes > MAX_ATTACHMENT_BYTES) unavailable();
  return attachment.sizeBytes + 29;
}
function seal(hospitalId: string, id: string, bytes: Buffer, key: unknown): Buffer {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_ATTACHMENT_BYTES) unavailable();
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', encryptionKey(key), iv);
  cipher.setAAD(Buffer.from(storageKey(hospitalId, id)));
  const data = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), data]);
}
function unseal(attachment: AttachmentMetadata, envelope: Buffer, key: unknown, sha256: string): Buffer {
  if (envelope.length !== envelopeSize(attachment) || envelope[0] !== 1) unavailable();
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(key), envelope.subarray(1, 13));
  decipher.setAAD(Buffer.from(storageKey(attachment.hospitalId, attachment.id)));
  decipher.setAuthTag(envelope.subarray(13, 29));
  const bytes = Buffer.concat([decipher.update(envelope.subarray(29)), decipher.final()]);
  if (attachmentHash(bytes) !== sha256 || !validatedAttachment({
    originalname: attachment.fileName, mimetype: attachment.mimeType,
    size: attachment.sizeBytes, buffer: bytes,
  })) unavailable();
  return bytes;
}

/** Logical storage identity stays stable for database metadata and GCM AAD across providers. */
export function cloudObjectKey(hospitalId: string, id: string): string {
  return `${storageKey(hospitalId, id)}.bin`;
}

export class S3AttachmentStorage implements AttachmentStorage {
  constructor(private readonly transport: CloudAttachmentTransport) {}
  async write(hospitalId: string, id: string, bytes: Buffer, key: unknown) {
    try {
      await this.transport.put(cloudObjectKey(hospitalId, id), seal(hospitalId, id, bytes, key));
    } catch { unavailable(); }
  }
  async read(attachment: AttachmentMetadata, key: unknown, sha256: string) {
    try {
      const envelope = await this.transport.get(cloudObjectKey(attachment.hospitalId, attachment.id), envelopeSize(attachment));
      return unseal(attachment, envelope, key, sha256);
    } catch { unavailable(); }
  }
}

/** No remote access unless explicitly configured; no fallback from failed cloud storage. */
export function createAttachmentStorage(env: Readonly<Record<string, string | undefined>> = process.env): AttachmentStorage {
  const provider = env.MEDCORE_ATTACHMENT_PROVIDER ?? 'local';
  if (provider === 'local') return new LocalAttachmentStorage(env.MEDCORE_ATTACHMENT_DIR);
  if (provider !== 's3') unavailable();
  try { return new S3AttachmentStorage(s3AttachmentTransport(env)); } catch { unavailable(); }
}

/** Private persistent files; only UUIDs form the path, never names or storage keys from a client. */
export class LocalAttachmentStorage implements AttachmentStorage {
  constructor(
    private readonly root = process.env.MEDCORE_ATTACHMENT_DIR ??
      (process.env.NODE_ENV === 'production'
        ? ''
        : process.platform === 'win32'
          ? resolve(
              process.env.LOCALAPPDATA ?? homedir(),
              'MedCoreHMS',
              'attachments',
            )
          : resolve(homedir(), '.local/share/medcore-hms/attachments')),
  ) {}
  private async path(hospitalId: string, id: string) {
    storageKey(hospitalId, id);
    if (!isAbsolute(this.root)) unavailable();
    const root = await directory(this.root);
    return join(await directory(join(root, hospitalId)), `${id}.bin`);
  }
  async write(hospitalId: string, id: string, bytes: Buffer, key: unknown) {
    const name = await this.path(hospitalId, id),
      envelope = seal(hospitalId, id, bytes, key);
    const file = await open(name, 'wx', 0o600);
    let saved = false;
    try {
      await file.writeFile(envelope);
      await file.sync();
      saved = true;
    } finally {
      try {
        await file.close();
      } finally {
        if (!saved) await unlink(name).catch(() => undefined);
      }
    }
  }
  async read(
    attachment: AttachmentMetadata,
    key: unknown,
    sha256: string,
  ) {
    try {
      const name = await this.path(attachment.hospitalId, attachment.id),
        info = await lstat(name);
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.size !== envelopeSize(attachment)
      )
        unavailable();
      const file = await open(name, 'r');
      let envelope: Buffer;
      try {
        const current = await file.stat();
        if (!current.isFile() || current.size !== info.size) unavailable();
        envelope = Buffer.alloc(info.size);
        let offset = 0;
        while (offset < envelope.length) {
          const { bytesRead } = await file.read(
            envelope,
            offset,
            envelope.length - offset,
            offset,
          );
          if (!bytesRead) unavailable();
          offset += bytesRead;
        }
      } finally {
        await file.close();
      }
      return unseal(attachment, envelope, key, sha256);
    } catch {
      unavailable();
    }
  }
}
