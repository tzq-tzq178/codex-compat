/**
 * Writing the Codex CLI configuration file: preview, merge, backup, apply.
 *
 * WHY this exists next to `index.ts` (which only *builds* a snippet): the snippet is something the
 * operator pastes by hand, while the local page may also offer to write the file. Writing a file
 * that belongs to another tool carries three duties this module owns:
 *
 *  - never clobber what it does not own: every key and table other than the managed ones
 *    (`model`, `model_provider`, `[model_providers.codex-compat]`) is carried through verbatim;
 *  - be idempotent: applying the same input twice produces the same bytes, and a preview on the
 *    already-applied file is empty;
 *  - never hold a credential: the caller passes the *name* of the environment variable, and the
 *    module refuses any address that carries a user name or password, because those would be
 *    written to disk as part of `base_url`.
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { buildCodexConfig } from './index.js';

const PROVIDER_ID = 'codex-compat';
const MANAGED_SECTION = `model_providers.${PROVIDER_ID}`;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A TOML table header: `[a.b]` or `[[a.b]]`, optionally followed by a comment. */
const TABLE_HEADER_RE = /^\[(\[?)([^[\]]*)\](\]?)\s*(?:#.*)?$/;
const TOP_MANAGED_KEY_RE = /^\s*(?:model|model_provider)\s*=/;

/** Where the Codex CLI reads its configuration for this process. */
export interface CodexConfigLocation {
  /** The real path the page reads and writes. Never shown to the reader as-is. */
  path: string;
  /** The human-readable form: `$CODEX_HOME/config.toml` or `~/.codex/config.toml`. */
  display: string;
  source: 'codex-home' | 'default';
}

/**
 * The same resolution the doctor uses for its configuration findings: an explicit `CODEX_HOME`
 * wins, otherwise `~/.codex`. The display form names the variable or the tilde, never the
 * operator's absolute home directory.
 */
export function resolveCodexConfigPath(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): CodexConfigLocation {
  const codexHome = typeof env.CODEX_HOME === 'string' ? env.CODEX_HOME.trim() : '';
  if (codexHome !== '') {
    return { path: join(codexHome, 'config.toml'), display: '$CODEX_HOME/config.toml', source: 'codex-home' };
  }
  return { path: join(home, '.codex', 'config.toml'), display: '~/.codex/config.toml', source: 'default' };
}

/** What a finished, config-allowed run knows. Mirrors the fields of `CodexConfigInput`. */
export interface CodexInitInput {
  baseUrl: string;
  model: string | null;
  keyEnv: string;
  verdictLevel: string;
}

export interface DiffLine {
  kind: 'same' | 'add' | 'del';
  text: string;
}

export interface CodexInitPlan {
  ok: true;
  targetPath: string;
  targetDisplay: string;
  /** The original bytes (or null when the file did not exist), kept for the backup and the TOCTOU check. */
  existing: string | null;
  changed: boolean;
  diff: DiffLine[];
  newContent: string;
  envKey: string;
  baseUrl: string;
  model: string;
  adds: number;
  removes: number;
  warnings: string[];
}

export interface CodexInitError {
  ok: false;
  error: string;
}

export type CodexInitPreview = CodexInitPlan | CodexInitError;

/**
 * A semantic fingerprint of a plan: everything that decides what would be written and to where.
 *
 * Display-only fields (diff, adds/removes, warnings) are derived from these inputs, and a preview
 * carries no generation timestamp or random id, so a plan rebuilt from unchanged state has the
 * same fingerprint. Two previews of the same file and input therefore compare equal even though
 * they are different objects; any change that alters the write decision compares unequal.
 */
export function fingerprintCodexInitPlan(plan: CodexInitPlan): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        targetPath: plan.targetPath,
        existing: plan.existing,
        newContent: plan.newContent,
        baseUrl: plan.baseUrl,
        model: plan.model,
        envKey: plan.envKey,
        changed: plan.changed,
      }),
    )
    .digest('hex');
}

