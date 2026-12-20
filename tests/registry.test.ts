import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { EXIT_BELOW_FLOOR, EXIT_OK, main } from '../src/cli.js';
import { SCENARIOS } from '../src/constants.js';
import { allFixes } from '../src/fixes.js';
import type { ReportEnvelope } from '../src/types.js';
import { checkRegistryIntegrity } from '../src/validators/assert.js';
import { CHECK_REGISTRY, transportFailureId } from '../src/validators/registry.js';

/**
 * The registry is the contract behind docs/assertion-policy.md, so it is worth
 * testing as data: an id that a scenario emits without being declared, or a
 * declared id nothing can ever emit, is a documentation claim that has quietly
 * stopped being true.
 */

const REPO = process.cwd();

/**
 * Assertion ids have the shape `X-SOMETHING`; the group letter is A–E. `F-…`
 * ids are fixes (declared in fixes.ts), and a scenario may name one to attach a
 * hint to a failure, so they are deliberately out of scope here.
 */
const ID_TOKEN = /\b[A-E]-[A-Z0-9]+(?:-[A-Z0-9]+)*\b/g;

/**
 * Only two modules can put an id into a report: the scenarios (all groups) and
 * the verdict's self-check. Scanning anything wider would pick up fix ids
 * (`F-…`, declared in fixes.ts) and report them as undeclared assertions.
 */
const EMITTERS = ['scenarios.ts', 'verdict.ts'];

/** Run the CLI in-process with stdout/stderr silenced. */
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

function emittedIds(): Set<string> {
    const used = new Set<string>();
    for (const name of EMITTERS) {
        const text = readFileSync(join(REPO, 'src', name), 'utf8');
        for (const match of text.matchAll(ID_TOKEN)) used.add(match[0]);
    }
    /*
     * The synthetic transport path emits one id per scenario, derived from the
     * scenario letter rather than written out, so the scan above cannot see it.
     * They are added the way src/scenarios.ts produces them; without this the
     * four registered transport ids would look like declarations nothing emits.
     */
    for (const id of SCENARIOS) used.add(transportFailureId(id));
    return used;
}

describe('assertion registry', () => {
    it('keeps every entry self-describing and the documented critical split', () => {
        const entries = Object.entries(CHECK_REGISTRY);
        expect(entries).toHaveLength(65);
        const critical = entries.filter(([, entry]) => entry.level === 'critical');
        // docs/assertion-policy.md publishes this split; a drift here means the
        // published policy no longer describes the tool. The streaming
        // continuation id moved into the warning half in 0.1.7 (P2-2) after 0.1.5
        // had put it here; `B-CREATED-EVENT-MISSING` joined the critical half in 0.1.6.
        expect(critical).toHaveLength(32);
        expect(entries.length - critical.length).toBe(33);
        for (const [id, entry] of entries) {
            expect(id, id).toMatch(/^[A-F]-[A-Z0-9-]+$/);
            expect(entry.id, id).toBe(id);
            expect(entry.name.length, id).toBeGreaterThan(3);
            expect(entry.statement.length, id).toBeGreaterThan(20);
            expect(entry.expected.length, id).toBeGreaterThan(3);
            expect(entry.level, id).toMatch(/^(critical|warning)$/);
        }
    });

    it('declares every id its emitters use, and every id it declares is emitted', () => {
        const { unknown, unused } = checkRegistryIntegrity([...emittedIds()]);
        expect(unknown).toEqual([]);
        expect(unused).toEqual([]);
    });

    it('declares the synthetic transport id of every scenario', () => {
        /*
         * A scenario that never received a response reports one assertion
         * instead of its usual set, and those ids are derived from the scenario
         * letter — the one place a textual scan of the emitters cannot see them,
         * which is how four unregistered ids survived until a real endpoint
         * walked the branch.
         */
        for (const id of SCENARIOS) {
            const checkId = transportFailureId(id);
            expect(CHECK_REGISTRY[checkId], `${id} -> ${checkId}`).toBeDefined();
        }
    });

    it('points every fixId at a fix that exists', () => {
        const known = new Set(allFixes().map((fix) => fix.id));
        const dangling: string[] = [];
        for (const [id, entry] of Object.entries(CHECK_REGISTRY)) {
            if (entry.fixId && !known.has(entry.fixId)) dangling.push(`${id} -> ${entry.fixId}`);
        }
        expect(dangling).toEqual([]);
        // A fix nothing can trigger is as misleading as a dangling pointer.
        const triggered = new Set(Object.values(CHECK_REGISTRY).map((entry) => entry.fixId));
        const orphaned: string[] = [];
        for (const fix of allFixes()) {
            if (!triggered.has(fix.id) && fix.triggeredBy.length === 0) orphaned.push(fix.id);
        }
        expect(orphaned).toEqual([]);
    });

    it('never lets an undeclared id reach a real run', async () => {
        const modes = ['pass', 'fail-missing-events', 'fail-no-tools', 'fail-bad-stream', 'fail-http', 'fail-streaming-continuation'] as const;
        const seen = new Set<string>();
        for (const mode of modes) {
            const dir = mkdtempSync(join(tmpdir(), 'codex-compat-registry-'));
            try {
                const code = await runCli(['check', '--mock', mode, '--out', dir, '--format', 'json', '--quiet']);
                expect(code, mode).toBe(mode === 'pass' ? EXIT_OK : EXIT_BELOW_FLOOR);
                const envelope = JSON.parse(
                    readFileSync(join(dir, 'codex-compat-report.json'), 'utf8'),
                ) as ReportEnvelope;
                // The JSON document keeps one flat assertion list, and the
                // report layer derives the per-scenario groups from it.
                for (const assertion of envelope.assertions) seen.add(assertion.id);
                for (const scenario of envelope.scenarios) {
                    for (const leg of scenario.modes ?? []) {
                        for (const id of leg.assertionIds) seen.add(id);
                    }
                }
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        }
        expect(checkRegistryIntegrity([...seen]).unknown).toEqual([]);
        // The five mock modes together should reach most of the registry. The
        // remainder are shapes a healthy endpoint cannot be asked to produce
        // (a truncated stream, a lost call_id), which the mock fail modes and
        // these unit tests cover instead.
        expect(seen.size).toBeGreaterThan(40);
    });

    it('finds the fixture set clean and versioned', () => {
        const files = readdirSync(join(REPO, 'fixtures')).filter((name) => name.endsWith('.json'));
        expect(files).toContain('manifest.json');
        expect(files).toHaveLength(6);
        const manifest = JSON.parse(readFileSync(join(REPO, 'fixtures', 'manifest.json'), 'utf8')) as {
            'fixture-version': number;
            files: string[];
        };
        expect(manifest.files).toHaveLength(5);
        for (const name of manifest.files) {
            expect(files, name).toContain(name);
            const fixture = JSON.parse(readFileSync(join(REPO, 'fixtures', name), 'utf8')) as Record<string, unknown>;
            expect(fixture['fixture-version'], name).toBe(manifest['fixture-version']);
            expect(fixture['hand-crafted'], name).toBe(true);
            expect(fixture.recorded, name).toBe(false);
        }
    });
});
