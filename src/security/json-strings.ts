/**
 * Every string literal in raw JSON-like text, decoded when it is a valid JSON
 * string. Keys and values are included, duplicates included, and a malformed
 * or unterminated literal yields its raw inner text so a truncated escaped
 * secret is still inspected.
 *
 * CC-081 F-081-08: a stream frame can echo a credential in a metadata field or
 * in a property name while also carrying legitimate delta content. Scanning
 * only the extracted delta fields (or only decoded property values) misses it,
 * so the stream guard scans the decoded literals of the whole frame data with
 * the same ordinary JSON string rules the non-stream path uses.
 */
export function decodedJsonStrings(raw: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < raw.length) {
    const open = raw.indexOf('"', i);
    if (open === -1) break;
    let j = open + 1;
    let escaped = false;
    let close = -1;
    while (j < raw.length) {
      const ch = raw[j];
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') {
        close = j;
        break;
      }
      j += 1;
    }
    if (close === -1) {
      out.push(raw.slice(open + 1));
      break;
    }
    const inner = raw.slice(open + 1, close);
    try {
      const value: unknown = JSON.parse(raw.slice(open, close + 1));
      out.push(typeof value === 'string' ? value : inner);
    } catch {
      out.push(inner);
    }
    i = close + 1;
  }
  return out;
}
