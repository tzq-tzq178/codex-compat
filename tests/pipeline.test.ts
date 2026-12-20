import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { EXIT_BELOW_FLOOR, EXIT_OK, EXIT_UNUSABLE, main } from '../src/cli.js';
import { REPORT_SCHEMA_VERSION, SCENARIOS } from '../src/constants.js';
import { ConfigError } from '../src/config.js';
import { FixtureError, FixtureStore } from '../src/fixtures.js';
import { renderHtml, renderJson, renderMarkdown, renderTerminal, reportFileName } from '../src/report/index.js';
import { MOCK_BANNER_HEADLINE, displayWidth } from '../src/report/shared.js';
import type { ReportEnvelope } from '../src/types.js';

/** Drop the SGR escape sequences the palette emits, so a line can be measured as a terminal prints it. */
function stripAnsi(text: string): string {
    let out = '';
    for (let index = 0; index < text.length; index += 1) {
        if (text.charCodeAt(index) === 27) {
            while (index < text.length && text[index] !== 'm') index += 1;
            continue;
        }
        out += text[index];
    }
    return out;
}
const workDir = mkdtempSync(join(tmpdir(), 'codex-compat-test-'));
const CANARY = 'sk-test-canary-0123456789abcdef';

/**
 * Run the CLI in-process with stdout/stderr silenced and the process exit code
 * reset first, so one run cannot leak its exit code into the next.
 */
async function runCli(argv: string[]): Promise<number> {
    const stdout = process.stdout.write;
    const stderr = process.stderr.write;
    process.stdout.write = (() => true) as typeof process.stdout.write;
    process.stderr.write = (() => true) as typeof process.stderr.write;
    process.exitCode = undefined;
    try {
        return await main(argv);
    } finally {
        process.stdout.write = stdout;
        process.stderr.write = stderr;
    }
}

let passEnvelope: ReportEnvelope;
/**
 * The failing side matters for rendering too: that report is the one carrying
 * the fix recommendations and the longest evidence strings, which is where the
 * wrap budgets used to overflow.
 */
let failEnvelope: ReportEnvelope;

beforeAll(async () => {
    const dir = join(workDir, 'pass');
    // A key in the environment must never reach a report, not even in mock mode.
    process.env.CODEX_COMPAT_API_KEY = CANARY;
    try {
        const code = await runCli(['check', '--mock', 'pass', '--quiet', '--out', dir, '--out-base', 'report', '--format', 'md,json']);
        expect(code).toBe(EXIT_OK);
    } finally {
        delete process.env.CODEX_COMPAT_API_KEY;
    }

    const jsonPath = join(dir, 'report.json');
    expect(existsSync(join(dir, 'report.md')), 'report.md').toBe(true);
    expect(existsSync(jsonPath), 'report.json').toBe(true);
    passEnvelope = JSON.parse(readFileSync(jsonPath, 'utf8')) as ReportEnvelope;

    const failDir = join(workDir, 'fail');
    const failCode = await runCli([
        'check',
        '--mock',
        'fail-missing-events',
        '--quiet',
        '--out',
        failDir,
        '--out-base',
        'report',
        '--format',
        'json',
    ]);
    expect(failCode).toBe(EXIT_BELOW_FLOOR);
    failEnvelope = JSON.parse(readFileSync(join(failDir, 'report.json'), 'utf8')) as ReportEnvelope;
});

afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
});

describe('exit code contract', () => {
    it('numbers the contract the way the docs claim', () => {
        expect(EXIT_OK).toBe(0);
        expect(EXIT_BELOW_FLOOR).toBe(1);
        expect(EXIT_UNUSABLE).toBe(2);
    });
});