/** Split on top-level dots and strip TOML quotes from each part, so `a."b"` equals `a.b`. */
function normalizeDotted(raw: string): string {
  const parts: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < raw.length; index += 1) {
    const ch = raw[index];
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
        parts.push(current);
        current = '';
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '.') {
      if (current.trim() !== '') parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() !== '') parts.push(current.trim());
  return parts.join('.');
}

function tableHeader(line: string): { array: boolean; name: string } | null {
  const match = TABLE_HEADER_RE.exec(line);
  if (match === null) return null;
  const open = match[1] === '[';
  const close = match[3] === ']';
  if (open !== close) return null;
  const inner = (match[2] ?? '').trim();
  if (inner === '' || inner.includes('=') || inner.includes(',')) return null;
  return { array: open, name: normalizeDotted(inner) };
}

function splitLines(text: string): string[] {
  if (text === '') return [];
  return text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
}

function isHttpUrl(raw: string): { ok: true; parsed: URL } | { ok: false } {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { ok: false };
    return { ok: true, parsed };
  } catch {
    return { ok: false };
  }
}

/**
 * Plan the write: validate the input, merge the managed lines into the existing document and
 * return the resulting content and a line diff. Nothing is written here.
 */
export function planCodexInit(
  input: CodexInitInput,
  target: CodexConfigLocation,
  existing: string | null,
): CodexInitPreview {
  const model = input.model === null ? '' : input.model.trim();
  if (model === '') {
    return { ok: false, error: '缺少模型名：没有模型名就没有可写入的配置。请在检测页填写模型并重新跑一次检测。' };
  }
  const envKey = input.keyEnv.trim() === '' ? 'CODEX_API_KEY' : input.keyEnv.trim();
  if (!ENV_NAME_RE.test(envKey)) {
    return {
      ok: false,
      error: '密钥的环境变量名不合法：只能是字母、数字、下划线，且不能以数字开头。这个位置只写变量名，不写密钥本身。',
    };
  }
  const url = isHttpUrl(input.baseUrl);
  if (!url.ok) {
    return { ok: false, error: '地址不是合法的 http(s) 地址，不能写进配置。' };
  }
  if (url.parsed.username !== '' || url.parsed.password !== '') {
    return {
      ok: false,
      error: '地址里带了用户名或密码：配置里的 base_url 会原样落盘，所以这份地址被拒绝。请把凭据从地址里去掉，改用环境变量。',
    };
  }
  if (url.parsed.search !== '' || url.parsed.hash !== '' || /[?#]/.test(input.baseUrl)) {
    return {
      ok: false,
      error: '地址里带了查询串（?…）或片段（#…）：配置里的 base_url 会原样落盘，所以这份地址被拒绝。请只写到接口的基础路径（例如 https://网关.example/v1）。',
    };
  }
  if (model.includes('\n') || model.includes('\r')) {
    return { ok: false, error: '模型名里含有换行，不能写进配置。' };
  }

  const snippet = buildCodexConfig({
    baseUrl: input.baseUrl,
    model,
    keyEnv: envKey,
    verdictLevel: input.verdictLevel,
  });
  if (snippet === null) {
    return { ok: false, error: '地址无法生成 Codex 配置片段。' };
  }

  const snippetLines = splitLines(snippet.toml);
  const topManaged = snippetLines.filter((line) => /^(?:model|model_provider)\s*=/.test(line));
  const headerIndex = snippetLines.findIndex((line) => line.trim() === `[model_providers.${PROVIDER_ID}]`);
  if (topManaged.length < 2 || headerIndex === -1) {
    return { ok: false, error: '配置片段的结构不完整，无法生成写入计划。' };
  }
  const providerBody = snippetLines.slice(headerIndex).filter((line) => line.trim() !== '');
  // The disclosure rides *inside* the managed table so a second apply removes it together with the
  // table instead of leaving a growing trail of identical comments behind.
  const providerLines = [
    providerBody[0],
    '# Written by codex-compat: env_key names the environment variable; no key is stored here.',
    ...providerBody.slice(1),
  ];

  const lines = splitLines(existing ?? '');
  const out: string[] = [];
  let pastFirstHeader = false;
  let inManaged = false;
  let managedInserted = false;
  let sawManagedSection = false;

  for (const line of lines) {
    const header = tableHeader(line);
    if (header !== null) {
      pastFirstHeader = true;
      inManaged = !header.array && header.name === MANAGED_SECTION;
    }
    if (inManaged) {
      sawManagedSection = true;
      continue;
    }
    if (!pastFirstHeader && TOP_MANAGED_KEY_RE.test(line)) {
      if (!managedInserted) {
        out.push(...topManaged);
        managedInserted = true;
      }
      continue;
    }
    out.push(line);
  }

  if (!managedInserted) {
    // Keep a leading comment block where it is: the managed keys go right after it.
    let at = 0;
    const lineAt = (index: number): string => out[index] ?? '';
    while (at < out.length && (lineAt(at).trim() === '' || lineAt(at).trimStart().startsWith('#'))) at += 1;
    const block = [...topManaged];
    if (at < out.length && lineAt(at).trim() !== '') block.push('');
    out.splice(at, 0, ...block);
  }

  while (out.length > 0 && (out[out.length - 1] ?? '').trim() === '') out.pop();
  const body = [...out, '', ...providerLines];
  const newContent = `${body.join('\n')}\n`;
  const nextExisting = existing ?? '';
  const changed = newContent !== nextExisting;
  const diff = diffLines(nextExisting, newContent);
  const adds = diff.filter((line) => line.kind === 'add').length;
  const removes = diff.filter((line) => line.kind === 'del').length;
  const warnings: string[] = [];
  if (existing === null) warnings.push('配置文件还不存在：写入时会新建它（以及它所在的目录）；没有旧文件需要备份。');
  if (!changed) warnings.push('配置文件里已经就是这份内容：不需要写入，也不会改动文件。');
  if (sawManagedSection && changed) {
    warnings.push(
      `原来的 [model_providers.${PROVIDER_ID}] 段会被整段替换；该段之外的其它配置保持原样。`,
    );
  }

  return {
    ok: true,
    targetPath: target.path,
    targetDisplay: target.display,
    existing,
    changed,
    diff,
    newContent,
    envKey,
    baseUrl: url.parsed.toString(),
    model,
    adds,
    removes,
    warnings,
  };
}

/** A line diff (LCS). Small files only — a config file is small; a huge one is shown as a replacement. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);
  const n = a.length;
  const m = b.length;
  if (n * m > 4_000_000) {
    return [
      ...a.map((text): DiffLine => ({ kind: 'del', text })),
      ...b.map((text): DiffLine => ({ kind: 'add', text })),
    ];
  }
  const dp: Int32Array[] = [];
  for (let i = 0; i <= n; i += 1) dp.push(new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    const row = dp[i] as Int32Array;
    const nextRow = dp[i + 1] as Int32Array;
    const left = a[i] ?? '';
    for (let j = m - 1; j >= 0; j -= 1) {
      const below = nextRow[j] ?? 0;
      const right = row[j + 1] ?? 0;
      row[j] = left === (b[j] ?? '') ? (nextRow[j + 1] ?? 0) + 1 : Math.max(below, right);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const row = dp[i] as Int32Array;
    const nextRow = dp[i + 1] as Int32Array;
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] ?? '' });
      i += 1;
      j += 1;
    } else if ((nextRow[j] ?? 0) >= (row[j + 1] ?? 0)) {
      out.push({ kind: 'del', text: a[i] ?? '' });
      i += 1;
    } else {
      out.push({ kind: 'add', text: b[j] ?? '' });
      j += 1;
    }
  }
  while (i < n) {
    out.push({ kind: 'del', text: a[i] ?? '' });
    i += 1;
  }
  while (j < m) {
    out.push({ kind: 'add', text: b[j] ?? '' });
    j += 1;
  }
  return out;
}

export interface AppliedCodexInit {
  ok: true;
  targetPath: string;
  targetDisplay: string;
  changed: boolean;
  wrote: boolean;
  backupPath: string | null;
  backupName: string | null;
  adds: number;
  removes: number;
}

export interface FailedCodexInit {
  ok: false;
  error: string;
  /** True when the file changed under the preview: the page should ask for a fresh preview. */
  stale?: boolean;
}

