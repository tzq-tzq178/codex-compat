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

function bareHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, '');
}

/** `127.0.0.0/8`, in any of the spellings the URL parser hands us afterwards. */
function isLoopbackV4(host: string): boolean {
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * The IPv4 address inside an IPv4-mapped IPv6 address.
 *
 * Both spellings have to be understood, because they arrive by different routes:
 * an operator types `http://[::ffff:10.0.0.1]/`, while the WHATWG URL parser
 * serialises that same address as `http://[::ffff:a00:1]/`. Reading only the
 * dotted form would classify the parser's spelling as "some IPv6 address" —
 * which is what a private endpoint looks like when nobody checks.
 */
function mappedIpv4(host: string): string | null {
  const dotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(host);
  if (dotted) return dotted[1] ?? null;
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (!hex) return null;
  const high = parseInt(hex[1] ?? '0', 16);
  const low = parseInt(hex[2] ?? '0', 16);
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

function isLoopback(hostname: string): boolean {
  const host = bareHost(hostname);
  if (LOOPBACK_HOSTS.has(hostname.toLowerCase()) || LOOPBACK_HOSTS.has(host)) return true;
  if (host === '::1') return true;
  if (host.endsWith('.localhost')) return true;
  if (isLoopbackV4(host)) return true;
  const mapped = mappedIpv4(host);
  return mapped !== null && isLoopbackV4(mapped);
}

/** Is this an RFC1918 / link-local / CGNAT style address? */
export function isPrivateNetworkAddress(hostname: string): boolean {
  const host = bareHost(hostname);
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
  const mapped = mappedIpv4(host);
  if (mapped !== null) return isPrivateNetworkAddress(mapped);
  // IPv6. The effective destination of a tunnelled v4 address cannot be read off
  // the literal, so 6to4 and Teredo count as private: the operator has to opt in
  // with --allow-private instead of the guard waving them through.
  if (host === '::') return true;
  if (/^f[cd]/.test(host)) return true; // fc00::/7 unique local
  if (/^fe[89ab]/.test(host)) return true; // fe80::/10 link local
  if (host.startsWith('ff')) return true; // ff00::/8 multicast
  if (host.startsWith('2002:')) return true; // 6to4
  if (host.startsWith('2001:0:')) return true; // Teredo
  return false;
}

/**
 * Normalize a base URL into the final `/responses` URL.
 *
 * - ends with `/responses`            -> used as-is
 * - ends with `/v1` (or `/v1/`)       -> `<that>/responses`
 * - anything else                     -> `<that>/v1/responses`
 *
 * Query strings, fragments and embedded credentials are refused, not silently
 * stripped: a Responses endpoint takes no query parameters, and dropping a
 * `?key=...` would leave the operator believing the address was accepted as
 * written. The failure message never repeats the raw input, which may itself
 * carry a credential.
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
    throw new UrlPolicyError('cannot parse base URL — check the scheme and host');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UrlPolicyError(`unsupported protocol "${parsed.protocol}" — use http or https`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new UrlPolicyError(
      'base URL contains embedded credentials — remove them and pass the key through an environment variable instead',
    );
  }
  if (parsed.search !== '' || parsed.hash !== '' || /[?#]/.test(trimmed)) {
    throw new UrlPolicyError(
      'base URL must not carry a query string or fragment — point at the API base path (for example https://gateway.example.com/v1) and pass the key through an environment variable',
    );
  }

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
  // WKBD P3: a bare host used to be silently promoted to https:// and then
  // refused as a public endpoint, which reads like a missing --allow-remote
  // rather than a typo in --base-url. Say what was assumed. Only the normalized
  // host goes into the note: a `?key=...` in the raw input must not be echoed.
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl.trim())) {
    notes.push(`no scheme in --base-url; assumed https://${parsed.host} — write http:// or https:// explicitly`);
  }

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

/**
 * The guard a redirect chain is re-checked with, hop by hop.
 *
 * The base URL is classified once, before the first request. A `Location` header
 * is not the operator's choice, though: "I allowed my gateway" is not consent to
 * POST the operator's key to whatever that gateway names next — the cloud
 * metadata address being the example every SSRF write-up starts with. So every
 * hop goes through the same classifier with the same flags, and a hop that needs
 * a flag nobody passed ends the exchange instead of being followed.
 *
 * Returns the hop's class, so the capture can record what was followed.
 */
export function makeRedirectGuard(options: UrlPolicyOptions = {}): (url: string, hop: number) => string {
  return (url, hop) => {
    const decision = evaluateUrlPolicy(url, options);
    if (decision.requiresConfirmation) {
      throw new UrlPolicyError(
        `it is a ${decision.class.replace(/-/g, ' ')} host (${decision.normalizedUrl}) and the operator allowed only the endpoint they named; this is hop ${hop} of the chain. ${decision.notes.join(' ')}`,
      );
    }
    return decision.class;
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
