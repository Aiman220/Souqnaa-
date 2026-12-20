import net from 'net';
import crypto from 'crypto';
import { Request } from 'express';

/**
 * Strips IPv4-mapped IPv6 prefix (e.g. `::ffff:192.0.2.1` -> `192.0.2.1`)
 * and trims whitespace/brackets so dual-stack requests share consistent IP keys.
 */
export function normalizeIp(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  let ip = raw.trim();
  if (!ip) return '';

  // Remove IPv6 zone ID if present (e.g. fe80::1%eth0)
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx > 0) ip = ip.slice(0, zoneIdx);

  // Unwrap bracketed IPv6 if present (e.g. [::1])
  if (ip.startsWith('[') && ip.endsWith(']')) {
    ip = ip.slice(1, -1);
  }

  // Strip IPv4-mapped IPv6 prefix
  if (ip.toLowerCase().startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (net.isIP(mapped) === 4) {
      return mapped;
    }
  }

  return ip;
}

export function isValidIp(ip?: string | null): boolean {
  const normalized = normalizeIp(ip);
  return normalized.length > 0 && net.isIP(normalized) !== 0;
}

export function isLoopbackIp(ip?: string | null): boolean {
  const normalized = normalizeIp(ip);
  return normalized === '127.0.0.1' || normalized === '::1';
}

/**
 * Resolves whether Express should trust Cloudflare's `CF-Connecting-IP` header.
 * Security rule: NEVER trust `CF-Connecting-IP` unconditionally when origin
 * might be accessed directly without Cloudflare in front.
 */
export function shouldTrustCloudflareIp(): boolean {
  return (
    process.env.TRUST_CF_CONNECTING_IP === 'true' ||
    process.env.CLOUDFLARE_PROTECTION_ENABLED === 'true'
  );
}

/**
 * Resolves the Express `trust proxy` setting for Render (1 hop) or
 * Cloudflare -> Render (2 hops). Configurable via TRUST_PROXY_HOPS.
 */
export function resolveTrustProxySetting(): number | boolean {
  const raw = process.env.TRUST_PROXY_HOPS?.trim();
  if (raw) {
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    const parsed = parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 10) {
      return parsed;
    }
  }
  return shouldTrustCloudflareIp() ? 2 : 1;
}

/**
 * Safely extracts the client IP behind Render and (when explicitly enabled) Cloudflare.
 * - Uses `CF-Connecting-IP` ONLY when Cloudflare proxy trust is explicitly enabled
 *   AND the header value passes strict `net.isIP()` validation.
 * - Otherwise relies on Express `req.ip` computed via `app.set('trust proxy', hops)`
 *   (never blindly trusting the leftmost spoofable `X-Forwarded-For` entry).
 */
export function resolveClientIp(req: Request): string {
  if (shouldTrustCloudflareIp()) {
    const cfHeader = req.headers?.['cf-connecting-ip'];
    const rawCf = Array.isArray(cfHeader) ? cfHeader[0] : cfHeader;
    const normalizedCf = normalizeIp(rawCf);
    if (normalizedCf && net.isIP(normalizedCf) !== 0) {
      return normalizedCf;
    }
  }

  const expressIp = normalizeIp(req.ip);
  if (expressIp && net.isIP(expressIp) !== 0) {
    return expressIp;
  }

  const socketIp = normalizeIp(req.socket?.remoteAddress);
  if (socketIp && net.isIP(socketIp) !== 0) {
    return socketIp;
  }

  return 'unknown';
}

export function hashClientIp(ip?: string | null): string {
  const normalized = normalizeIp(ip) || 'unknown';
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 32);
}

/**
 * Resolves a normalized account identifier from request body for per-account throttling
 * (prevents targeted brute-force without locking out shared CGNAT IP neighbors).
 */
export function extractAuthAccountKey(req: Request): string | null {
  const body = (req.body || {}) as Record<string, any>;
  const raw =
    body.email ||
    body.target ||
    body.phone ||
    body.identifier ||
    body.username ||
    '';
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return null;
  return crypto.createHash('sha256').update(clean).digest('hex').slice(0, 32);
}
