import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface EncryptedPayload {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyHint: string;
}

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

/**
 * Resolves a 32-byte AES-256 encryption key.
 * Priority:
 *   1. `DOOM_ENCRYPTION_KEY` environment variable (recommended for Vercel/prod)
 *   2. Auto-generated persistent local key at `<workspaceDir>/.vault.key` (chmod 0600)
 */
export function resolveVaultKey(workspaceDir: string, env: NodeJS.ProcessEnv = process.env): Buffer {
  const fromEnv = env.DOOM_ENCRYPTION_KEY?.trim();
  if (fromEnv) {
    return crypto.createHash('sha256').update(fromEnv).digest();
  }

  const keyFile = path.join(path.resolve(workspaceDir), '.vault.key');
  if (fs.existsSync(keyFile)) {
    const hex = fs.readFileSync(keyFile, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) {
      return Buffer.from(hex, 'hex');
    }
  }

  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, generated.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  return generated;
}

/**
 * Derives an isolated 32-byte AES-256-GCM key bound to a specific user ID.
 * Ciphertext saved under User A can never be decrypted using User B's key.
 */
export function deriveUserVaultKey(masterKey: Buffer, userId: string): Buffer {
  return crypto
    .createHmac('sha256', masterKey)
    .update(`doom-bot:user-vault:v1:${userId}`)
    .digest();
}

/**
 * Creates a safe display hint (e.g. `sk-a...9x4z`) without leaking the key.
 */
export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

/**
 * Encrypts a secret using authenticated AES-256-GCM with a random 96-bit IV.
 */
export function encryptSecret(plaintext: string, key: Buffer): EncryptedPayload {
  if (key.length !== 32) {
    throw new Error('AES-256-GCM key must be exactly 32 bytes.');
  }
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    keyHint: maskSecret(plaintext),
  };
}

/**
 * Decrypts and authenticates an AES-256-GCM payload. Throws if tampered or wrong key.
 */
export function decryptSecret(payload: Pick<EncryptedPayload, 'ciphertext' | 'iv' | 'authTag'>, key: Buffer): string {
  if (key.length !== 32) {
    throw new Error('AES-256-GCM key must be exactly 32 bytes.');
  }
  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    key,
    Buffer.from(payload.iv, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(payload.authTag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}
