import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { SessionUser } from './session.js';
import { isHttpsRequest } from './session.js';

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri?: string;
}

export function resolveGoogleOAuthConfig(
  env: NodeJS.ProcessEnv = process.env,
): GoogleOAuthConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    redirectUri: env.GOOGLE_REDIRECT_URI?.trim() || undefined,
  };
}

export function resolveRedirectUri(req: IncomingMessage, config: GoogleOAuthConfig): string {
  if (config.redirectUri) return config.redirectUri;
  const proto = isHttpsRequest(req) ? 'https' : 'http';
  const host = req.headers['x-forwarded-host'] ?? req.headers.host ?? '127.0.0.1:4242';
  const cleanHost = Array.isArray(host) ? host[0] : host;
  return `${proto}://${cleanHost}/api/auth/google/callback`;
}

export function createOAuthState(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function buildGoogleAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', params.state);
  url.searchParams.set('prompt', 'select_account');
  return url.toString();
}

export async function exchangeGoogleCodeForUser(params: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<SessionUser> {
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: params.code,
      client_id: params.clientId,
      client_secret: params.clientSecret,
      redirect_uri: params.redirectUri,
      grant_type: 'authorization_code',
    }),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`Google token exchange failed [HTTP ${tokenRes.status}]: ${errText.slice(0, 240)}`);
  }

  const tokens = (await tokenRes.json()) as { id_token?: string };
  if (!tokens.id_token) {
    throw new Error('Google OAuth response did not include an id_token');
  }

  return verifyGoogleIdToken(tokens.id_token, params.clientId);
}

/**
 * Verifies a Google ID token via Google's `tokeninfo` endpoint and strictly
 * checks audience (`aud === expectedClientId`), expiration, and `email_verified`.
 */
export async function verifyGoogleIdToken(
  idToken: string,
  expectedClientId: string,
): Promise<SessionUser> {
  const verifyUrl = new URL('https://oauth2.googleapis.com/tokeninfo');
  verifyUrl.searchParams.set('id_token', idToken);
  const res = await fetch(verifyUrl.toString());
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Invalid Google ID token [HTTP ${res.status}]: ${text.slice(0, 200)}`);
  }

  const claims = (await res.json()) as {
    sub?: string;
    email?: string;
    email_verified?: string | boolean;
    name?: string;
    picture?: string;
    aud?: string;
    exp?: string | number;
    iss?: string;
  };

  if (!claims.sub || !claims.email) {
    throw new Error('Google ID token missing required sub or email claim');
  }
  if (claims.aud !== expectedClientId) {
    throw new Error('Google ID token audience mismatch');
  }
  if (claims.iss && claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') {
    throw new Error('Google ID token issuer mismatch');
  }
  const verified = claims.email_verified === true || claims.email_verified === 'true';
  if (!verified) {
    throw new Error('Google account email is not verified');
  }
  const expNum = Number(claims.exp ?? 0);
  if (!expNum || expNum < Math.floor(Date.now() / 1000)) {
    throw new Error('Google ID token has expired');
  }

  return {
    id: `google:${claims.sub}`,
    email: claims.email,
    name: claims.name || claims.email.split('@')[0] || 'User',
    picture: claims.picture,
  };
}
