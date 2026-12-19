#!/usr/bin/env node
/*
 * GUI build — stage 1 (D03).
 *
 * WHY a build script instead of hand-written output: the page has to be reproducible
 * from `src/gui/**`, it must embed the fixed sample bytes with their hashes, and it
 * must refuse to ship a secret. Those three guarantees are cheap in a script and
 * impossible to keep honest by hand.
 *
 * What it produces (all under `gui/`, none of which is part of the npm tarball):
 *   gui/d03/index.html          template + inlined CSS + inlined bundle + samples
 *   gui/d03/d03.js              the browser bundle (esbuild, from src/gui/d03/main.ts)
 *   gui/d03/samples/*           byte-identical copies of the sample reports
 *   gui/d03/manifest.json       per-sample origin, path, sha256 and byte size
 *
 * The page opens from file:// and makes no network request: the sample bytes are
 * embedded, so the reviewer sees exactly the archived bytes.
 *
 * Usage: node scripts/build-gui.mjs        (npm run build:gui)
 */

import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT_DIR = join(ROOT, 'gui', 'd03');
const SAMPLES_DIR = join(OUT_DIR, 'samples');

/** The fixed sample set: two in-repo examples, two real gateway reports, three异常态. */
const SAMPLES = [
  {
    key: 'example-pass',
    label: '示例 · 内置假端点全部通过（mock）',
    note: '仓库自带示例：mock 全通过。即使全通过，页面也把"模拟来源"写在最上面。',
    source: join(ROOT, 'examples', 'verdicts', 'pass', 'report.json'),
    file: 'example-pass.report.json',
  },
  {
    key: 'example-fail-no-tools',
    label: '示例 · 工具调用缺失（mock，NOT-READY）',
    note: '仓库自带示例：工具调用缺失导致 NOT-READY，用来核对失败五段与证据上限。',
    source: join(ROOT, 'examples', 'verdicts', 'fail-no-tools', 'report.json'),
    file: 'example-fail-no-tools.report.json',
  },
  {
    key: 'real-callbox',
    label: '真实网关 · AI Callbox（0.1.6 判定 RESPONSES-COMPATIBLE）',
    note: '真实网关正样本（端点在报告生成阶段已脱敏）。页面应显示"真实来源"且不出现"模拟"标识。',
    source: join(ROOT, 'src', 'gui', 'd03', 'samples', 'real-callbox.report.json'),
    origin:
      '外部原始报告：AI Callbox 正样本（2026-12-19）；仓库内归档 src/gui/d03/samples/real-callbox.report.json',
    file: 'real-callbox.report.json',
  },
  {
    key: 'real-apiyi',
    label: '真实网关 · API易（0.1.6 复测，判定 RESPONSES-COMPATIBLE）',
    note: '真实网关复测样本：判定与 Callbox 相同，证据细节不同，用来核对页面不依赖单一样本。',
    source: join(ROOT, 'src', 'gui', 'd03', 'samples', 'real-apiyi.report.json'),
    origin:
      '外部原始报告：API易 0.1.6 复测样本（2026-12-19）；仓库内归档 src/gui/d03/samples/real-apiyi.report.json',
    file: 'real-apiyi.report.json',
  },
  {
    key: 'malformed-empty',
    label: '异常态 · 空文件',
    note: '异常态夹具：0 字节文件。页面必须显示"文件为空"，而不是空白页或崩溃。',
    source: join(ROOT, 'src', 'gui', 'd03', 'fixtures', 'empty.json'),
    file: 'malformed-empty.json',
  },
  {
    key: 'malformed-junk',
    label: '异常态 · 非法 JSON',
    note: '异常态夹具：不是 JSON 的文本。页面必须显示"无法解析"并保留解析器给出的原因。',
    source: join(ROOT, 'src', 'gui', 'd03', 'fixtures', 'junk.json'),
    file: 'malformed-junk.json',
  },
  {
    key: 'malformed-wrong-shape',
    label: '异常态 · 合法 JSON 但不是报告',
    note: '异常态夹具：合法 JSON、却没有 verdict/assertions。页面必须显示"不是报告"并列出顶层字段。',
    source: join(ROOT, 'src', 'gui', 'd03', 'fixtures', 'wrong-shape.json'),
    file: 'malformed-wrong-shape.json',
  },
];