describe('a full offline run against the bundled fake endpoint', () => {
    it('reaches RESPONSES-COMPATIBLE without a key and without a network', () => {
        expect(passEnvelope.verdict.level).toBe('RESPONSES-COMPATIBLE');
        expect(passEnvelope.verdict.protocolCeiling).toBe('RESPONSES-COMPATIBLE');
        expect(passEnvelope.verdict.realCliTested).toBe(false);
        expect(passEnvelope.mode).toBe('mock');
        expect(passEnvelope.schemaVersion).toBe(REPORT_SCHEMA_VERSION);
    });

    it('records every scenario, the request budget and a usable timestamp', () => {
        expect(passEnvelope.scenarios.map((scenario) => scenario.id)).toEqual(SCENARIOS);
        expect(passEnvelope.counters.requests).toBe(7);
        expect(passEnvelope.counters.maxRequests).toBe(8);
        expect(Number.isNaN(Date.parse(passEnvelope.generatedAt))).toBe(false);
        expect(passEnvelope.scope.tested.length).toBeGreaterThan(0);
        expect(passEnvelope.scope.notTested.length).toBeGreaterThan(0);
    });

    it('never lets the environment key leak into any rendered report', () => {
        const rendered = [
            renderJson(passEnvelope),
            renderMarkdown(passEnvelope),
            renderHtml(passEnvelope),
            renderTerminal(passEnvelope, { color: false }),
        ].join('\n');
        expect(rendered).not.toContain(CANARY);
        expect(rendered).not.toContain(CANARY.slice(0, 20));
    });

    it('keeps the raw request and response bodies out unless they were asked for', () => {
        expect(passEnvelope.rawSnippets).toBeUndefined();
    });

    it('says the endpoint was a local fake, not anything real', () => {
        expect(passEnvelope.endpoint.class).toBe('localhost-http');
        // A loopback host is left readable (T7): masking it would turn the sample
        // reports into `[REDACTED-HOST]`, and a loopback address names nobody.
        expect(passEnvelope.endpoint.display).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1\/responses$/);
        expect(passEnvelope.verdict.reasons.join('\n')).toContain('bundled fake server');
    });

    it('marks a mock run as mock in every format, and carries the evidence source in JSON', () => {
        const parsed = JSON.parse(renderJson(passEnvelope)) as {
            verdict: { source: string; cliVerified: boolean; criticalUnverified: number; tiers: { name: string; status: string; evidence: string }[] };
        };
        // A consumer that only reads JSON has to be able to tell "the checker and
        // its own fixture agree" from "a real gateway answered".
        expect(parsed.verdict.source).toBe('mock');
        expect(parsed.verdict.cliVerified).toBe(false);
        expect(parsed.verdict.criticalUnverified).toBe(0);
        expect(parsed.verdict.tiers.map((tier) => tier.name)).toEqual(['Basic', 'Tool', 'Session']);
        const [basic, , session] = parsed.verdict.tiers;
        expect(basic?.status).toBe('verified');
        expect(basic?.evidence).toBe('mock');
        expect(session?.status).toBe('unverified');

        // All four renderers have to say it, not just the pretty one.
        const markdown = renderMarkdown(passEnvelope);
        expect(markdown).toContain(MOCK_BANNER_HEADLINE);
        expect(markdown).toContain('| Basic | `verified` |');
        expect(markdown).toContain('| Session | `unverified` |');
        expect(markdown).toContain('Evidence: `mock`');

        const html = renderHtml(passEnvelope);
        expect(html).toContain(MOCK_BANNER_HEADLINE);
        expect(html).toContain('<td>Basic</td>');
        expect(html).toMatch(/Evidence: <span class="mono">mock<\/span>/);

        const terminal = renderTerminal(passEnvelope, { color: false });
        expect(terminal).toContain('OFFLINE DEMO');
        expect(terminal).toContain('✓ Basic: verified');
        expect(terminal).toContain('· evidence mock');
    });
});

