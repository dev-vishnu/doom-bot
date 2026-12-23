import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  picture?: string;
}

interface SessionPayload extends SessionUser {
  exp: number;
}

export const SESSION_COOKIE_NAME = 'doom_session';
const SESSION_TTL_SEC = 60 * 60 * 24 * 30; // 30 days

function signData(data: string, secret: Buffer): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`doom-bot:session:v1:${data}`)
    .digest('base64url');
}

export function createSessionToken(user: SessionUser, secret: Buffer, ttlSec = SESSION_TTL_SEC): string {
  const payload: SessionPayload = {
    id: user.id,
    email: user.email,
    name: user.name,
    picture: user.picture,
    exp: Math.floor(Date.now() / 1000) + ttlSec,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signData(encoded, secret);
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string | undefined, secret: Buffer): SessionUser | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expected = signData(encoded, secret);
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.id || !parsed.email || typeof parsed.exp !== 'number') return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    const user: SessionUser = {
      id: parsed.id,
      email: parsed.email,
      name: parsed.name || parsed.email,
    };
    if (parsed.picture) user.picture = parsed.picture;
    return user;
  } catch {
    return null;
  }
}

export function parseCookies(req: IncomingMessage): Record<string, string> {
  const raw = req.headers.cookie;
  if (!raw) return {};
  const cookies: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export function isHttpsRequest(req: IncomingMessage): boolean {
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0]?.trim() === 'https') return true;
  return Boolean(process.env.VERCEL);
}

export function buildCookie(
  name: string,
  value: string,
  options: { maxAge?: number; secure?: boolean; httpOnly?: boolean } = {},
): string {
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'SameSite=Lax',
  ];
  if (options.httpOnly !== false) attrs.push('HttpOnly');
  if (options.secure) attrs.push('Secure');
  if (typeof options.maxAge === 'number') attrs.push(`Max-Age=${options.maxAge}`);
  return attrs.join('; ');
}

export function getSessionFromRequest(req: IncomingMessage, secret: Buffer): SessionUser | null {
  const cookies = parseCookies(req);
  return verifySessionToken(cookies[SESSION_COOKIE_NAME], secret);
}
