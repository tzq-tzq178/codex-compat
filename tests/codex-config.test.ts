/**
 * §3: the Codex configuration snippet.
 *
 * These cases pin the three things the snippet must get right — the shape the Codex CLI reads,
 * the normalisation of an address it would otherwise double up, and the fact that no credential
 * can travel inside it — plus the two things it must say out loud: where it goes, and what was
 * assumed rather than verified.
 */

import { describe, expect, it } from 'vitest';
import { buildCodexConfig } from '../src/codex-config/index.js';

const KEY_ENV = 'MY_GATEWAY_KEY';

describe('§3 the Codex configuration snippet', () => {
  it('writes the shape the Codex CLI reads, and names the key variable instead of the key', () => {
    const snippet = buildCodexConfig({
      baseUrl: 'https://gateway.example.com/v1',
      model: 'gpt-5-codex',
      keyEnv: KEY_ENV,
      verdictLevel: 'RESPONSES-COMPATIBLE',
    });

    expect(snippet).not.toBeNull();
    expect(snippet?.toml).toContain('model = "gpt-5-codex"');
    expect(snippet?.toml).toContain('model_provider = "codex-compat"');
    expect(snippet?.toml).toContain('[model_providers.codex-compat]');
    expect(snippet?.toml).toContain('base_url = "https://gateway.example.com/v1"');
    expect(snippet?.toml).toContain(`env_key = "${KEY_ENV}"`);
    expect(snippet?.toml).toContain('wire_api = "responses"');
    // The provenance line quotes the level the run actually reached.
    expect(snippet?.toml).toContain('RESPONSES-COMPATIBLE');
    expect(snippet?.normalised).toBe(false);
  });

  it('says where the snippet goes, that the value stays out of the file, and what was assumed', () => {
    const snippet = buildCodexConfig({
      baseUrl: 'https://gateway.example.com/v1',
      model: null,
      keyEnv: KEY_ENV,
      verdictLevel: 'CODEX-READY',
    });
    const placement = (snippet?.placement ?? []).join(' ');
    expect(placement).toContain('%USERPROFILE%\\.codex\\config.toml');
    expect(placement).toContain(KEY_ENV);
    expect(placement).toContain('不要写进配置文件');
    expect(snippet?.assumption).toContain('假设');
    expect(snippet?.assumption).toContain('doctor');
  });

  it('removes a trailing /responses, because the CLI appends its own', () => {
    const snippet = buildCodexConfig({
      baseUrl: 'https://gateway.example.com/v1/responses',
      model: 'gpt-5-codex',
      keyEnv: KEY_ENV,
      verdictLevel: 'RESPONSES-COMPATIBLE',
    });
    expect(snippet?.normalised).toBe(true);
    expect(snippet?.toml).toContain('base_url = "https://gateway.example.com/v1"');
    expect((snippet?.placement ?? []).join(' ')).toContain('/responses');
  });

  it('trims a trailing slash without calling it a normalisation of /responses', () => {
    const snippet = buildCodexConfig({
      baseUrl: 'https://gateway.example.com/v1/',
      model: 'gpt-5-codex',
      keyEnv: KEY_ENV,
      verdictLevel: 'RESPONSES-COMPATIBLE',
    });
    expect(snippet?.toml).toContain('base_url = "https://gateway.example.com/v1"');
    expect(snippet?.normalised).toBe(true);
  });

  it('adds the /v1 the Codex CLI needs when the address carries no path at all (P0-3)', () => {
    const snippet = buildCodexConfig({
      baseUrl: 'https://gateway.example.com',
      model: 'gpt-5-codex',
      keyEnv: KEY_ENV,
      verdictLevel: 'RESPONSES-COMPATIBLE',
    });
    expect(snippet?.toml).toContain('base_url = "https://gateway.example.com/v1"');
    expect(snippet?.normalised).toBe(true);
    // The reader is told the address was completed, rather than being shown a different
    // string than the one they pasted without explanation.
    expect((snippet?.placement ?? []).join(' ')).toContain('/v1');
  });

  it('keeps a path the operator chose, and does not invent a version segment for it', () => {
    const snippet = buildCodexConfig({
      baseUrl: 'https://gateway.example.com/openai',
      model: 'gpt-5-codex',
      keyEnv: KEY_ENV,
      verdictLevel: 'RESPONSES-COMPATIBLE',
    });
    expect(snippet?.toml).toContain('base_url = "https://gateway.example.com/openai"');
    expect(snippet?.normalised).toBe(false);
  });

  it('leaves the model line out, and says why, when the run chose no model', () => {
    const snippet = buildCodexConfig({
      baseUrl: 'https://gateway.example.com/v1',
      model: null,
      keyEnv: KEY_ENV,
      verdictLevel: 'RESPONSES-COMPATIBLE',
    });
    expect(snippet?.toml).not.toMatch(/^model = /m);
    expect(snippet?.toml).toContain('this run left the choice to the endpoint');
  });

  it('falls back to a generic variable name rather than writing an empty env_key', () => {
    const snippet = buildCodexConfig({
      baseUrl: 'https://gateway.example.com/v1',
      model: 'gpt-5-codex',
      keyEnv: '   ',
      verdictLevel: 'RESPONSES-COMPATIBLE',
    });
    expect(snippet?.toml).toContain('env_key = "CODEX_API_KEY"');
  });

  it('hands over nothing when the address cannot be a base_url', () => {
    const snippet = buildCodexConfig({
      baseUrl: 'not a url',
      model: 'gpt-5-codex',
      keyEnv: KEY_ENV,
      verdictLevel: 'RESPONSES-COMPATIBLE',
    });
    expect(snippet).toBeNull();
  });

  it('cannot carry a credential: the input has no field for one and the output has no secret shape', () => {
    const snippet = buildCodexConfig({
      baseUrl: 'https://gateway.example.com/v1',
      model: 'gpt-5-codex',
      keyEnv: KEY_ENV,
      verdictLevel: 'RESPONSES-COMPATIBLE',
    });
    // Structural: the only place a credential could enter is `keyEnv`, and it is written as a
    // variable *name*. A key-shaped value must never appear anywhere in the snippet.
    expect(snippet?.toml).not.toMatch(/sk-[A-Za-z0-9_-]{8,}/);
    expect(snippet?.placement.join(' ')).not.toMatch(/sk-[A-Za-z0-9_-]{8,}/);
  });
});