describe('report rendering', () => {
    it('round-trips through JSON', () => {
        expect(JSON.parse(renderJson(passEnvelope))).toEqual(passEnvelope);
    });

    it('can be rendered again from the JSON report alone', () => {
        // The JSON file is the machine-readable source of truth, so a report
        // read back from it has to render in every other format too. There,
        // scenarios are summary rows and the assertions live flat at the top
        // level — a renderer that reaches for scenario.assertions breaks on
        // round-tripped input, which is exactly what used to happen.
        const parsed = JSON.parse(renderJson(passEnvelope)) as ReportEnvelope;
        expect(Array.isArray(parsed.assertions)).toBe(true);

        const markdown = renderMarkdown(parsed);
        const html = renderHtml(parsed);
        const terminal = renderTerminal(parsed, { color: false });

        expect(markdown).toContain('## Scenario summary');
        expect(html).toContain('<table');
        expect(terminal).toContain('Scenarios');
        for (const text of [markdown, html, terminal]) {
            expect(text.length).toBeGreaterThan(200);
        }
    });

    it('keeps every terminal line inside the requested width', () => {
        // The terminal report is the tool's face, and a section that skips
        // wrapping looks broken in a terminal: the "not tested" bullets used to
        // run 250 characters wide while everything around them wrapped, and the
        // eager separator space pushed a full line one column past the budget.
        const offenders: string[] = [];
        for (const [label, envelope] of [
            ['pass', passEnvelope],
            ['fail', failEnvelope],
        ] as const) {
            for (const width of [80, 100, 110, 140]) {
                for (const color of [false, true]) {
                    const rendered = renderTerminal(envelope, { color, width, verbose: true });
                    for (const line of rendered.split('\n')) {
                        // Escape sequences carry no printed width, so measure the
                        // line the way a terminal shows it.
                        const plain = stripAnsi(line);
                        if (displayWidth(plain) > width) {
                            offenders.push(`${label}/${width}/${color ? 'colour' : 'plain'}: [${displayWidth(plain)}] ${plain}`);
                        }
                    }
                }
            }
        }
        expect(offenders).toEqual([]);
    });

    it('writes markdown with the verdict and no terminal escape codes', () => {
        const markdown = renderMarkdown(passEnvelope);
        expect(markdown).toContain('RESPONSES-COMPATIBLE');
        expect(markdown).not.toContain('\u001b[');
        expect(markdown.trimEnd().endsWith('|')).toBe(false);
    });

    it('escapes markup when the endpoint hands us something hostile', () => {
        const hostile = JSON.parse(JSON.stringify(passEnvelope)) as ReportEnvelope;
        const first = hostile.scenarios[0];
        if (first) first.title = '<script>alert(1)</script>';
        const html = renderHtml(hostile);
        expect(html).not.toContain('<script>alert(1)</script>');
        expect(html).toContain('&lt;script&gt;');
    });

    it('colours the terminal report only when asked to', () => {
        expect(renderTerminal(passEnvelope, { color: false })).not.toContain('\u001b[');
        expect(renderTerminal(passEnvelope, { color: true })).toContain('\u001b[');
    });

    it('always names itself as a third-party tool', () => {
        expect(renderTerminal(passEnvelope, { color: false })).toContain('not affiliated with OpenAI');
    });

    it('flattens a report base path into a single file name', () => {
        expect(reportFileName('reports/day-1', 'md')).toBe('reports_day-1.md');
        expect(reportFileName('a/b/c', 'json')).toBe('a_b_c.json');
        expect(reportFileName('report', 'html')).toBe('report.html');
    });
});

