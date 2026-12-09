/**
 * Odibrick Backup Cryptography & Authenticated Manifest Utilities (Phase 9D.5)
 *
 * Binary format (ODBK-AES-256-GCM-V1):
 *   [4 bytes magic: "ODBK"][1 byte version: 1][12 bytes CSPRNG IV][...ciphertext...][16 bytes GCM AuthTag]
 *
 * - Bounded-memory streaming encryption & decryption (64 KiB chunks).
 * - Authenticated manifests via HMAC-SHA256 keyed with a derived manifest subkey (HKDF-style separation).
 * - Zero plaintext secrets or backup keys persisted inside Git.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const MAGIC = Buffer.from('ODBK', 'ascii');
export const FORMAT_VERSION = 1;
export const ENCRYPTION_FORMAT = 'ODBK-AES-256-GCM-V1';
const HEADER_LEN = 4 + 1 + 12; // 17 bytes
const TAG_LEN = 16;

export function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function deriveSubkey(masterKeyBuf, purpose) {
  if (!Buffer.isBuffer(masterKeyBuf) || masterKeyBuf.length !== 32) {
    throw new Error('Master backup key must be exactly 32 bytes (256 bits).');
  }
  return crypto.createHmac('sha256', masterKeyBuf).update(`odibrick-backup-v1:${purpose}`).digest();
}

export function loadBackupMasterKey(keyFilePath) {
  if (!keyFilePath || !fs.existsSync(keyFilePath)) {
    throw new Error(`Backup master key file not found: ${keyFilePath}`);
  }
  const hex = fs.readFileSync(keyFilePath, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/i.test(hex)) {
    throw new Error('Invalid backup master key format (expected 64 hex chars / 32 bytes).');
  }
  return Buffer.from(hex, 'hex');
}

export function restrictFilePermissions(filePath) {
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {}
  if (process.platform === 'win32' && process.env.USERNAME) {
    spawnSync(
      'icacls',
      [filePath, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:(R,W)`, 'SYSTEM:(F)', 'Administrators:(F)'],
      { stdio: 'ignore' },
    );
  }
}

export function generateBackupMasterKeyFile(keyFilePath) {
  fs.mkdirSync(path.dirname(keyFilePath), { recursive: true });
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyFilePath, key.toString('hex') + '\n', { mode: 0o600 });
  restrictFilePermissions(keyFilePath);
  return key;
}

/** Streams a readable plaintext stream directly to an authenticated AES-256-GCM file. */
export function encryptStreamToFile(readable, destPath, masterKeyBuf) {
  const encKey = deriveSubkey(masterKeyBuf, 'file-aes-256-gcm');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  const plainHash = crypto.createHash('sha256');
  const encHash = crypto.createHash('sha256');
  let plainBytes = 0;
  let encBytes = 0;

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const out = fs.createWriteStream(destPath, { mode: 0o600 });
  const header = Buffer.concat([MAGIC, Buffer.from([FORMAT_VERSION]), iv]);
  out.write(header);
  encHash.update(header);
  encBytes += header.length;

  return new Promise((resolve, reject) => {
    let failed = false;
    const fail = (err) => {
      if (!failed) {
        failed = true;
        out.destroy();
        try { fs.rmSync(destPath, { force: true }); } catch {}
        reject(err);
      }
    };

    readable.on('error', fail);
    out.on('error', fail);

    readable.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      plainBytes += buf.length;
      plainHash.update(buf);
      const encChunk = cipher.update(buf);
      if (encChunk.length > 0) {
        encHash.update(encChunk);
        encBytes += encChunk.length;
        if (!out.write(encChunk)) {
          readable.pause();
          out.once('drain', () => readable.resume());
        }
      }
    });

    readable.on('end', () => {
      try {
        const finalBuf = cipher.final();
        if (finalBuf.length > 0) {
          encHash.update(finalBuf);
          encBytes += finalBuf.length;
          out.write(finalBuf);
        }
        const tag = cipher.getAuthTag();
        encHash.update(tag);
        encBytes += tag.length;
        out.end(tag);
      } catch (err) {
        fail(err);
      }
    });

    out.on('finish', () => {
      if (!failed) {
        resolve({
          plainSha256: plainHash.digest('hex'),
          encSha256: encHash.digest('hex'),
          plainBytes,
          encBytes,
        });
      }
    });
  });
}

