/**
 * A very small TOML reader, sized for `~/.codex/config.toml`.
 *
 * The doctor has to read the operator's config without a network call, a key read or
 * a new dependency, so this covers exactly what a Codex config contains: comments,
 * `[table]` headings, `key = value` with basic/literal strings, booleans, numbers and
 * arrays. Anything outside that set is reported as a problem with its line number
 * instead of being guessed at — a config the doctor half-understands would give
 * advice about a file the CLI is not going to read.
 */
export interface TomlProblem {
  line: number;
  message: string;
}

export interface TomlValue {
  /** Dotted path, e.g. `model_providers.acme.base_url`. */
  key: string;
  /** The raw text after `=`, trimmed, with quotes still on. */
  raw: string;
  /** Unquoted string / lowercase boolean / number text, or null for arrays. */
  text: string | null;
  line: number;
}

export interface TomlDocument {
  values: Map<string, TomlValue>;
  problems: TomlProblem[];
}

const BARE_KEY = /^[A-Za-z0-9_-]+$/;

function stripComment(line: string): string {
  let inBasic = false;
  let inLiteral = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '\\' && inBasic) {
      i += 1;
      continue;
    }
    if (char === '"') inBasic = !inBasic;
    else if (char === "'" && !inBasic) inLiteral = !inLiteral;
    else if (char === '#' && !inBasic && !inLiteral) return line.slice(0, i);
  }
  return line;
}

function unquote(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) return null; // array: kept raw
  return trimmed;
}

function unterminatedString(raw: string): boolean {
  const trimmed = raw.trim();
  for (const quote of ['"', "'"]) {
    if (trimmed.startsWith(quote) && !(trimmed.length > 1 && trimmed.endsWith(quote))) return true;
  }
  return false;
}

/** Parse the subset. Duplicate keys are reported but keep their first value. */
export function parseToml(source: string): TomlDocument {
  const values = new Map<string, TomlValue>();
  const problems: TomlProblem[] = [];
  const tables = new Set<string>();
  let table = '';
  const lines = source.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const line = stripComment(lines[index] ?? '').trim();
    if (line === '') continue;

    if (line.startsWith('[')) {
      if (!line.endsWith(']') || line.length < 3) {
        problems.push({ line: lineNumber, message: `unterminated table heading: ${line}` });
        continue;
      }
      const name = line.slice(1, -1).trim();
      if (name === '') {
        problems.push({ line: lineNumber, message: 'empty table heading' });
        continue;
      }
      if (tables.has(name)) {
        problems.push({ line: lineNumber, message: `table [${name}] declared twice` });
      }
      tables.add(name);
      table = name;
      continue;
    }

    const equals = line.indexOf('=');
    if (equals === -1) {
      problems.push({ line: lineNumber, message: `not a key = value line: ${line}` });
      continue;
    }
    const name = line.slice(0, equals).trim();
    const raw = line.slice(equals + 1).trim();
    if (name === '' || !BARE_KEY.test(name)) {
      problems.push({ line: lineNumber, message: `unusable key name: "${name}"` });
      continue;
    }
    if (raw === '') {
      problems.push({ line: lineNumber, message: `no value after ${name} =` });
      continue;
    }
    if (unterminatedString(raw)) {
      problems.push({ line: lineNumber, message: `unterminated string for ${name} (line ends inside quotes)` });
      continue;
    }
    const key = table === '' ? name : `${table}.${name}`;
    if (values.has(key)) {
      problems.push({ line: lineNumber, message: `${key} assigned twice; the first value is used` });
      continue;
    }
    values.set(key, { key, raw, text: unquote(raw), line: lineNumber });
  }

  return { values, problems };
}

/** The string value at a dotted path, or null when it is absent or not a string. */
export function tomlString(document: TomlDocument, key: string): { value: string | null; line: number | null } {
  const entry = document.values.get(key);
  if (!entry) return { value: null, line: null };
  const text = unquote(entry.raw);
  const isQuoted = entry.raw.startsWith('"') || entry.raw.startsWith("'");
  return { value: isQuoted ? text : null, line: entry.line };
}