const SECRET_PATTERNS = [
  { name: 'npm token', re: /npm_[A-Za-z0-9]{8,}/ },
  { name: 'openai-style key', re: /sk-[A-Za-z0-9]{12,}/ },
  { name: 'google api key', re: /AIza[A-Za-z0-9_-]{20,}/ },
  { name: 'aws key id', re: /AKIA[A-Za-z0-9]{12,}/ },
  { name: 'private key block', re: /BEGIN [A-Z ]*PRIVATE KEY/ },
  { name: 'bearer token', re: /Bearer\s+[A-Za-z0-9._-]{16,}/ },
  { name: 'tencent secret', re: /TENCENT[A-Z_]*\s*[:=]\s*["']?[A-Za-z0-9+/]{16,}/ },
];

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

/**
 * Provenance is published verbatim in `gui/d03/manifest.json`, so it must never be an
 * absolute path: the operator's home directory does not belong in a committed file. An
 * entry that names its own origin (one whose bytes came from outside the repository) keeps
 * that text; everything else is recorded as a repository-relative path.
 */
function sampleOrigin(sample) {
  if (typeof sample.origin === 'string') return sample.origin;
  const absolute = resolve(sample.source);
  if (!absolute.startsWith(ROOT)) throw new Error(`${sample.key}: origin must be given for a source outside the repository`);
  return relative(ROOT, absolute).split('\\').join('/');
}

function readSample(sample) {
  const buffer = readFileSync(sample.source);
  return {
    ...sample,
    buffer,
    raw: buffer.toString('utf8'),
    sha256: sha256(buffer),
    bytes: buffer.byteLength,
  };
}

function scanForSecrets(samples) {
  const hits = [];
  for (const sample of samples) {
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.re.test(sample.raw)) hits.push(`${sample.key}: ${pattern.name}`);
    }
  }
  if (hits.length > 0) {
    throw new Error(`refusing to embed samples that look like they carry secrets: ${hits.join('; ')}`);
  }
}

