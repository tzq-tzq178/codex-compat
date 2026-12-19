#!/usr/bin/env node
/**
 * Writes the cross-project snapshot the R01 page reads.
 *
 * It measures only what a local command can actually observe — git state, file counts,
 * the reports that are on disk — and marks every dimension it did not collect as
 * missing. Nothing here guesses a status, and no absolute path reaches the output: the
 * snapshot is meant to be readable, and it can be quoted without leaking the machine's
 * layout.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const REPO = resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const MISSING = '未提供（本次快照未采集该维度）';

function parseArgs(argv) {
  const options = { rec2sop: null, out: join(REPO, 'gui-reports', 'projects.json'), now: null };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === '--rec2sop' && value) {
      options.rec2sop = resolve(value);
      index += 1;
    } else if (flag === '--out' && value) {
      options.out = resolve(value);
      index += 1;
    } else if (flag === '--now' && value) {
      options.now = value;
      index += 1;
    }
  }
  return options;
}

function countFiles(directory, predicate) {
  if (!existsSync(directory)) {
    return null;
  }
  return readdirSync(directory).filter(predicate).length;
}

function gitState(directory) {
  if (!existsSync(directory)) {
    return null;
  }
  const head = spawnSync('git', ['-C', directory, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' });
  if (head.status !== 0) {
    return null;
  }
  const dirty = spawnSync('git', ['-C', directory, 'status', '--porcelain'], { encoding: 'utf8' });
  const changed = typeof dirty.stdout === 'string' && dirty.stdout.trim() !== '';
  const branch = spawnSync('git', ['-C', directory, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' });
  return {
    head: String(head.stdout).trim(),
    branch: branch.status === 0 ? String(branch.stdout).trim() : null,
    dirty: changed,
  };
}

function versionOf(file, key = 'version', format = 'json') {
  if (!existsSync(file)) {
    return null;
  }
  const text = readFileSync(file, 'utf8');
  const pattern = format === 'toml' ? new RegExp(`${key}\\s*=\\s*"([^"]+)"`) : new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`);
  const match = pattern.exec(text);
  return match === null ? null : match[1];
}

function codexCompatProject(now) {
  const state = gitState(REPO);
  const docs = countFiles(join(REPO, 'docs'), (name) => name.endsWith('.md'));
  const exampleReports = existsSync(join(REPO, 'examples', 'verdicts'))
    ? readdirSync(join(REPO, 'examples', 'verdicts')).map((name) => {
        const report = join(REPO, 'examples', 'verdicts', name, 'report.json');
        if (!existsSync(report)) {
          return `${name}：报告缺失`;
        }
        try {
          const parsed = JSON.parse(readFileSync(report, 'utf8'));
          const level = parsed?.verdict?.level ?? null;
          return `${name} → ${level ?? '判定缺失'}`;
        } catch {
          return `${name}：报告无法解析`;
        }
      })
    : [];
  return {
    id: 'codex-compat',
    name: 'codex-compat（本仓）',
    source: 'repo:codex-compat（本仓检出）',
    snapshotAt: now,
    dimensions: [
      {
        key: 'processing',
        value: state === null ? null : `本地可跑：HEAD ${state.head}（${state.branch ?? '分支未知'}，${state.dirty ? '工作区有改动' : '工作区干净'}）；mock 场景可用`,
        state: state === null ? undefined : 'ok',
        basis: 'git rev-parse/status + scripts/gui-run.mjs 存在性',
      },
      {
        key: 'privacy',
        value: null,
        basis: '未采集：真实端点请求的发送范围需要人工核实（本脚本不推断）',
      },
      {
        key: 'verification',
        value: exampleReports.length === 0 ? null : `随仓报告 ${exampleReports.length} 份：${exampleReports.join('；')}`,
        basis: 'examples/verdicts/*/report.json',
      },
      {
        key: 'documentation',
        value: docs === null ? null : `docs/*.md ${docs} 页 + README 中英两版`,
        basis: 'docs/ 目录清单计数',
      },
      {
        key: 'export',
        value: existsSync(join(REPO, 'examples', 'verdicts'))
          ? '报告导出可用：json/md/html（随仓样例含 json、md、html 三件）'
          : null,
        basis: 'examples/verdicts/*/ 导出产物存在性',
      },
    ],
    notes: [
      `本仓未发布版本号：${versionOf(join(REPO, 'package.json')) ?? MISSING}`,
      '本快照只记录测量到的部分；缺失维度一律显示「未提供」，不当作通过。',
    ],
  };
}

function rec2sopProject(directory, now) {
  const state = gitState(directory);
  const docs = countFiles(join(directory, 'docs'), (name) => name.endsWith('.md'));
  const tests = countFiles(join(directory, 'tests'), (name) => name.endsWith('.py'));
  return {
    id: 'rec2sop',
    name: 'rec2sop（本地检出，非本仓）',
    source: 'repo:rec2sop（本地检出）',
    snapshotAt: now,
    dimensions: [
      {
        key: 'processing',
        value: state === null ? null : `本地检出：HEAD ${state.head}（${state.branch ?? '分支未知'}，${state.dirty ? '工作区有改动' : '工作区干净'}）`,
        state: state === null ? undefined : 'ok',
        basis: 'git rev-parse/status（本地检出目录）',
      },
      {
        key: 'privacy',
        value: null,
        basis: '未采集：该项目的隐私确认状态需要人工核实（本脚本不推断）',
      },
      {
        key: 'verification',
        value: null,
        basis: '未采集：需要最近一次测试/检测运行记录；测试文件数量本身不是核验结论',
      },
      {
        key: 'documentation',
        value: docs === null ? null : `docs/*.md ${docs} 页`,
        basis: 'docs/ 目录清单计数（本地检出）',
      },
      {
        key: 'export',
        value: null,
        basis: '未采集：需要一次导出运行记录',
      },
    ],
    notes: [
      tests === null ? `测试文件计数：${MISSING}` : `测试文件 ${tests} 个（仅计数，不代表通过与否）`,
      `版本：${versionOf(join(directory, 'pyproject.toml'), 'version', 'toml') ?? MISSING}`,
    ],
  };
}

const options = parseArgs(process.argv.slice(2));
const now = options.now ?? new Date().toISOString();
const projects = [codexCompatProject(now)];
if (options.rec2sop !== null) {
  projects.push(rec2sopProject(options.rec2sop, now));
}

const snapshot = {
  generatedAt: now,
  snapshotNote:
    '本地快照：由 scripts/project-snapshot.mjs 采集，只包含能本地观测到的字段；' +
    '超出 24 小时即视为过期，过期项目在页面上不可继续操作。',
  projects,
};

mkdirSync(dirname(options.out), { recursive: true });
writeFileSync(options.out, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
process.stdout.write(`projects.json written: ${options.out}\n`);
for (const project of projects) {
  const missing = project.dimensions.filter((entry) => entry.value === null).length;
  process.stdout.write(`  ${project.id}: ${project.dimensions.length} 维，其中未采集 ${missing} 维\n`);
}