describe('the fail modes each end below the floor with real evidence', () => {
    const modes = ['fail-missing-events', 'fail-no-tools', 'fail-bad-stream', 'fail-http', 'fail-streaming-continuation'] as const;

    for (const mode of modes) {
        it(`${mode} exits 1, lands on NOT-READY and points at the check that failed`, async () => {
            const dir = join(workDir, mode);
            const code = await runCli(['check', '--mock', mode, '--quiet', '--out', dir, '--out-base', 'report', '--format', 'json']);
            expect(code).toBe(EXIT_BELOW_FLOOR);

            const envelope = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) as ReportEnvelope;
            expect(envelope.verdict.level).toBe('NOT-READY');
            expect(envelope.verdict.criticalFailures.length).toBeGreaterThan(0);

            const failing = envelope.assertions.filter((assertion) => assertion.status === 'fail' && assertion.level === 'critical');
            expect(failing.length).toBeGreaterThan(0);
            for (const assertion of failing) {
                expect(assertion.actual.length, `${assertion.id} needs a readable actual value`).toBeGreaterThan(0);
            }
            // The verdict has to explain itself; which explanation it leads with
            // depends on whether anything answered at all.
            expect(envelope.verdict.reasons[0]).toMatch(
                /the endpoint answered, but the Responses dialect is not fully met:|no HTTP response arrived for the request\(s\) that failed|the endpoint answered the request with a refusal|no HTTP response was recorded in this run|the endpoint failed at the server level|the endpoint refused the credential/,
            );
        });
    }

    it('fail-no-tools blames the missing tool call specifically', async () => {
        const envelope = JSON.parse(readFileSync(join(workDir, 'fail-no-tools', 'report.json'), 'utf8')) as ReportEnvelope;
        const ids = envelope.assertions.filter((assertion) => assertion.status === 'fail').map((assertion) => assertion.id);
        expect(ids).toContain('C-FUNCTION-CALL-ITEM');
    });

    it('fail-http names the refusal instead of the dialect', async () => {
        const envelope = JSON.parse(readFileSync(join(workDir, 'fail-http', 'report.json'), 'utf8')) as ReportEnvelope;
        // P0-2: a 404 on the first request is a refusal of the request itself — the
        // endpoint was reached, and the dialect was never exercised.
        expect(envelope.verdict.reasons[0]).toContain('the endpoint answered the request with a refusal');
    });

    it('fail-streaming-continuation ends at NOT-READY even though the stateless replay works', async () => {
        const envelope = JSON.parse(readFileSync(join(workDir, 'fail-streaming-continuation', 'report.json'), 'utf8')) as ReportEnvelope;

        // 0.1.4 recorded a refused streaming continuation as an unverified skip on a warning-level id,
        // so a gateway that answered every streamed continuation with 400 still came out
        // RESPONSES-COMPATIBLE as long as the stateless replay worked. That is the false negative this
        // mode pins down: the failure is critical now, and the passing style no longer rescues it.
        const streaming = envelope.assertions.find((assertion) => assertion.id === 'D-STATEFUL-CONTINUE');
        expect(streaming?.status).toBe('fail');
        // P2-2 moved this id to warning level; the mode still lands on NOT-READY because
        // the critical D-HTTP-STATUS check recorded the 400 on that leg.
        expect(streaming?.level).toBe('warning');
        expect(streaming?.actual).toContain('400');
        expect(envelope.verdict.criticalFailures).toContain('D-HTTP-STATUS');
        expect(envelope.verdict.criticalFailures).not.toContain('D-STATEFUL-CONTINUE');

        const stateless = envelope.assertions.find((assertion) => assertion.id === 'D-STATELESS-CONTINUE');
        expect(stateless?.status).toBe('pass');
        expect(envelope.verdict.level).toBe('NOT-READY');
    });
});

describe('budget and selection guardrails', () => {
    it('stops with exit code 2 when the budget runs out mid-run', async () => {
        const dir = join(workDir, 'budget');
        const code = await runCli([
            'check',
            '--mock',
            'pass',
            '--quiet',
            '--max-requests',
            '3',
            '--out',
            dir,
            '--out-base',
            'report',
            '--format',
            'json',
        ]);
        expect(code).toBe(EXIT_UNUSABLE);

        const envelope = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) as ReportEnvelope;
        expect(envelope.counters.requests).toBe(3);
        expect(envelope.verdict.reasons.join('\n')).toContain('request budget was exhausted');
        expect(envelope.scenarios.filter((scenario) => scenario.status === 'skipped').length).toBeGreaterThan(0);
        // The one thing a budget stop must never do is claim full coverage.
        expect(envelope.verdict.reasons.join('\n')).not.toContain('all five scenarios executed');
    });

    it('can run a single scenario, and reports that as a partial run', async () => {
        const code = await runCli(['check', '--mock', 'pass', '--quiet', '--only', 'a']);
        // Scope-3: a restricted run's level is a lower bound, so a clean narrow run is triage
        // evidence (2) rather than a pass; the report marks itself incomplete and names what ran.
        expect(code).toBe(EXIT_UNUSABLE);
    });

    it('refuses an unknown scenario instead of guessing', async () => {
        await expect(runCli(['check', '--mock', 'pass', '--quiet', '--only', 'zz'])).rejects.toThrow(/unknown --only/);
    });

    it('refuses to run live without a target', async () => {
        await expect(runCli(['check', '--quiet'])).rejects.toThrow(ConfigError);
        await expect(runCli(['check', '--quiet'])).rejects.toThrow(/no target given/);
    });
});