/** Bundle the page entry point for the browser. esbuild ships with tsup, so it is local. */
async function bundleMain() {
  const esbuild = await import('esbuild');
  const result = await esbuild.build({
    entryPoints: [join(ROOT, 'src', 'gui', 'd03', 'main.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    write: false,
    logLevel: 'silent',
  });
  const file = result.outputFiles[0];
  if (file === undefined) throw new Error('esbuild produced no output');
  return file.text;
}

function fillTemplate(template, parts) {
  return template
    .replace('/*{{CSS}}*/', () => parts.css)
    .replace('/*{{SAMPLES}}*/', () => parts.samplesJson)
    .replace('/*{{JS}}*/', () => parts.js)
    .replace('<!--{{BODY}}-->', () => parts.body);
}

/**
 * Bake the default sample's body into the page. WHY: the first thing a reviewer does is
 * open the file, and content that only appears once JavaScript runs looks blank to anyone
 * whose browser has scripting disabled, to a text-mode reader and to most crawlers. "An
 * exception state must never be a blank page" is the rule; the blank page is the easiest
 * accident. The renderer is TypeScript, so it is bundled to a temporary ES module and
 * imported here rather than duplicated into this script.
 */
async function renderStaticBody(sample, manifest) {
  const esbuild = await import('esbuild');
  const dir = mkdtempSync(join(tmpdir(), 'codex-compat-gui-'));
  try {
    const entry = join(dir, 'entry.ts');
    const out = join(dir, 'render.mjs');
    writeFileSync(
      entry,
      [
        `export { renderD03Page } from ${JSON.stringify(join(ROOT, 'src', 'gui', 'd03', 'render.ts'))};`,
        `export { buildD03View } from ${JSON.stringify(join(ROOT, 'src', 'gui', 'd03-view.ts'))};`,
        '',
      ].join('\n'),
      'utf8',
    );
    await esbuild.build({
      entryPoints: [entry],
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: ['node20'],
      outfile: out,
      logLevel: 'silent',
    });
    const api = await import(pathToFileURL(out).href);
    return api.renderD03Page(api.buildD03View(sample.raw), manifest);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function build() {
  const samples = SAMPLES.map(readSample);
  scanForSecrets(samples);

  const css = ['tokens.css', 'components.css']
    .map((name) => readFileSync(join(ROOT, 'src', 'gui', 'shared', name), 'utf8'))
    .join('\n');

  const js = await bundleMain();

  mkdirSync(SAMPLES_DIR, { recursive: true });
  const embedded = {};
  const manifestEntries = [];
  for (const sample of samples) {
    const target = join(SAMPLES_DIR, sample.file);
    if (resolve(sample.source) !== resolve(target)) copyFileSync(sample.source, target);
    const copyHash = sha256(readFileSync(target));
    if (copyHash !== sample.sha256) {
      throw new Error(`copy of ${sample.key} does not match its source bytes`);
    }
    const repoPath = `gui/d03/samples/${sample.file}`;
    embedded[sample.key] = {
      label: sample.label,
      note: sample.note,
      path: repoPath,
      origin: sampleOrigin(sample),
      sha256: sample.sha256,
      raw: sample.raw,
    };
    manifestEntries.push({
      key: sample.key,
      label: sample.label,
      file: repoPath,
      origin: sampleOrigin(sample),
      sha256: sample.sha256,
      bytes: sample.bytes,
    });
  }

  const bundle = {
    initial: 'example-pass',
    samples: embedded,
    manifest: {
      generatedAt: new Date().toISOString(),
      samples: Object.fromEntries(manifestEntries.map((e) => [e.key, { path: e.file, sha256: e.sha256 }])),
    },
  };
  const samplesJson = JSON.stringify(bundle).replace(/</g, '\\u003c');

  const template = readFileSync(join(ROOT, 'src', 'gui', 'd03', 'index.html'), 'utf8');
  const initial = samples.find((s) => s.key === bundle.initial) ?? samples[0];
  if (initial === undefined) throw new Error('no sample to bake into the page');
  const staticBody = await renderStaticBody(initial, { samples: bundle.manifest.samples, active: bundle.initial });
  const html = fillTemplate(template, {
    css,
    js,
    samplesJson,
    body: `${staticBody}<noscript class="note">此页需要启用 JavaScript 才能切换样本；上面显示的是构建时烘入的默认样本 <code>${bundle.initial}</code>。报告原文见 gui/d03/samples/ 与构建清单。</noscript>`,
  });

  writeFileSync(join(OUT_DIR, 'd03.js'), js, 'utf8');
  writeFileSync(join(OUT_DIR, 'index.html'), html, 'utf8');
  writeFileSync(
    join(OUT_DIR, 'manifest.json'),
    JSON.stringify(
      {
        generatedAt: bundle.manifest.generatedAt,
        generator: 'scripts/build-gui.mjs',
        page: 'gui/d03/index.html',
        bundle: 'gui/d03/d03.js',
        samples: manifestEntries,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  const rows = manifestEntries.map((e) => `${e.key.padEnd(24)} ${String(e.bytes).padStart(6)} B  ${e.sha256}`);
  process.stdout.write(
    [
      `gui build ok -> ${OUT_DIR}`,
      `  index.html ${html.length} bytes, d03.js ${js.length} bytes, css ${css.length} bytes, samples ${samples.length}`,
      ...rows.map((r) => `  ${r}`),
      '',
    ].join('\n'),
  );
}

build().catch((error) => {
  process.stderr.write(`gui build failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
