import { Buffer } from 'node:buffer';

/**
 * Credentials shorter than this are handled by refusal rather than by string
 * replacement. Replacing a one- or two-character value everywhere it appears in
 * a protocol body would destroy ordinary JSON/SSE content (and leak nothing
 * reliable anyway), so the gateway treats such a credential as "cannot be
 * scrubbed safely": the upstream text is withheld, or the stream is stopped.
 * `Redactor` keeps its own (long-standing) 6-character floor for literals so
 * diagnostics never become a blind find-and-replace over short strings.
 */
export const MIN_SCRUBBABLE_SECRET = 6;

/**
 * Standard base64, without padding, and URL-safe base64.
 */
function base64Forms(secret: string): string[] {
  const b64 = Buffer.from(secret, 'utf8').toString('base64');
  return [b64, b64.replace(/=+$/, ''), b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')];
}

function unicodeEscaped(secret: string, upper: boolean): string {
  let out = '';
  for (let i = 0; i < secret.length; i += 1) {
    const hex = secret.charCodeAt(i).toString(16).padStart(4, '0');
    out += `\\u${upper ? hex.toUpperCase() : hex}`;
  }
  return out;
}

function percentEncoded(secret: string): string[] {
  const forms = new Set<string>();
  try {
    forms.add(encodeURIComponent(secret));
  } catch {
    // lone surrogates: only the literal is usable
  }
  let strict = '';
  try {
    for (const ch of secret) {
      strict += /^[A-Za-z0-9\-_.~]$/.test(ch) ? ch : encodeURIComponent(ch);
    }
  } catch {
    strict = '';
  }
  if (strict.length > 0) forms.add(strict);
  for (const value of [...forms]) {
    forms.add(value.replace(/%[0-9a-fA-F]{2}/g, (m) => m.toLowerCase()));
    forms.add(value.replace(/%[0-9a-fA-F]{2}/g, (m) => m.toUpperCase()));
  }
  return [...forms];
}

/**
 * Every common shape a credential takes when an upstream, a log or an exported
 * diagnostic quotes it back: literal, JSON-escaped, `\uXXXX`-escaped, URL
 * percent-encoded (both hex cases), and base64. This is a finite list, not a
 * claim to recognise arbitrary encodings, encryption or obfuscation.
 *
 * Returned longest-first so callers replacing in sequence never leave a decoded
 * or re-encoded remainder behind.
 */
export function secretForms(secret: string): string[] {
  const trimmed = secret.trim();
  if (trimmed.length === 0) return [];
  const forms = new Set<string>([trimmed]);

  let jsonInner: string | null = null;
  try {
    jsonInner = JSON.stringify(trimmed).slice(1, -1);
    forms.add(jsonInner);
  } catch {
    jsonInner = null;
  }

  forms.add(unicodeEscaped(trimmed, false));
  forms.add(unicodeEscaped(trimmed, true));
  // JSON unicode escape: only non-ASCII characters become \uXXXX.
  forms.add(
    [...trimmed]
      .map((ch) => {
        const code = ch.charCodeAt(0);
        return code > 0x7e || code < 0x20 ? `\\u${code.toString(16).padStart(4, '0')}` : ch;
      })
      .join(''),
  );

  for (const value of percentEncoded(trimmed)) forms.add(value);

  if (jsonInner !== null) {
    try {
      const encoded = encodeURIComponent(jsonInner);
      forms.add(encoded);
      forms.add(encoded.replace(/%[0-9a-fA-F]{2}/g, (m) => m.toLowerCase()));
    } catch {
      // lone surrogates
    }
  }

  for (const value of base64Forms(trimmed)) forms.add(value);

  return [...forms].filter((value) => value.length > 0).sort((a, b) => b.length - a.length);
}

/** True when any known form of the credential occurs in `text`. */
export function containsSecretForm(text: string, secret: string): boolean {
  if (text.length === 0 || secret.trim().length === 0) return false;
  return secretForms(secret).some((form) => text.includes(form));
}

/** True when any known form of any of `secrets` occurs in `text`. */
export function containsAnySecretForm(text: string, secrets: readonly string[]): boolean {
  return secrets.some((secret) => containsSecretForm(text, secret));
}
