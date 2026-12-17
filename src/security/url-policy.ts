import type { UrlClass, UrlPolicyDecision } from '../types.js';

/**
 * URL policy.
 *
 * The tool is a diagnostic that an operator points at *their own* endpoint. The
 * policy here exists to prevent two mistakes: (1) accidentally sending an API
 * key to a host the operator did not mean to talk to, and (2) turning a
 * diagnostic into a scanner. To do that we classify, we never discover.
 */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export class UrlPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UrlPolicyError';
  }
}

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (LOOPBACK_HOSTS.has(hostname.toLowerCase()) || LOOPBACK_HOSTS.has(host)) return true;
  if (host === '::1') return true;
  if (host.endsWith('.localhost')) return true;
  const v4 = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  return Boolean(v4);
}

/** Is this an RFC1918 / link-local / CGNAT style address? */
export function isPrivateNetworkAddress(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan')) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 0) return true;
    return false;
  }
  if (host.startsWith('fc') || host.startsWith('fd')) return true; // unique local
  if (host.startsWith('fe80')) return true; // link local
  return false;
}

/**
 * Normalize a base URL into the final `/responses` URL.
 *
 * - ends with `/responses`            -> used as-is
 * - ends with `/v1` (or `/v1/`)       -> `<that>/responses`
 * - anything else                     -> `<that>/v1/responses`
 *
 * Query strings and fragments are dropped: a Responses endpoint has no query
 * parameters, and silently forwarding a `?key=...` would be a leak vector.
 */
export function normalizeBaseUrl(
  input: string,
): { url: string; normalization: UrlPolicyDecision['normalization'] } {
  const trimmed = input.trim();
  if (!trimmed) throw new UrlPolicyError('base URL is empty');
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new UrlPolicyError(`cannot parse base URL: ${trimmed}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UrlPolicyError(`unsupported protocol "${parsed.protocol}" — use http or https`);
  }
  parsed.search = '';
  parsed.hash = '';

  const path = parsed.pathname.replace(/\/+$/, '');
  let finalPath: string;
  let normalization: UrlPolicyDecision['normalization'];
  if (/\/responses$/.test(path)) {
    finalPath = path;
    normalization = 'as-is';
  } else if (/\/v1$/.test(path)) {
    finalPath = `${path}/responses`;
    normalization = 'appended-responses';
  } else {
    finalPath = `${path}/v1/responses`;
    normalization = 'appended-v1-responses';
  }
  parsed.pathname = finalPath.replace(/\/{2,}/g, '/');
  return { url: parsed.toString(), normalization };
}

export interface UrlPolicyOptions {
  /** Operator explicitly confirmed a non-local, non-private target. */
  allowRemote?: boolean;
  /** Operator explicitly confirmed a private-network target. */
  allowPrivate?: boolean;
  /** Show the plan and stop, without sending anything. */
  dryRun?: boolean;
}

/**
 * Classify + validate. Throws `UrlPolicyError` when the run must not proceed
 * without explicit operator confirmation.
 */
export function evaluateUrlPolicy(rawUrl: string, options: UrlPolicyOptions = {}): UrlPolicyDecision {
  const { url, normalization } = normalizeBaseUrl(rawUrl);
  const parsed = new URL(url);
  const notes: string[] = [];

  if (parsed.username || parsed.password) {
    throw new UrlPolicyError(
      'base URL contains embedded credentials — remove them and pass the key through an environment variable instead',
    );
  }

  const host = parsed.hostname;
  let klass: UrlClass;
  if (isLoopback(host)) {
    klass = parsed.protocol === 'http:' ? 'localhost-http' : 'localhost-https';
  } else if (isPrivateNetworkAddress(host)) {
    klass = 'private-network';
  } else {
    klass = 'public';
  }

  let requiresConfirmation = false;

  if (klass === 'localhost-http') {
    notes.push('plain HTTP on loopback: traffic is unencrypted but never leaves the machine');
  }
  if (klass === 'private-network') {
    notes.push('private-network target: make sure you own or are authorised to test this host');
    if (!options.allowPrivate) {
      requiresConfirmation = true;
      notes.push('pass --allow-private to confirm you are authorised to probe this host');
    }
  }
  if (klass === 'public') {
    notes.push('public target: this run sends real requests carrying your API key to a third-party host');
    if (!options.allowRemote) {
      requiresConfirmation = true;
      notes.push('pass --allow-remote to confirm you are pointing the tool at your own endpoint');
    }
  }
  if (normalization === 'appended-v1-responses') {
    notes.push(`path normalized to ${new URL(url).pathname} (no /v1 or /responses suffix was given)`);
  }

  return {
    class: klass,
    normalizedUrl: url,
    notes,
    requiresConfirmation,
    normalization,
  };
}

/** A non-identifying label for reports: scheme + class, never the hostname. */
export function endpointTypeLabel(klass: UrlClass): string {
  switch (klass) {
    case 'localhost-http':
      return 'local mock/loopback endpoint over plain HTTP';
    case 'localhost-https':
      return 'loopback endpoint over HTTPS';
    case 'private-network':
      return 'self-hosted endpoint on a private network (host redacted)';
    case 'public':
      return 'remote HTTPS endpoint (host redacted)';
  }
}
