/**
 * The Codex CLI configuration snippet a finished run can hand over.
 *
 * WHY this module is separate from the GUI: the shape of `~/.codex/config.toml` is a property of
 * the Codex CLI, not of the page that displays it. The rules below mirror the ones `src/doctor/`
 * already measures the CLI against — `model_provider` names a table, that table carries
 * `base_url` / `env_key` / `wire_api`, and the CLI composes the request URL by appending
 * `/responses` to `base_url`.
 *
 * Two things this module refuses to do:
 *  - it never receives a credential, so a snippet cannot carry one;
 *  - it never claims the snippet was verified against the operator's Codex version. The version
 *    is not known here, so the assumption travels with the snippet as text.
 */

/** What a finished run knows about the endpoint it reached. */
export interface CodexConfigInput {
  /** The address the operator typed, already normalised by the endpoint layer. */
  baseUrl: string;
  /** The model the run used; null when the choice was left to the endpoint. */
  model: string | null;
  /** The environment variable the run read the key from — a name, never a value. */
  keyEnv: string;
  /** The compatibility level the run reached, quoted in the snippet's provenance line. */
  verdictLevel: string;
}

export interface CodexConfigSnippet {
  /** The TOML to paste. Contains no credential, by construction. */
  toml: string;
  /** Where it goes and how it takes effect, in the order a reader needs them. */
  placement: string[];
  /** What was assumed rather than verified, stated in one line. */
  assumption: string;
  /**
   * True when the `base_url` written into the snippet differs from the address as it arrived —
   * a trailing slash trimmed, or a `/responses` segment removed. The snippet's placement notes
   * name the `/responses` case, because that one changes what the CLI sends.
   */
  normalised: boolean;
}

/** The provider id written into the snippet: stable so a second run replaces rather than appends. */
const PROVIDER_ID = 'codex-compat';

/** A TOML basic string. Only what this module can produce: no newlines, no control characters. */
function tomlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * The address the Codex CLI needs in `base_url`.
 *
 * The CLI trims a trailing slash and appends `/responses` itself, so a `base_url` that already
 * ends in `/responses` would produce `/responses/responses`. The doctor reports that shape as a
 * defect; here it is simply removed, and the removal is disclosed.
 */
function configBaseUrl(baseUrl: string): { url: string; trimmedSlash: boolean; removedResponses: boolean; addedVersion: boolean } {
  const trimmed = baseUrl.replace(/\/+$/, '');
  const withoutResponses = trimmed.replace(/\/responses$/i, '');
  // Codex appends `/responses` to `base_url` itself, so the address has to include whatever comes
  // before that segment. A gateway that speaks the Responses API under `/v1` — the shape this
  // checker validates — must keep the `/v1`. An address with no path at all (`https://host`) would
  // send Codex to `https://host/responses`, so the `/v1` segment is added and disclosed, the same
  // way the `/responses` removal is.
  let url = withoutResponses;
  let addedVersion = false;
  try {
    const parsed = new URL(withoutResponses);
    if (parsed.pathname === '' || parsed.pathname === '/') {
      parsed.pathname = '/v1';
      url = parsed.toString().replace(/\/+$/, '');
      addedVersion = true;
    }
  } catch {
    // Not a URL this module can take apart: the caller refuses it before reaching here.
  }
  return {
    url,
    trimmedSlash: trimmed !== baseUrl,
    removedResponses: withoutResponses !== trimmed,
    addedVersion,
  };
}

/** The host alone, for the snippet's `name` field: no credentials, no query, no path. */
function hostLabel(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/**
 * Build the snippet, or null when there is nothing to hand over.
 *
 * An address that cannot be parsed as a URL is not something a config file should carry, so the
 * caller gets null and keeps its repair path instead.
 */
export function buildCodexConfig(input: CodexConfigInput): CodexConfigSnippet | null {
  let host: string;
  try {
    const parsed = new URL(input.baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    // Credentials, query strings and fragments would be written verbatim into config.toml and
    // from there into history and exports: refuse the address instead of emitting a snippet.
    if (
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.search !== '' ||
      parsed.hash !== '' ||
      /[?#]/.test(input.baseUrl)
    )
      return null;
    host = parsed.host;
  } catch {
    return null;
  }
  const { url, trimmedSlash, removedResponses, addedVersion } = configBaseUrl(input.baseUrl);
  const envKey = input.keyEnv.trim() === '' ? 'CODEX_API_KEY' : input.keyEnv.trim();

  const lines = [
    `# Codex CLI pointed at ${host} — written by codex-compat after a run that reached ${input.verdictLevel}.`,
    '# The key itself never appears in this file: env_key names the variable that holds it.',
    '',
  ];
  if (input.model === null || input.model.trim() === '') {
    lines.push(
      '# model: this run left the choice to the endpoint, so no model is written here.',
      '#        set the model you intend to use before relying on this configuration.',
    );
  } else {
    lines.push(`model = ${tomlString(input.model)}`);
  }
  lines.push(
    `model_provider = ${tomlString(PROVIDER_ID)}`,
    '',
    `[model_providers.${PROVIDER_ID}]`,
    `name = ${tomlString(hostLabel(input.baseUrl))}`,
    `base_url = ${tomlString(url)}`,
    `env_key = ${tomlString(envKey)}`,
    'wire_api = "responses"',
    '',
  );

  const placement = [
    `把它粘进 Codex 的配置文件：Linux/macOS 是 ~/.codex/config.toml，Windows 是 %USERPROFILE%\\.codex\\config.toml。`,
    `把 Key 放进环境变量 ${envKey}：PowerShell 用 $env:${envKey} = "<你的 Key>"，bash 用 export ${envKey}="<你的 Key>"。值只放在环境变量里，不要写进配置文件。`,
    '存盘后新开一次 Codex 会话即可生效；改完可以再用一次 doctor 检查这份配置。',
  ];
  if (removedResponses) {
    placement.push(
      '注意：你填的地址以 /responses 结尾，而 Codex CLI 会自己接上 /responses，所以片段里的 base_url 已经去掉那一截。',
    );
  }
  if (addedVersion) {
    placement.push(
      '注意：你填的地址里没有 /v1 这一段，而这类网关的 Responses 接口通常在 /v1/responses 下，所以片段里的 base_url 补上了 /v1；如果你的网关挂在别的路径，请把这一段改成实际路径。',
    );
  }

  const assumption =
    '假设：片段按 Codex CLI 的既有拼装规则写成（把 base_url 后面接 /responses）。' +
    '本页没有在你的 Codex 版本上实跑验证过这份配置，装好后请用 doctor 或一次真实运行复核。';

  return { toml: lines.join('\n'), placement, assumption, normalised: removedResponses || trimmedSlash || addedVersion };
}