function stampOf(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function uniqueBackupPath(targetPath: string, stamp: string): string {
  const base = `${targetPath}.bak-${stamp}`;
  if (!existsSync(base)) return base;
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${base}-${n}`;
    if (!existsSync(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

/**
 * Apply a plan. Re-reads the target first and refuses when the file no longer matches what the
 * preview was computed from, so a concurrent edit is never silently overwritten. The file is read
 * again after the temporary copy is written, right before the atomic rename: the backup and the
 * replacement only happen once that second check passes, so a stale refusal leaves no backup, no
 * temp file and no modified target behind.
 */
export function applyCodexInit(plan: CodexInitPlan, now: Date = new Date()): AppliedCodexInit | FailedCodexInit {
  const staleError = '配置文件在预览之后被别的程序修改了：为免覆盖别人的改动，这次没有写入。请重新生成预览再确认。';
  let current: string | null;
  try {
    current = existsSync(plan.targetPath) ? readFileSync(plan.targetPath, 'utf8') : null;
  } catch (error) {
    return { ok: false, error: `读不了配置文件：${error instanceof Error ? error.message : String(error)}` };
  }
  if (current !== plan.existing) {
    return { ok: false, stale: true, error: staleError };
  }
  if (!plan.changed) {
    return {
      ok: true,
      targetPath: plan.targetPath,
      targetDisplay: plan.targetDisplay,
      changed: false,
      wrote: false,
      backupPath: null,
      backupName: null,
      adds: 0,
      removes: 0,
    };
  }
  let temp: string | null = null;
  let backupPath: string | null = null;
  try {
    mkdirSync(dirname(plan.targetPath), { recursive: true });
    temp = `${plan.targetPath}.codex-compat-${process.pid}.tmp`;
    writeFileSync(temp, plan.newContent, 'utf8');
    let latest: string | null;
    try {
      latest = existsSync(plan.targetPath) ? readFileSync(plan.targetPath, 'utf8') : null;
    } catch (error) {
      try {
        unlinkSync(temp);
      } catch {
        // The temp file may already be gone.
      }
      temp = null;
      return { ok: false, error: `读不了配置文件：${error instanceof Error ? error.message : String(error)}` };
    }
    if (latest !== plan.existing) {
      try {
        unlinkSync(temp);
      } catch {
        // The temp file may already be gone.
      }
      temp = null;
      return { ok: false, stale: true, error: staleError };
    }
    if (latest !== null) {
      backupPath = uniqueBackupPath(plan.targetPath, stampOf(now));
      writeFileSync(backupPath, latest, 'utf8');
      try {
        chmodSync(temp, statSync(plan.targetPath).mode);
      } catch {
        // Mode preservation is best-effort (no-op on some platforms); content is what matters.
      }
    }
    renameSync(temp, plan.targetPath);
    temp = null;
    return {
      ok: true,
      targetPath: plan.targetPath,
      targetDisplay: plan.targetDisplay,
      changed: true,
      wrote: true,
      backupPath,
      backupName: backupPath === null ? null : basename(backupPath),
      adds: plan.adds,
      removes: plan.removes,
    };
  } catch (error) {
    if (temp !== null) {
      try {
        unlinkSync(temp);
      } catch {
        // The temp file may already be gone.
      }
    }
    if (backupPath !== null) {
      try {
        unlinkSync(backupPath);
      } catch {
        // A failed cleanup of the just-created backup must not hide the write error.
      }
    }
    return { ok: false, error: `写入配置文件失败：${error instanceof Error ? error.message : String(error)}` };
  }
}
