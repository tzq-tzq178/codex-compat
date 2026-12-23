/**
 * After the configuration was written: one minimal live call, read back from the file, so the
 * operator learns whether the endpoint accepts the configuration as it now stands.
 *
 * The check reads the *written file* (not the run snapshot that produced it): the promise is
 * about the configuration on disk. The key never appears in argv, the result, or any file — it
 * comes either from the form for this one request (held in memory) or from the environment
 * variable named by `env_key`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { parseToml, tomlString, type TomlDocument } from '../doctor/toml.js';

export type CodexVerifyKind =
  | 'ok'
  | 'no-consent'
  | 'config-missing'
  | 'config-invalid'
  | 'key-missing'
  | 'network'
  | 'redirect'
  | 'auth'
  | 'quota'
  | 'rate-limit'
  | 'not-found'
  | 'bad-request'
  | 'server'
  | 'http'
  | 'bad-json'
  | 'bad-shape';

export interface CodexVerifyResult {
  ok: boolean;
  kind: CodexVerifyKind;
  requestSent: boolean;
  status: number | null;
  /** The model the configuration names, for display. */
  model: string | null;
  /** The base_url from the configuration, for display; null when the config could not be read. */
  baseUrl: string | null;
  /** One-sentence result. */
  headline: string;
  /** What happened, in plain words. */
  detail: string;
  /** The model's reply, clipped and redacted; null when there was none. */
  reply: string | null;
  /** Concrete next steps when the check failed; empty on success. */
  fixes: string[];
}

export interface CodexConfigFacts {
  model: string | null;
  provider: string | null;
  baseUrl: string | null;
  envKey: string | null;
  wireApi: string | null;
  /** Worth showing next to a failure so the reader knows the file had issues elsewhere. */
  otherProblems: number;
}

export interface CodexVerifyInput {
  /** The config.toml path that was written. */
  configPath: string;
  /** A key typed into the page for this one request; memory only. */
  apiKey?: string | null;
  /** The environment the env_key variable is resolved from (defaults to process.env). */
  env?: NodeJS.ProcessEnv;
  /** The operator must have ticked the consent box; anything else sends nothing. */
  consent: boolean;
  timeoutMs?: number;
  /** Test seam only. */
  fetchImpl?: typeof fetch;
}