describe('fixtures', () => {
    it('loads all five scenarios and reports no integrity problems', () => {
        const store = FixtureStore.create();
        expect(store.scenarioIds).toEqual(SCENARIOS);
        expect(store.loadAll()).toHaveLength(SCENARIOS.length);
        expect(store.integrityReport()).toEqual([]);
    });

    it('keeps every fixture hand-crafted, unrecorded and documented', () => {
        for (const fixture of FixtureStore.create().loadAll()) {
            expect(fixture['hand-crafted'], fixture.scenario).toBe(true);
            expect(fixture.recorded, fixture.scenario).toBe(false);
            expect(fixture.note.length, `${fixture.scenario} note`).toBeGreaterThanOrEqual(20);
            expect(fixture.traces.length, `${fixture.scenario} traces`).toBeGreaterThan(0);
        }
    });

    it('lists the traces it can replay', () => {
        const traces = FixtureStore.create().traceNames();
        expect(traces.length).toBeGreaterThanOrEqual(SCENARIOS.length);
        expect(traces.some((trace) => trace.stream)).toBe(true);
        expect(traces.every((trace) => trace.description.length > 0)).toBe(true);
    });

    it('refuses a directory that does not exist', () => {
        expect(() => FixtureStore.create(join(workDir, 'not-here'))).toThrow(FixtureError);
    });
});

describe('a truncated run', () => {
    it('reports the budget fact as false when the run stopped for no budget of its own', async () => {
        const dir = join(workDir, 'complete-budget');
        const code = await runCli([
            'check', '--mock', 'pass', '--quiet',
            '--out', dir, '--out-base', 'complete', '--format', 'json',
        ]);
        expect(code).toBe(0);
        const envelope = JSON.parse(readFileSync(join(dir, 'complete.json'), 'utf8')) as ReportEnvelope;
        // The other half of A1: a run that was not stopped by its own budget has to
        // say so with the same field, or "false" and "missing" would be one thing.
        expect(envelope.verdict.budgetExhausted).toBe(false);
    });

    it('exits 2 when the budget ran out having established nothing critical', async () => {
        const dir = join(workDir, 'truncated');
        const code = await runCli([
            'check', '--mock', 'pass', '--max-requests', '1', '--quiet',
            '--out', dir, '--out-base', 'truncated', '--format', 'json',
        ]);
        // No complete decision was formed: the report exists, but the process must
        // not pretend the run was complete, and there is nothing to call a finding.
        expect(code).toBe(EXIT_UNUSABLE);
        const envelope = JSON.parse(readFileSync(join(dir, 'truncated.json'), 'utf8')) as ReportEnvelope;
        expect(envelope.verdict.incomplete).toBe(true);
        // A1: the budget fact travels as a field of its own, not only inside the
        // reasons prose, so a consumer never has to read sentences to find it.
        expect(envelope.verdict.budgetExhausted).toBe(true);
        expect(envelope.verdict.completenessNote).toContain('1 of 5');
        expect(envelope.counters.skippedScenarios).toBe(4);
        expect(envelope.verdict.reasons.join(' ')).toContain('not final');
    });

    it('still exits 1 when a critical failure was established before the budget ran out', async () => {
        const dir = join(workDir, 'truncated-critical');
        const code = await runCli([
            'check', '--mock', 'fail-http', '--max-requests', '1', '--quiet',
            '--out', dir, '--out-base', 'truncated', '--format', 'json',
        ]);
        // 1 outranks 2 (see "Exit codes are a contract" in DECISIONS.md): the first
        // response already decided the endpoint, and the partial run only adds the
        // caveat — a CI job has to read this as "below the bar", not "could not decide".
        expect(code).toBe(EXIT_BELOW_FLOOR);
        const envelope = JSON.parse(readFileSync(join(dir, 'truncated.json'), 'utf8')) as ReportEnvelope;
        expect(envelope.verdict.incomplete).toBe(true);
        expect(envelope.verdict.criticalFailures).toContain('A-HTTP-STATUS');
    });
});
