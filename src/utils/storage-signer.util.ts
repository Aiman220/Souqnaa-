import crypto from 'crypto';
import { config } from '../config';

const DEFAULT_SIGNED_ACCESS_TTL_SECONDS = 300; // 5 minutes
const MAX_KYC_SIGNED_ACCESS_TTL_SECONDS = 900; // 15 minutes

function getSigningSecret(): string {
  try {
    return config.jwt.secret;
  } catch {
    return process.env.JWT_SECRET || 'souqnaa-dev-ephemeral-signing-fallback';
  }
}

export function computeStorageAccessSignature(params: {
  key: string;
  uid: string;
  exp: number;
}): string {
  const cleanKey = params.key.replace(/^\/+/, '');
  const payload = `storage-access:${cleanKey}:${params.uid}:${params.exp}`;
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('hex');
}

export function buildShortLivedBackendStorageUrl(params: {
  key: string;
  uid: string;
  expiresInSeconds?: number;
  baseUrl?: string;
}): {
  signedUrl: string;
  expiresIn: number;
  expiresAt: string;
} {
  const cleanKey = params.key.replace(/^\/+/, '');
  const boundedTtl = Math.min(
    MAX_KYC_SIGNED_ACCESS_TTL_SECONDS,
    Math.max(30, Math.floor(params.expiresInSeconds || DEFAULT_SIGNED_ACCESS_TTL_SECONDS))
  );
  const exp = Math.floor(Date.now() / 1000) + boundedTtl;
  const sig = computeStorageAccessSignature({ key: cleanKey, uid: params.uid, exp });

  const serverBase = (
    params.baseUrl ||
    process.env.RENDER_EXTERNAL_URL ||
    process.env.BACKEND_PUBLIC_URL ||
    process.env.API_BASE_URL ||
    config.domains?.backendPublicUrl ||
    `http://localhost:${config.port || 4000}`
  ).replace(/\/+$/, '');

  const apiBase = serverBase.endsWith(config.apiPrefix)
    ? serverBase
    : `${serverBase}${config.apiPrefix}`;

  const query = new URLSearchParams({
    uid: params.uid,
    exp: String(exp),
    sig,
  });

  return {
    signedUrl: `${apiBase}/storage/file/${cleanKey}?${query.toString()}`,
    expiresIn: boundedTtl,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export function verifyPrivateStorageAccessSignature(params: {
  key: string;
  uid: unknown;
  exp: unknown;
  sig: unknown;
}): { valid: boolean; uid?: string; reason?: string } {
  const uid = typeof params.uid === 'string' ? params.uid.trim() : '';
  const sig = typeof params.sig === 'string' ? params.sig.trim() : '';
  const expNum = Number(params.exp);

  if (!uid || !sig || !Number.isFinite(expNum) || expNum <= 0) {
    return { valid: false, reason: 'MISSING_SIGNATURE_PARAMS' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (expNum < nowSec) {
    return { valid: false, reason: 'SIGNATURE_EXPIRED' };
  }

  const expectedSig = computeStorageAccessSignature({
    key: params.key,
    uid,
    exp: Math.floor(expNum),
  });

  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false, reason: 'INVALID_SIGNATURE' };
  }

  return { valid: true, uid };
}