export interface ConfigReadResult {
  exists: boolean;
  facts: CodexConfigFacts | null;
  error: string | null;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const CLIP = 160;

function clip(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

/** Remove the key literal and any bearer-looking token from a string that will be displayed. */
function redact(text: string, key: string): string {
  let out = text;
  if (key.length >= 4) out = out.split(key).join('[已脱敏]');
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [已脱敏]');
  return out;
}

function tomlEntry(doc: TomlDocument, key: string): string | null {
  return tomlString(doc, key).value;
}

/**
 * Read the fields the live call needs from the config file. `error` is set only when the file
 * cannot be read at all; a missing key inside a readable file comes back as a null field so the
 * caller can say exactly which setting is missing.
 */
export function readCodexConfigFacts(configPath: string): ConfigReadResult {
  if (!existsSync(configPath)) {
    return { exists: false, facts: null, error: '配置文件还不存在：先在结果页执行「写入配置」，再回来验证。' };
  }
  let source: string;
  try {
    source = readFileSync(configPath, 'utf8');
  } catch (error) {
    return {
      exists: true,
      facts: null,
      error: `读不了配置文件：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const doc = parseToml(source);
  const model = tomlEntry(doc, 'model');
  const provider = tomlEntry(doc, 'model_provider');
  let baseUrl: string | null = null;
  let envKey: string | null = null;
  let wireApi: string | null = null;
  if (provider !== null && provider.trim() !== '') {
    baseUrl = tomlEntry(doc, `model_providers.${provider.trim()}.base_url`);
    envKey = tomlEntry(doc, `model_providers.${provider.trim()}.env_key`);
    wireApi = tomlEntry(doc, `model_providers.${provider.trim()}.wire_api`);
  }
  return {
    exists: true,
    facts: { model, provider, baseUrl, envKey, wireApi, otherProblems: doc.problems.length },
    error: null,
  };
}

function textFromContent(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === 'string') parts.push(part);
    else if (part !== null && typeof part === 'object') {
      const record = part as Record<string, unknown>;
      if (typeof record.text === 'string') parts.push(record.text);
    }
  }
  return parts.length === 0 ? null : parts.join('');
}

/** Pull the reply text out of the three shapes the Responses API (and the compatible ones) use. */
export function replyTextFrom(json: unknown): string | null {
  if (json === null || typeof json !== 'object') return null;
  const record = json as Record<string, unknown>;
  if (typeof record.output_text === 'string' && record.output_text.trim() !== '') return record.output_text;
  if (Array.isArray(record.output)) {
    const parts: string[] = [];
    for (const item of record.output) {
      if (item === null || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      const text = textFromContent(entry.content);
      if (text !== null) parts.push(text);
    }
    if (parts.length > 0) return parts.join('\n');
  }
  if (Array.isArray(record.choices)) {
    const first = record.choices[0];
    if (first !== null && typeof first === 'object') {
      const message = (first as Record<string, unknown>).message;
      if (message !== null && typeof message === 'object') {
        const text = textFromContent((message as Record<string, unknown>).content);
        if (text !== null) return text;
      }
    }
  }
  return null;
}

function looksLikeResponsesJson(json: unknown): boolean {
  if (json === null || typeof json !== 'object') return false;
  const record = json as Record<string, unknown>;
  return Array.isArray(record.output) || typeof record.output_text === 'string' || Array.isArray(record.choices);
}

function failure(
  result: Omit<CodexVerifyResult, 'ok'> & { ok?: false },
): CodexVerifyResult {
  return { ok: false, ...result };
}

function statusFailure(status: number, bodyText: string, key: string): CodexVerifyResult {
  const excerpt = bodyText.trim() === '' ? '' : ` 端点原话（已截断）：「${clip(redact(bodyText, key), 200)}」`;
  if (status >= 300 && status < 400) {
    return failure({
      kind: 'redirect',
      requestSent: true,
      status,
      model: null,
      baseUrl: null,
      headline: `端点要求跳转（HTTP ${status}）`,
      detail: '为了不把密钥转发到另一个地址，这次没有跟随跳转。',
      reply: null,
      fixes: [
        '把配置里的 base_url 改成跳转后的最终地址（通常以 /v1 结尾），或让网关对 /responses 关闭重定向。',
        '确认网关地址没有写错协议（http 与 https）或漏了路径前缀。',
      ],
    });
  }
  if (status === 401 || status === 403) {
    return failure({
      kind: 'auth',
      requestSent: true,
      status,
      model: null,
      baseUrl: null,
      headline: `端点拒绝了密钥（HTTP ${status}）`,
      detail: `端点没有接受这次请求。${excerpt}`,
      reply: null,
      fixes: [
        '确认配置里 env_key 指的环境变量已经设置，而且值是网关最新签发的；改完要重开启动本页面的终端。',
        '确认这个 Key 有权限使用配置里的模型（有的网关按模型或分组授权）。',
        '也可以在下方重新填写 Key：它只用于这一次最小请求，不会写进配置或磁盘。',
      ],
    });
  }
  if (status === 402) {
    return failure({
      kind: 'quota',
      requestSent: true,
      status,
      model: null,
      baseUrl: null,
      headline: `端点提示额度或计费问题（HTTP 402）`,
      detail: `这次最小请求没有被接受。${excerpt}`,
      reply: null,
      fixes: ['到网关后台查看余额、额度或账单状态，恢复后再验证。'],
    });
  }
  if (status === 429) {
    return failure({
      kind: 'rate-limit',
      requestSent: true,
      status,
      model: null,
      baseUrl: null,
      headline: `被限流或额度用尽（HTTP 429）`,
      detail: `端点暂时拒绝这次请求。${excerpt}`,
      reply: null,
      fixes: ['等一会儿再验证；如果持续出现，检查网关的速率限制与配额设置。'],
    });
  }
  if (status === 404) {
    return failure({
      kind: 'not-found',
      requestSent: true,
      status,
      model: null,
      baseUrl: null,
      headline: `路径不对（HTTP 404）`,
      detail: `端点上有这个服务，但没有找到 Responses 接口。${excerpt}`,
      reply: null,
      fixes: [
        '检查配置里 base_url 的路径前缀：Codex 会自己在后面接 /responses，这类网关通常应该写成 https://你的网关/v1。',
        '确认网关确实提供 Responses 接口（而不是只有 Chat Completions）。',
      ],
    });
  }
  if (status === 400 || status === 422) {
    return failure({
      kind: 'bad-request',
      requestSent: true,
      status,
      model: null,
      baseUrl: null,
      headline: `请求被端点拒绝（HTTP ${status}）`,
      detail: `端点认为这次请求不合法，可能是模型名不被支持或参数不被接受。${excerpt}`,
      reply: null,
      fixes: [
        '核对配置里的 model 与网关提供的模型名是否一致（区分大小写与提供商前缀）。',
        '确认网关支持 Responses 接口；只支持 Chat Completions 的网关需要换一个入口或适配层。',
      ],
    });
  }
  if (status >= 500) {
    return failure({
      kind: 'server',
      requestSent: true,
      status,
      model: null,
      baseUrl: null,
      headline: `端点内部错误（HTTP ${status}）`,
      detail: `请求到达了端点，但端点处理失败。${excerpt}`,
      reply: null,
      fixes: [
        '稍后再验证一次；如果反复出现，查看网关或模型服务端的日志。',
        '确认网关到上游模型服务的连通性正常。',
      ],
    });
  }
  return failure({
    kind: 'http',
    requestSent: true,
    status,
    model: null,
    baseUrl: null,
    headline: `端点返回了 HTTP ${status}`,
    detail: `这次请求没有得到成功响应。${excerpt}`,
    reply: null,
    fixes: ['查看网关日志里对应请求的状态与错误；确认地址、密钥和模型都正确。'],
  });
}

/**
 * Run the one minimal live request. Never throws for network or HTTP failures: every outcome is a
 * value with a plain-language headline and next steps, because the page renders both.
 */
export async function verifyCodexConfig(input: CodexVerifyInput): Promise<CodexVerifyResult> {
  const base: Omit<CodexVerifyResult, 'ok' | 'kind' | 'requestSent' | 'status' | 'headline' | 'detail' | 'reply' | 'fixes'> = {
    model: null,
    baseUrl: null,
  };
  const read = readCodexConfigFacts(input.configPath);
  if (read.facts === null) {
    return failure({
      ...base,
      kind: 'config-missing',
      requestSent: false,
      status: null,
      headline: '还没有可用的配置',
      detail: read.error ?? '配置文件读不出来。',
      reply: null,
      fixes: ['先在结果页执行「写入配置」，确认写入成功后再回来验证。'],
    });
  }
  const facts = read.facts;
  const modelName = facts.model === null ? null : facts.model.trim();
  const model = modelName === null || modelName === '' ? null : modelName;
  if (facts.provider === null || facts.provider.trim() === '') {
    return failure({
      ...base,
      model,
      kind: 'config-invalid',
      requestSent: false,
      status: null,
      headline: '配置文件里没有 model_provider',
      detail: '不知道 Codex 该走哪个 provider 段，所以无法验证。',
      reply: null,
      fixes: ['回到结果页重新执行「写入配置」，它会把 model 与 model_provider 一起写好。'],
    });
  }
  const provider = facts.provider.trim();
  if (facts.baseUrl === null || facts.baseUrl.trim() === '') {
    return failure({
      ...base,
      model,
      kind: 'config-invalid',
      requestSent: false,
      status: null,
      headline: `配置里没有 ${provider} 的 base_url`,
      detail: `配置文件缺少 [model_providers.${provider}] 的 base_url，或该段没有写出来。`,
      reply: null,
      fixes: ['回到结果页重新执行「写入配置」，并确认写入后的文件里带着 base_url。'],
    });
  }
  const wireApi = facts.wireApi === null ? null : facts.wireApi.trim();
  if (wireApi !== 'responses') {
    return failure({
      ...base,
      model,
      baseUrl: facts.baseUrl,
      kind: 'config-invalid',
      requestSent: false,
      status: null,
      headline: `wire_api 不是 responses（现在是 ${wireApi === null || wireApi === '' ? '未写' : wireApi}）`,
      detail: 'Codex 会按 wire_api 决定请求体的格式；本工具的检测只针对 Responses 接口。',
      reply: null,
      fixes: ['回到结果页重新执行「写入配置」，它会把 wire_api 写成 responses。'],
    });
  }
  if (model === null) {
    return failure({
      ...base,
      baseUrl: facts.baseUrl,
      kind: 'config-invalid',
      requestSent: false,
      status: null,
      headline: '配置文件里没有 model',
      detail: '最小调用需要一个模型名；配置里没有写，所以没有发出请求。',
      reply: null,
      fixes: ['在配置里补上 model，或在结果页重新执行「写入配置」。'],
    });
  }
  const envKeyName = facts.envKey === null ? '' : facts.envKey.trim();
  const env = input.env ?? process.env;
  const typed = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  const fromEnv = envKeyName !== '' ? (env[envKeyName] ?? '').trim() : '';
  const key = typed !== '' ? typed : fromEnv;
  if (key === '') {
    const where =
      envKeyName === ''
        ? '配置里也没有写 env_key'
        : `配置里的 env_key 是 ${envKeyName}，但当前环境里这个变量没有值，页面也没有填 Key`;
    return failure({
      ...base,
      model,
      baseUrl: facts.baseUrl,
      kind: 'key-missing',
      requestSent: false,
      status: null,
      headline: '还没有发出请求：找不到密钥',
      detail: `${where}。`,
      reply: null,
      fixes:
        envKeyName === ''
          ? ['回到结果页重新执行「写入配置」，把 env_key 写好；或者把 Key 放进环境变量后重启页面。']
          : [
              `在启动本页面的终端里设置环境变量 ${envKeyName}，然后重新打开页面；或者用下面的输入框填一次 Key（只用于本次请求，不落盘）。`,
            ],
    });
  }
  const baseUrl = facts.baseUrl.trim();
  let endpoint: URL;
  try {
    endpoint = new URL(baseUrl);
    if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') throw new Error('not http');
  } catch {
    return failure({
      ...base,
      model,
      baseUrl,
      kind: 'config-invalid',
      requestSent: false,
      status: null,
      headline: '配置里的 base_url 不是合法的 http(s) 地址',
      detail: '地址解析失败，所以没有发出请求。',
      reply: null,
      fixes: ['回到结果页检查地址并重新执行「写入配置」。'],
    });
  }
  if (!input.consent) {
    return failure({
      ...base,
      model,
      baseUrl,
      kind: 'no-consent',
      requestSent: false,
      status: null,
      headline: '还没有发出请求',
      detail: '这是一次真实的最小调用：需要你勾选同意后才会发出去。',
      reply: null,
      fixes: ['勾选「我同意发出一次最小真实请求」，再点验证按钮。'],
    });
  }

  const requestUrl = `${baseUrl.replace(/\/+$/, '')}/responses`;
  const body = JSON.stringify({
    model,
    input: 'Reply with exactly one word and nothing else: pong',
    max_output_tokens: 16,
    store: false,
    stream: false,
  });
  const timeoutMs = typeof input.timeoutMs === 'number' && input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_TIMEOUT_MS;
  const doFetch = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(requestUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    const message = error instanceof Error ? error.message : String(error);
    const cause = (error as { cause?: { code?: string } }).cause;
    const code = typeof cause?.code === 'string' ? cause.code : '';
    const timedOut = name === 'TimeoutError' || name === 'AbortError' || /timeout/i.test(message);
    let headline = '请求没有到达端点';
    let detail = redact(`请求发出时出错：「${clip(message, 160)}」`, key);
    let fixes = [
      '检查 base_url 的主机与端口是否正确，网关服务是否已经启动并能从本机访问。',
      '检查本机的代理或防火墙是否拦截了发往该端点的请求。',
    ];
    if (timedOut) {
      headline = `等了 ${Math.round(timeoutMs / 1000)} 秒端点没有回应`;
      detail = '请求已经发出，但在超时之前没有收到响应。';
      fixes = [
        '网关可能较慢或上游模型响应超时：稍后再试，或确认网关工作正常。',
        '检查地址与端口是否指向了一个可达的服务；本地服务需要确认已经启动。',
      ];
    } else if (code === 'ECONNREFUSED') {
      headline = '连接被拒绝：端口上没有服务在监听';
      detail = '本机可以路由到该地址，但目标端口拒绝了连接。';
      fixes = ['确认网关服务已启动，且 base_url 里的端口与它监听的端口一致。'];
    } else if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
      headline = '域名解析失败';
      detail = '找不到 base_url 里的主机名。';
      fixes = ['核对 base_url 的主机名拼写；本机没有 DNS 时请改用可解析的主机名或 IP。'];
    } else if (code === 'ECONNRESET' || code === 'EPIPE') {
      headline = '连接被端点中途断开';
      detail = '请求发出后，对端关闭了连接。';
      fixes = ['确认网关支持 Responses 接口；如果网关要求 TLS，地址是否写成了 https。', '稍后再试一次。'];
    }
    return failure({
      kind: 'network',
      requestSent: true,
      status: null,
      model,
      baseUrl,
      headline,
      detail,
      reply: null,
      fixes,
    });
  }

  const status = response.status;
  if (status < 200 || status >= 300) {
    let text = '';
    try {
      text = await response.text();
    } catch {
      // The status is enough to describe the failure.
    }
    const classified = statusFailure(status, text, key);
    return { ...classified, model, baseUrl };
  }

  let text = '';
  try {
    text = await response.text();
  } catch (error) {
    return failure({
      ...base,
      model,
      baseUrl,
      kind: 'network',
      requestSent: true,
      status,
      headline: '读取回应时连接中断',
      detail: redact(`端点回了 HTTP ${status}，但回应体没读完：「${clip(error instanceof Error ? error.message : String(error), 160)}」`, key),
      reply: null,
      fixes: ['稍后再验证一次；如果持续出现，查看网关日志。'],
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return failure({
      ...base,
      model,
      baseUrl,
      kind: 'bad-json',
      requestSent: true,
      status,
      headline: `端点回了 HTTP ${status}，但内容不是 JSON`,
      detail: `地址可能指向了网页或代理错误页。回应开头：「${clip(redact(text, key), 160)}」`,
      reply: null,
      fixes: [
        '检查 base_url 是否指向 Responses 接口（这类网关通常以 /v1 结尾，Codex 会自己接 /responses）。',
        '确认访问的是 API 地址而不是控制台页面，且没有被代理或网关的登录页拦截。',
      ],
    });
  }
  if (!looksLikeResponsesJson(parsed)) {
    return failure({
      ...base,
      model,
      baseUrl,
      kind: 'bad-shape',
      requestSent: true,
      status,
      headline: `端点回了 HTTP ${status}，但不像 Responses 接口的返回`,
      detail: '返回的 JSON 里没有 output、output_text 或 choices 这类字段。',
      reply: null,
      fixes: [
        '确认网关提供的是 Responses 接口；只支持 Chat Completions 的网关不能直接给 Codex 用。',
        '确认 base_url 的路径前缀是否正确（常见写法是 https://主机/v1）。',
      ],
    });
  }
  const reply = replyTextFrom(parsed);
  const shown = reply === null ? null : clip(redact(reply, key), CLIP);
  return {
    ok: true,
    kind: 'ok',
    requestSent: true,
    status,
    model,
    baseUrl,
    headline: `最小调用成功（HTTP ${status}）`,
    detail:
      shown === null
        ? '端点按 Responses 接口的格式回了 JSON（没有可读的文本回复）。'
        : `端点按 Responses 接口的格式回了内容，模型回复：「${shown}」`,
    reply: shown,
    fixes: [],
  };
}