/**
 * Streams an authenticated AES-256-GCM file from an already-open file descriptor (prevents TOCTOU swaps).
 * Computes both encSha256 and plainSha256 and verifies GCM AuthTag before returning.
 */
export async function decryptFdToStream(fd, fileSize, writable, masterKeyBuf) {
  if (fileSize < HEADER_LEN + TAG_LEN) {
    throw new Error('Encrypted backup file is truncated or corrupted.');
  }

  const header = Buffer.alloc(HEADER_LEN);
  fs.readSync(fd, header, 0, HEADER_LEN, 0);
  if (!header.subarray(0, 4).equals(MAGIC) || header[4] !== FORMAT_VERSION) {
    throw new Error('Unrecognized encrypted backup header or unsupported format version.');
  }
  const iv = header.subarray(5, 17);
  const tag = Buffer.alloc(TAG_LEN);
  fs.readSync(fd, tag, 0, TAG_LEN, fileSize - TAG_LEN);

  const encKey = deriveSubkey(masterKeyBuf, 'file-aes-256-gcm');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encKey, iv);
  decipher.setAuthTag(tag);

  const encHash = crypto.createHash('sha256');
  encHash.update(header);
  const plainHash = crypto.createHash('sha256');
  let plainBytes = 0;
  const cipherEnd = fileSize - TAG_LEN;
  const chunkBuf = Buffer.alloc(64 * 1024);
  let pos = HEADER_LEN;

  while (pos < cipherEnd) {
    const toRead = Math.min(chunkBuf.length, cipherEnd - pos);
    const read = fs.readSync(fd, chunkBuf, 0, toRead, pos);
    if (read <= 0) break;
    pos += read;
    const slice = chunkBuf.subarray(0, read);
    encHash.update(slice);
    const dec = decipher.update(slice);
    if (dec.length > 0) {
      plainHash.update(dec);
      plainBytes += dec.length;
      if (writable && !writable.write(dec)) {
        await new Promise((r) => writable.once('drain', r));
      }
    }
  }
  encHash.update(tag);

  const finalDec = decipher.final(); // Throws on wrong key or tampered ciphertext/tag!
  if (finalDec.length > 0) {
    plainHash.update(finalDec);
    plainBytes += finalDec.length;
    if (writable) writable.write(finalDec);
  }

  return {
    plainSha256: plainHash.digest('hex'),
    encSha256: encHash.digest('hex'),
    plainBytes,
  };
}

/** Streams an authenticated AES-256-GCM file into a writable stream (verifying GCM AuthTag). */
export async function decryptFileToStream(srcPath, writable, masterKeyBuf) {
  const stat = fs.statSync(srcPath);
  const fd = fs.openSync(srcPath, 'r');
  try {
    return await decryptFdToStream(fd, stat.size, writable, masterKeyBuf);
  } finally {
    fs.closeSync(fd);
  }
}

function canonicalManifestPayload(manifestWithoutHmac) {
  const { manifestHmac: _ignored, ...rest } = manifestWithoutHmac;
  return JSON.stringify(rest);
}

export function signManifest(manifestObj, masterKeyBuf) {
  const macKey = deriveSubkey(masterKeyBuf, 'manifest-hmac-sha256');
  const hmac = crypto.createHmac('sha256', macKey).update(canonicalManifestPayload(manifestObj)).digest('hex');
  return { ...manifestObj, manifestHmac: hmac };
}

export function verifyManifest(manifestObj, masterKeyBuf) {
  if (!manifestObj || typeof manifestObj.manifestHmac !== 'string') return false;
  const macKey = deriveSubkey(masterKeyBuf, 'manifest-hmac-sha256');
  const expected = crypto.createHmac('sha256', macKey).update(canonicalManifestPayload(manifestObj)).digest('hex');
  const a = Buffer.from(manifestObj.manifestHmac, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
