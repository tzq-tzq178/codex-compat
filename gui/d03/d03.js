"use strict";
(() => {
  // src/constants.ts
  var REPORT_SCHEMA_VERSION = "1.0";

  // src/gui/d03-view.ts
  var LADDER = [
    "NOT-READY",
    "RESPONSES-COMPATIBLE",
    "CODEX-SMOKE-TESTED",
    "CODEX-READY"
  ];
  var MISSING_TEXT = "\u672A\u63D0\u4F9B";
  function ladderIndex(level) {
    if (typeof level !== "string") return null;
    const index = LADDER.indexOf(level);
    return index === -1 ? null : index;
  }
  function field(value, source, format = (v) => String(v)) {
    if (value === null || value === void 0 || typeof value === "string" && value.trim() === "") {
      return { value: null, display: MISSING_TEXT, source: `${source}\uFF08\u62A5\u544A\u672A\u63D0\u4F9B\u8BE5\u5B57\u6BB5\uFF09`, missing: true };
    }
    return { value, display: format(value), source, missing: false };
  }
  var asRecord = (value) => typeof value === "object" && value !== null ? value : {};
  var asArray = (value) => Array.isArray(value) ? value : [];
  var asString = (value) => {
    if (typeof value === "string" && value.trim() !== "") return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    return null;
  };
  var asNumber = (value) => typeof value === "number" && Number.isFinite(value) ? value : null;
  var asBool = (value) => typeof value === "boolean" ? value : null;
  var text = (value) => asString(value) ?? MISSING_TEXT;
  var scenarioOf = (row) => text(row.scenario);
  var idOf = (row) => text(row.id);
  function toDetailRow(row, duplicateIds) {
    const id = idOf(row);
    return {
      scenario: scenarioOf(row),
      id,
      name: text(row.name),
      level: text(row.level),
      status: text(row.status),
      skipKind: asString(row.skipKind),
      httpStatus: asString(row.httpStatus) ?? MISSING_TEXT,
      duplicateId: duplicateIds.has(id),
      expected: text(row.expected),
      actual: text(row.actual),
      evidence: text(row.evidence)
    };
  }
  function sortRows(rows) {
    return [...rows].sort((a, b) => {
      const s = scenarioOf(a).localeCompare(scenarioOf(b));
      if (s !== 0) return s;
      return idOf(a).localeCompare(idOf(b));
    });
  }
  function describeCeilings(protocol, evidence) {
    const p = ladderIndex(protocol);
    const e = ladderIndex(evidence);
    let relation = "unknown";
    let explanation;
    if (p === null || e === null) {
      explanation = "\u62A5\u544A\u91CC\u7684 ceiling \u4E0D\u5728\u5224\u5B9A\u9636\u68AF\u4E0A\uFF0C\u65E0\u6CD5\u8BF4\u660E\u4E24\u8005\u5173\u7CFB\uFF1B\u672C\u9875\u4E0D\u63A8\u65AD\u6570\u503C\u5DEE\u3002";
    } else if (p === e) {
      relation = "equal";
      explanation = `\u534F\u8BAE\u4E0A\u9650\u4E0E\u8BC1\u636E\u4E0A\u9650\u540C\u4E3A\u7B2C ${p + 1} \u7EA7\uFF08${LADDER[p]}\uFF09\uFF1A\u672C\u6B21\u8FD0\u884C\u7684\u8BC1\u636E\u521A\u597D\u652F\u6301\u534F\u8BAE\u80FD\u529B\u6240\u80FD\u652F\u6301\u7684\u6700\u9AD8\u7B49\u7EA7\u3002`;
    } else if (e < p) {
      relation = "evidence-lower";
      explanation = `\u8BC1\u636E\u4E0A\u9650\u4F4E\u4E8E\u534F\u8BAE\u4E0A\u9650\uFF1A\u534F\u8BAE\u672C\u8EAB\u6700\u591A\u53EF\u652F\u6301 ${LADDER[p]}\uFF0C\u800C\u672C\u6B21\u8FD0\u884C\u7684\u8BC1\u636E\u53EA\u652F\u6301 ${LADDER[e]}\u3002\u4E24\u8005\u662F\u7B49\u7EA7\u5173\u7CFB\uFF0C\u4E0D\u505A\u6570\u503C\u76F8\u51CF\uFF1B\u7F3A\u7684\u662F\u8BC1\u636E\uFF0C\u4E0D\u662F\u534F\u8BAE\u80FD\u529B\u3002`;
    } else {
      relation = "evidence-higher";
      explanation = `\u8BC1\u636E\u4E0A\u9650\u9AD8\u4E8E\u534F\u8BAE\u4E0A\u9650\uFF08${LADDER[e]} > ${LADDER[p]}\uFF09\uFF1A\u8FD9\u662F\u62A5\u544A\u81EA\u8EAB\u7684\u7B49\u7EA7\u5173\u7CFB\uFF0C\u672C\u9875\u6309\u539F\u6837\u5448\u73B0\u5E76\u6807\u6CE8\uFF0C\u4E0D\u628A\u5B83\u5408\u5E76\u6210\u5355\u4E00\u7ED3\u8BBA\uFF0C\u4E5F\u4E0D\u63A8\u65AD\u539F\u56E0\u3002`;
    }
    return {
      protocol: field(asString(protocol), "verdict.protocolCeiling"),
      evidence: field(asString(evidence), "verdict.evidenceCeiling"),
      relation,
      explanation
    };
  }
  function buildD03ViewFromReport(input) {
    const report = asRecord(input);
    const v = asRecord(report.verdict);
    const tool = asRecord(report.tool);
    const endpoint = asRecord(report.endpoint);
    const scopeBlock = asRecord(report.scope);
    const countersBlock2 = asRecord(report.counters);
    const warnings = [];
    const rows = asArray(report.assertions).map(asRecord);
    const duplicateIds = /* @__PURE__ */ new Set();
    const seenIds = /* @__PURE__ */ new Map();
    for (const row of rows) {
      const id = idOf(row);
      if (id === MISSING_TEXT) continue;
      const seen = (seenIds.get(id) ?? 0) + 1;
      seenIds.set(id, seen);
      if (seen > 1) duplicateIds.add(id);
    }
    for (const id of duplicateIds) {
      warnings.push(`\u68C0\u67E5\u9879 ${id} \u5728\u540C\u4E00\u4EFD\u62A5\u544A\u91CC\u51FA\u73B0\u591A\u884C\uFF1A\u672C\u9875\u6309\u884C\u8BA1\u6570\u5E76\u9010\u884C\u6807\u6CE8\uFF0C\u53E6\u8BB0\u53BB\u91CD\u540E\u7684\u68C0\u67E5\u9879\u6761\u6570\u3002`);
    }
    const schemaVersion = asString(report.schemaVersion);
    if (schemaVersion !== null && schemaVersion !== REPORT_SCHEMA_VERSION) {
      warnings.push(
        `\u62A5\u544A schemaVersion=${schemaVersion}\uFF0C\u672C\u9875\u6309 ${REPORT_SCHEMA_VERSION} \u7684\u5B57\u6BB5\u53E3\u5F84\u89E3\u8BFB\uFF1A\u5B57\u6BB5\u53EF\u80FD\u5DF2\u53D8\u5316\u3002`
      );
    }
    if (rows.length === 0) {
      warnings.push('\u62A5\u544A\u91CC\u6CA1\u6709\u4EFB\u4F55\u65AD\u8A00\u884C\uFF08assertions \u4E3A\u7A7A\uFF09\uFF1A\u672C\u9875\u4E0D\u628A\u5B83\u5F53\u4F5C"\u5168\u90E8\u901A\u8FC7"\u3002');
    }
    const mode = asString(report.mode);
    const sourceRaw = asString(v.source);
    const mock = mode === "mock" || sourceRaw === "mock";
    let sourceLabel;
    if (mock) sourceLabel = "\u6A21\u62DF\u6765\u6E90\uFF1A\u5185\u7F6E\u5047\u7AEF\u70B9\u3002\u5B83\u662F\u68C0\u67E5\u5668\u4E0E\u81EA\u5E26\u6837\u672C\u7684\u4E00\u81F4\uFF0C\u4E0D\u662F\u5173\u4E8E\u771F\u5B9E\u7F51\u5173\u7684\u8BC1\u636E\u3002";
    else if (sourceRaw === "live")
      sourceLabel = "\u771F\u5B9E\u6765\u6E90\uFF1A\u672C\u6B21\u8FD0\u884C\u786E\u5B9E\u5411\u62A5\u544A\u6240\u5217\u7AEF\u70B9\u53D1\u9001\u4E86\u771F\u5B9E\u8BF7\u6C42\u3002";
    else sourceLabel = "\u6765\u6E90\u672A\u786E\u8BA4\uFF1A\u62A5\u544A\u6CA1\u6709\u7ED9\u51FA\u53EF\u8BC6\u522B\u7684\u6765\u6E90\u5B57\u6BB5\uFF0C\u672C\u9875\u4E0D\u628A\u5B83\u5F53\u4F5C\u771F\u5B9E\u9A8C\u8BC1\u3002";
    const realCliTested = asBool(v.realCliTested);
    const cliVerified = asBool(v.cliVerified);
    const cliLevel = asString(v.cliLevel);
    const criticalUnverified = asNumber(v.criticalUnverified);
    const criticalNotApplicable = asNumber(v.criticalNotApplicable);
    const criticalUnrecorded = asNumber(v.criticalUnrecorded);
    const unrecordedIds = asArray(v.unrecordedIds).map((item) => text(item)).filter((item) => item !== MISSING_TEXT);
    const scopeRaw = asString(v.scope);
    const incomplete = asBool(v.incomplete);
    const completenessNote = asString(v.completenessNote);
    const verdictLevel = asString(v.level);
    const levelText = verdictLevel ?? MISSING_TEXT;
    const boundaryBits = [];
    if (scopeRaw !== null && scopeRaw !== "complete") boundaryBits.push(`\u672C\u6B21\u8FD0\u884C\u8303\u56F4\uFF1A${scopeRaw}`);
    if (incomplete === true) boundaryBits.push("\u672C\u6B21\u8FD0\u884C\u4E0D\u5B8C\u6574\uFF08incomplete=true\uFF09");
    if (completenessNote !== null) boundaryBits.push(completenessNote);
    if (realCliTested !== true) boundaryBits.push("\u771F\u5B9E Codex CLI \u672A\u9A8C\u8BC1");
    const boundary = boundaryBits.length > 0 ? boundaryBits.join("\uFF1B") : null;
    const ceilings = describeCeilings(v.protocolCeiling, v.evidenceCeiling);
    const passed = countStatus(rows, "pass");
    const warned = countStatus(rows, "warn");
    const failed = countStatus(rows, "fail");
    const skipped = countStatus(rows, "skip");
    const skippedUnverified = rows.filter((row) => row.status === "skip" && row.skipKind === "unverified").length;
    const skippedNotApplicable = rows.filter((row) => row.status === "skip" && row.skipKind !== "unverified").length;
    const distinctIds = rows.length > 0 ? new Set(rows.map((row) => idOf(row))).size : null;
    const notTested = asArray(scopeBlock.notTested).map((item) => text(item)).filter((item) => item !== MISSING_TEXT);
    const testedEntries = asArray(scopeBlock.tested).map((item) => text(item));
    const unverifiedRows = sortRows(rows.filter((row) => row.status === "skip" && row.skipKind === "unverified")).map(
      (row) => toDetailRow(row, duplicateIds)
    );
    const fixes = asArray(report.fixes).map((entry) => {
      const fx = asRecord(entry);
      return {
        id: text(fx.id),
        title: text(fx.title),
        action: text(fx.action),
        confidence: text(fx.confidence),
        triggeredBy: asArray(fx.triggeredBy).map((item) => text(item)),
        appliesTo: asArray(fx.appliesTo).map((item) => text(item))
      };
    });
    const fixById = new Map(fixes.map((fx) => [fx.id, fx]));
    const failures = sortRows(rows.filter((row) => row.status === "fail" || row.status === "warn")).map(
      (row) => {
        const detail = toDetailRow(row, duplicateIds);
        const fixId = asString(row.fixId);
        const fix = fixId === null ? void 0 : fixById.get(fixId);
        return {
          scenario: detail.scenario,
          id: detail.id,
          level: detail.level,
          status: detail.status,
          expected: detail.expected,
          actual: detail.actual,
          cause: detail.evidence === MISSING_TEXT ? "\u539F\u56E0\u672A\u786E\u5B9A\uFF1A\u62A5\u544A\u6CA1\u6709\u7ED9\u51FA\u53EF\u4EE5\u6838\u5BF9\u7684\u4F9D\u636E\u3002" : detail.evidence,
          impact: fix ? `${fix.title}\uFF08\u7F6E\u4FE1\u5EA6\uFF1A${fix.confidence}\uFF09` : "\u5F71\u54CD\u672A\u63D0\u4F9B\uFF1A\u62A5\u544A\u6CA1\u6709\u5BF9\u5E94\u7684\u5904\u7F6E\u6761\u76EE\u3002",
          remediation: fix ? fix.action : "\u590D\u73B0\u5EFA\u8BAE\u672A\u63D0\u4F9B\uFF1A\u62A5\u544A\u6CA1\u6709\u5BF9\u5E94\u7684\u5904\u7F6E\u6761\u76EE\u3002"
        };
      }
    );
    const scenarioIds = new Set(rows.map(scenarioOf));
    for (const entry of testedEntries) {
      const id = entry.trim().charAt(0);
      if (id !== "") scenarioIds.add(id);
    }
    const scenarios = [...scenarioIds].filter((id) => id !== MISSING_TEXT && id !== "").sort().map((id) => ({
      id,
      title: scenarioTitle(id, testedEntries),
      rows: sortRows(rows.filter((row) => scenarioOf(row) === id)).map((row) => toDetailRow(row, duplicateIds))
    }));
    const unverifiedBits = [];
    unverifiedBits.push(
      criticalUnverified === null ? "\u5173\u952E\u9879\u672A\u9A8C\u8BC1\u6570\uFF1A\u672A\u63D0\u4F9B" : `\u5173\u952E\u9879\u672A\u9A8C\u8BC1\u6570\uFF1A${criticalUnverified}`
    );
    if (criticalUnrecorded !== null && criticalUnrecorded > 0) {
      unverifiedBits.push(`\u5173\u952E\u9879\u65E0\u8BB0\u5F55\u6570\uFF1A${criticalUnrecorded}`);
    }
    if (unrecordedIds.length > 0) unverifiedBits.push(`\u65E0\u8BB0\u5F55\u7684\u58F0\u660E\u68C0\u67E5\u9879\uFF1A${unrecordedIds.join("\u3001")}`);
    if (criticalNotApplicable !== null && criticalNotApplicable > 0) {
      unverifiedBits.push(`\u5173\u952E\u9879\u4E0D\u9002\u7528\u6570\uFF1A${criticalNotApplicable}\uFF08\u4E0D\u9002\u7528\u4E0D\u7B49\u4E8E\u5DF2\u9A8C\u8BC1\uFF09`);
    }
    if (realCliTested === null) unverifiedBits.push("\u771F\u5B9E Codex CLI\uFF1A\u62A5\u544A\u672A\u63D0\u4F9B\u8BE5\u5B57\u6BB5");
    else if (realCliTested === false) unverifiedBits.push("\u771F\u5B9E Codex CLI\uFF1A\u672A\u9A8C\u8BC1");
    if (cliLevel === null && realCliTested === true) unverifiedBits.push("cliLevel\uFF1A\u62A5\u544A\u672A\u63D0\u4F9B");
    if (cliVerified === false) unverifiedBits.push("cliVerified=false\uFF1A\u6CA1\u6709\u771F\u5B9E CLI \u4F1A\u8BDD\u4F5C\u4E3A\u8BC1\u636E");
    const questions = [
      {
        question: "\u8FD9\u6B21\u5F97\u51FA\u4E86\u4EC0\u4E48\u7ED3\u8BBA\uFF1F",
        answer: mock ? `\u6A21\u62DF\u8FD0\u884C\u7684\u5224\u5B9A\uFF1A${levelText}\uFF08\u6A21\u62DF\u8BC1\u636E\u7684\u7ED3\u8BBA\uFF0C\u4E0D\u662F\u771F\u5B9E\u7F51\u5173\u7684\u7ED3\u8BBA\uFF09` : `\u5224\u5B9A\uFF1A${levelText}\uFF08\u539F\u6837\u5F15\u7528 verdict.level\uFF0C\u672C\u9875\u4E0D\u91CD\u65B0\u8BA1\u7B97\uFF09`,
        source: mock ? "verdict.level / mode" : "verdict.level",
        boundary
      },
      {
        question: "\u8FD9\u4E2A\u7ED3\u8BBA\u57FA\u4E8E\u4EC0\u4E48\u8BC1\u636E\uFF1F",
        answer: sourceLabel,
        source: "verdict.source / mode / tool.version",
        boundary: asString(endpoint.display) !== null ? `\u7AEF\u70B9\uFF08\u62A5\u544A\u539F\u6587\uFF0C\u5DF2\u8131\u654F\uFF09\uFF1A${text(endpoint.display)}\uFF1B\u5206\u7C7B\uFF1A${text(endpoint.class)}\uFF08\u5B57\u9762\u5206\u7C7B\uFF0C\u4E0D\u662F DNS \u89E3\u6790\u7ED3\u679C\uFF09` : null
      },
      {
        question: "\u7ED3\u8BBA\u6700\u591A\u80FD\u8BF4\u660E\u4EC0\u4E48\uFF1F",
        answer: ceilings.explanation,
        source: "verdict.protocolCeiling / verdict.evidenceCeiling",
        boundary: '\u672C\u9875\u4E0D\u4F7F\u7528"\u517C\u5BB9\u6027\u68C0\u6D4B\u901A\u8FC7"\u4F5C\u4E3A\u65E0\u6761\u4EF6\u603B\u6807\u9898\uFF1A\u6807\u9898\u4E0E\u5FBD\u7AE0\u90FD\u5E26\u7B49\u7EA7\u4E0E\u6765\u6E90\u3002'
      },
      {
        question: "\u8FD8\u6709\u4EC0\u4E48\u6CA1\u6709\u9A8C\u8BC1\uFF1F",
        answer: unverifiedBits.join("\uFF1B"),
        source: "verdict.criticalUnverified / criticalUnrecorded / criticalNotApplicable / realCliTested / cliVerified",
        boundary: notTested.length > 0 ? `\u672A\u6D4B\u8BD5\u6E05\u5355\uFF08${notTested.length} \u6761\uFF0C\u4E0E skipped \u5206\u5F00\u5448\u73B0\uFF09\uFF1A${notTested.slice(0, 3).join("\uFF1B")}${notTested.length > 3 ? " \u2026" : ""}` : "\u672C\u6B21\u8FD0\u884C\u6CA1\u6709\u7ED9\u51FA\u672A\u6D4B\u8BD5\u6E05\u5355\uFF08scope.notTested \u4E3A\u7A7A\u6216\u7F3A\u5931\uFF09\u3002"
      }
    ];
    const warningsExtra = [];
    if (Object.keys(countersBlock2).length === 0) warningsExtra.push('counters \u6574\u5757\u7F3A\u5931\uFF1A\u8BF7\u6C42\u8BA1\u6570\u663E\u793A"\u672A\u63D0\u4F9B"\uFF0C\u4E0D\u663E\u793A 0\u3002');
    if (schemaVersion === null) warningsExtra.push("schemaVersion \u7F3A\u5931\uFF1A\u65E0\u6CD5\u6838\u5BF9\u62A5\u544A\u5B57\u6BB5\u53E3\u5F84\u3002");
    if (asString(report.generatedAt) === null) warningsExtra.push("generatedAt \u7F3A\u5931\u3002");
    return {
      ok: true,
      error: null,
      warnings: [...warnings, ...warningsExtra],
      identity: {
        tool: field(asString(tool.name), "tool.name"),
        version: field(asString(tool.version), "tool.version"),
        generatedAt: field(asString(report.generatedAt), "generatedAt"),
        schemaVersion: field(schemaVersion, "schemaVersion"),
        mode: field(mode, "mode"),
        endpointDisplay: field(asString(endpoint.display), "endpoint.display"),
        endpointClass: field(asString(endpoint.class), "endpoint.class")
      },
      sourceLabel,
      mock,
      questions,
      verdict: {
        level: field(verdictLevel, "verdict.level"),
        levelLabel: mock ? `${levelText}\uFF08\u6A21\u62DF\uFF09` : levelText,
        scope: field(scopeRaw, "verdict.scope"),
        incomplete: field(incomplete, "verdict.incomplete"),
        completenessNote: field(completenessNote, "verdict.completenessNote"),
        realCliTested: field(realCliTested, "verdict.realCliTested"),
        cliVerified: field(cliVerified, "verdict.cliVerified"),
        cliLevel: field(cliLevel, "verdict.cliLevel")
      },
      ceilings,
      counts: {
        passed,
        warned,
        failed,
        skipped,
        skippedNotApplicable: rows.length > 0 ? skippedNotApplicable : null,
        skippedUnverified: rows.length > 0 ? skippedUnverified : null,
        totalRows: rows.length > 0 ? rows.length : null,
        distinctIds,
        duplicateIdRows: field(asNumber(v.duplicateIdRows), "verdict.duplicateIdRows"),
        note: rows.length === 0 ? '\u62A5\u544A\u6CA1\u6709\u65AD\u8A00\u884C\uFF1A\u56DB\u7C7B\u8BA1\u6570\u4E00\u5F8B\u663E\u793A"\u672A\u63D0\u4F9B"\u3002' : `\u6309\u65AD\u8A00\u884C\u81EA\u8EAB\u7684 status \u8BA1\u6570\uFF08pass/warn/fail/skip\uFF09\uFF1B\u540C\u4E00 id \u7684\u591A\u884C\u5206\u522B\u8BA1\u6570\uFF0C\u53BB\u91CD\u540E\u5171 ${distinctIds} \u6761\u68C0\u67E5\u9879\u3002`
      },
      notTested: { items: notTested, source: "scope.notTested" },
      unverified: {
        criticalUnverified: field(criticalUnverified, "verdict.criticalUnverified"),
        criticalUnrecorded: field(criticalUnrecorded, "verdict.criticalUnrecorded"),
        unrecordedIds,
        notApplicable: field(criticalNotApplicable, "verdict.criticalNotApplicable"),
        rows: unverifiedRows,
        summary: unverifiedBits.join("\uFF1B")
      },
      failures,
      scenarios,
      fixes,
      counters: {
        requests: field(asNumber(countersBlock2.requests), "counters.requests"),
        maxRequests: field(asNumber(countersBlock2.maxRequests), "counters.maxRequests"),
        timeouts: field(asNumber(countersBlock2.timeouts), "counters.timeouts"),
        skippedScenarios: field(asNumber(countersBlock2.skippedScenarios), "counters.skippedScenarios")
      }
    };
  }
  function countStatus(rows, status) {
    if (rows.length === 0) return null;
    return rows.filter((row) => row.status === status).length;
  }
  function scenarioTitle(id, entries) {
    const entry = entries.find((item) => item.trim().startsWith(id));
    if (entry === void 0) return `${id} \u573A\u666F\uFF08scope.tested \u672A\u63D0\u4F9B\u6807\u9898\uFF09`;
    const match = entry.match(/^[a-z]\s*[—–-]\s*(.+?)\s*(\(|$)/);
    return match === null ? entry : match[1] ?? entry;
  }
  function buildD03View(raw) {
    const broken = (kind, message, detail) => ({
      ...buildD03ViewFromReport({}),
      ok: false,
      error: { kind, message, detail },
      warnings: []
    });
    if (raw.trim() === "") return broken("empty", "\u6587\u4EF6\u662F\u7A7A\u7684\uFF1A\u6CA1\u6709\u53EF\u4EE5\u5C55\u793A\u7684\u62A5\u544A\u5185\u5BB9\u3002", null);
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return broken(
        "unreadable-json",
        "\u8FD9\u4E2A\u6587\u4EF6\u4E0D\u662F\u5408\u6CD5 JSON\uFF0C\u65E0\u6CD5\u4F5C\u4E3A\u62A5\u544A\u8BFB\u53D6\u3002",
        String(error instanceof Error ? error.message : error)
      );
    }
    if (typeof parsed !== "object" || parsed === null) {
      return broken("not-a-report", "\u8FD9\u662F\u4E00\u4E2A JSON \u503C\uFF0C\u4F46\u4E0D\u662F\u62A5\u544A\u5BF9\u8C61\u3002", null);
    }
    const report = asRecord(parsed);
    if (!("verdict" in report) && !("assertions" in report)) {
      return broken(
        "not-a-report",
        "\u8FD9\u4EFD JSON \u91CC\u65E2\u6CA1\u6709 verdict \u4E5F\u6CA1\u6709 assertions\uFF0C\u770B\u8D77\u6765\u4E0D\u662F codex-compat \u62A5\u544A\u3002",
        `\u9876\u5C42\u5B57\u6BB5\uFF1A${Object.keys(report).join("\u3001") || "\uFF08\u65E0\uFF09"}`
      );
    }
    return buildD03ViewFromReport(parsed);
  }

  // src/gui/shared/view-helpers.ts
  var MISSING_TEXT2 = "\u672A\u63D0\u4F9B";
  function esc(value) {
    return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function statusDisplay(status, skipKind) {
    const raw = typeof status === "string" ? status : "";
    if (raw === "pass") return { text: "\u901A\u8FC7", tone: "pass", glyph: "\u2713" };
    if (raw === "warn") return { text: "\u6CE8\u610F", tone: "warn", glyph: "!" };
    if (raw === "fail") return { text: "\u5931\u8D25", tone: "fail", glyph: "\u2715" };
    if (raw === "skip") {
      if (skipKind === "unverified") return { text: "\u8DF3\u8FC7 \xB7 \u672A\u9A8C\u8BC1", tone: "not-tested", glyph: "\u2026" };
      if (skipKind === null || skipKind === void 0 || skipKind === "not-applicable") {
        return { text: "\u8DF3\u8FC7 \xB7 \u4E0D\u9002\u7528", tone: "skip", glyph: "\u2013" };
      }
      return { text: `\u8DF3\u8FC7 \xB7 ${skipKind}`, tone: "skip", glyph: "\u2013" };
    }
    if (raw === "") return { text: MISSING_TEXT2, tone: "unknown", glyph: "?" };
    return { text: raw, tone: "unknown", glyph: "?" };
  }
  function scalar(value, options = {}) {
    if (value === null || value === void 0) {
      return `<span class="missing">${MISSING_TEXT2}</span>`;
    }
    const text2 = esc(value);
    return options.mono === true ? `<code>${text2}</code>` : text2;
  }
  function yesNo(value) {
    if (value === null || value === void 0) return `<span class="missing">${MISSING_TEXT2}</span>`;
    return value ? "\u662F" : "\u5426";
  }

  // src/gui/d03/render.ts
  var QUESTION_INDEX = ["\u2460", "\u2461", "\u2462", "\u2463"];
  function bannerFor(view) {
    if (view.error !== null) {
      const kindWord = view.error.kind === "empty" ? "\u6587\u4EF6\u4E3A\u7A7A" : view.error.kind === "unreadable-json" ? "\u65E0\u6CD5\u89E3\u6790" : "\u4E0D\u662F\u62A5\u544A";
      const detail = view.error.detail === null ? "" : `<span class="source-line">${esc(view.error.detail)}</span>`;
      return `<div class="banner error"><span class="glyph">\u2715</span><div><strong>${esc(kindWord)}\uFF1A</strong>${esc(
        view.error.message
      )}${detail}</div></div>`;
    }
    if (view.mock) {
      return `<div class="banner mock"><span class="glyph">\u6A21\u62DF</span><div>${esc(view.sourceLabel)}</div></div>`;
    }
    if (view.sourceLabel.startsWith("\u771F\u5B9E\u6765\u6E90")) {
      return `<div class="banner live"><span class="glyph">\u771F\u5B9E</span><div>${esc(view.sourceLabel)}</div></div>`;
    }
    return `<div class="banner unknown"><span class="glyph">?</span><div>${esc(view.sourceLabel)}</div></div>`;
  }
  function headerBlock(view, withSamplePicker) {
    const meta = [
      `${esc(view.identity.tool.display)} ${esc(view.identity.version.display)}`,
      `\u751F\u6210\u65F6\u95F4 ${esc(view.identity.generatedAt.display)}`,
      `schemaVersion ${esc(view.identity.schemaVersion.display)}`,
      `mode ${esc(view.identity.mode.display)}`
    ].join(" \xB7 ");
    const picker = withSamplePicker ? `  <label class="sample-picker">\u62A5\u544A\u6837\u672C
    <select id="sample-select"></select>
  </label>
` : "";
    return `<header class="header">
  <h1>codex-compat \u68C0\u6D4B\u7ED3\u679C\uFF08D03\uFF09</h1>
  <span class="meta">${meta}</span>
${picker}</header>`;
  }
  function verdictTitle(view) {
    const badges = [
      `<span class="badge">\u8303\u56F4\uFF1A${esc(view.verdict.scope.display)}</span>`,
      `<span class="badge">\u5B8C\u6574\u6027\uFF1A${view.verdict.incomplete.value === true ? "\u4E0D\u5B8C\u6574" : yesNo(view.verdict.incomplete.value)}</span>`,
      `<span class="badge">\u771F\u5B9E Codex CLI\uFF1A${yesNo(view.verdict.realCliTested.value)}</span>`
    ];
    if (view.verdict.cliVerified.value !== null) {
      badges.push(`<span class="badge">CLI \u4F1A\u8BDD\uFF1A${yesNo(view.verdict.cliVerified.value)}</span>`);
    }
    return `<div class="verdict-title">
  <h2>\u5224\u5B9A\uFF1A${esc(view.verdict.levelLabel)}</h2>
  ${badges.join("\n  ")}
</div>
<p class="verdict-sub">\u7B49\u7EA7\u539F\u6837\u5F15\u7528\u62A5\u544A\u5B57\u6BB5 <code>verdict.level</code>\uFF0C\u672C\u9875\u4E0D\u91CD\u65B0\u8BA1\u7B97\u3001\u4E0D\u63D0\u5347\u4E5F\u4E0D\u964D\u4F4E\u7ED3\u8BBA${view.verdict.completenessNote.missing ? "" : `\uFF1B\u62A5\u544A\u81EA\u8FF0\uFF1A${esc(view.verdict.completenessNote.display)}`}\u3002</p>`;
  }
  function questionsBlock(view) {
    return `<section class="q-grid">
${view.questions.map(
      (q, index) => `  <div class="q-card">
    <span class="q-index">${QUESTION_INDEX[index] ?? ""}</span>
    <span class="q-question">${esc(q.question)}</span>
    <div class="q-answer">${esc(q.answer)}</div>
    ${q.boundary === null ? "" : `<div class="q-boundary">${esc(q.boundary)}</div>`}
    <span class="q-source">\u6765\u6E90\uFF1A${esc(q.source)}</span>
  </div>`
    ).join("\n")}
</section>`;
  }
  function ceilingsBlock(view) {
    const rungs = (active) => ["NOT-READY", "RESPONSES-COMPATIBLE", "CODEX-SMOKE-TESTED", "CODEX-READY"].map((rung) => `<span class="rung${rung === active ? " active" : ""}">${esc(rung)}</span>`).join('<span class="arrow">\u2192</span>');
    const relationWord = {
      equal: "\u7B49\u7EA7\u76F8\u540C",
      "evidence-lower": "\u8BC1\u636E\u4E0A\u9650\u66F4\u4F4E",
      "evidence-higher": "\u8BC1\u636E\u4E0A\u9650\u66F4\u9AD8",
      unknown: "\u65E0\u6CD5\u6BD4\u8F83"
    };
    return `<section class="panel">
  <h3>\u7ED3\u8BBA\u7684\u4E0A\u9650\uFF1A\u534F\u8BAE\u80FD\u529B vs \u672C\u6B21\u8BC1\u636E</h3>
  <div class="ladder"><span class="rung">\u534F\u8BAE\u4E0A\u9650</span>${rungs(view.ceilings.protocol.value)}</div>
  <div class="ladder"><span class="rung">\u8BC1\u636E\u4E0A\u9650</span>${rungs(view.ceilings.evidence.value)}</div>
  <p><strong>${esc(relationWord[view.ceilings.relation])}</strong>\uFF1A${esc(view.ceilings.explanation)}</p>
  <p class="note">\u4E24\u4E2A ceiling \u662F\u9636\u68AF\u4E0A\u7684\u7B49\u7EA7\uFF0C\u672C\u9875\u4E0D\u505A\u6570\u503C\u76F8\u51CF\u3001\u4E0D\u7B97\u767E\u5206\u6BD4\u3001\u4E0D\u7ED9\u7EFC\u5408\u8BC4\u5206\u3002\u6765\u6E90\uFF1A<code>${esc(
      view.ceilings.protocol.source
    )}</code> / <code>${esc(view.ceilings.evidence.source)}</code>\u3002</p>
</section>`;
  }
  function countCell(label, value, tone, hint) {
    return `<div class="count ${value === null ? "missing" : tone}">
    <span class="k">${esc(label)}</span>
    <span class="v">${value === null ? MISSING_TEXT2 : value}</span>
    <span class="k">${esc(hint)}</span>
  </div>`;
  }
  function countsBlock(view) {
    const c = view.counts;
    return `<section class="panel">
  <h3>\u56DB\u7C7B\u8BA1\u6570\uFF08\u6309\u65AD\u8A00\u884C\u81EA\u8EAB\u7684 status\uFF09</h3>
  <div class="counts">
    ${countCell("\u901A\u8FC7 pass", c.passed, "pass", "\u2713")}
    ${countCell("\u6CE8\u610F warn", c.warned, "warn", "!")}
    ${countCell("\u5931\u8D25 fail", c.failed, "fail", "\u2715")}
    ${countCell("\u8DF3\u8FC7 skip", c.skipped, "skip", `\u4E0D\u9002\u7528 ${c.skippedNotApplicable ?? MISSING_TEXT2} / \u672A\u9A8C\u8BC1 ${c.skippedUnverified ?? MISSING_TEXT2}`)}
  </div>
  <p class="note">${esc(c.note)} \u540C\u4E00\u62A5\u544A\u5185\u91CD\u590D\u51FA\u73B0\u7684\u68C0\u67E5\u9879\u884C\u6570\uFF1A${scalar(c.duplicateIdRows.value, { mono: true })}\uFF08\u6765\u6E90 <code>${esc(
      c.duplicateIdRows.source
    )}</code>\uFF09\u3002</p>
</section>`;
  }
  function notTestedBlock(view) {
    if (view.notTested.items.length === 0) {
      return `<section class="panel not-tested">
  <h3>\u672A\u6D4B\u8BD5\u6E05\u5355\uFF08scope.notTested\uFF09</h3>
  <p class="note">\u62A5\u544A\u6CA1\u6709\u7ED9\u51FA\u672A\u6D4B\u8BD5\u6E05\u5355\uFF08<code>${esc(view.notTested.source)}</code> \u4E3A\u7A7A\u6216\u7F3A\u5931\uFF09\uFF1B\u672C\u9875\u4E0D\u628A\u5B83\u5F53\u6210"\u5168\u90E8\u5DF2\u6D4B"\u3002</p>
</section>`;
    }
    return `<section class="panel not-tested">
  <h3>\u672A\u6D4B\u8BD5\u6E05\u5355\uFF08${view.notTested.items.length} \u6761\uFF0C\u4E0E skipped \u5206\u5F00\u5448\u73B0\uFF09</h3>
  <ul class="list">
${view.notTested.items.map((item) => `    <li>${esc(item)}</li>`).join("\n")}
  </ul>
  <p class="note">\u6765\u6E90 <code>${esc(view.notTested.source)}</code>\u3002\u8FD9\u4E00\u680F\u4E0D\u662F\u7B2C\u4E94\u79CD\u8BA1\u6570\uFF0C\u4E5F\u4E0D\u7B49\u4E8E skipped\uFF1A\u5B83\u8BF4\u660E"\u672C\u6B21\u8FD0\u884C\u6839\u672C\u6CA1\u6709\u8986\u76D6\u8FD9\u4EF6\u4E8B"\u3002</p>
</section>`;
  }
  function unverifiedBlock(view) {
    const rows = view.unverified.rows;
    const table = rows.length === 0 ? `<p class="note">\u6CA1\u6709"\u8DF3\u8FC7 \xB7 \u672A\u9A8C\u8BC1"\u7684\u884C\u3002</p>` : `<table class="detail">
  <thead><tr><th>\u573A\u666F</th><th>\u68C0\u67E5\u9879</th><th>\u7B49\u7EA7</th><th>\u72B6\u6001</th><th>\u4F9D\u636E</th></tr></thead>
  <tbody>
${rows.map((row) => {
      const status = statusDisplay(row.status, row.skipKind);
      return `    <tr><td class="mono">${esc(row.scenario)}</td><td class="mono">${esc(row.id)}</td><td class="mono">${esc(
        row.level
      )}</td><td><span class="status-pill ${status.tone}">${status.glyph} ${esc(status.text)}</span></td><td>${esc(
        row.evidence
      )}</td></tr>`;
    }).join("\n")}
  </tbody>
</table>`;
    return `<section class="panel unverified">
  <h3>\u672A\u9A8C\u8BC1\u4E0E\u672A\u8BB0\u5F55</h3>
  <ul class="list">
    <li>\u5173\u952E\u9879\u672A\u9A8C\u8BC1\u6570\uFF1A${scalar(view.unverified.criticalUnverified.value)}\uFF08\u6765\u6E90 <code>${esc(
      view.unverified.criticalUnverified.source
    )}</code>\uFF09</li>
    <li>\u5173\u952E\u9879\u65E0\u8BB0\u5F55\u6570\uFF1A${scalar(view.unverified.criticalUnrecorded.value)}\uFF08\u6765\u6E90 <code>${esc(
      view.unverified.criticalUnrecorded.source
    )}</code>\uFF09</li>
    <li>\u5173\u952E\u9879\u4E0D\u9002\u7528\u6570\uFF1A${scalar(view.unverified.notApplicable.value)} \u2014\u2014 \u4E0D\u9002\u7528 \u2260 \u5DF2\u9A8C\u8BC1</li>
    ${view.unverified.unrecordedIds.length === 0 ? "<li>\u65E0\u8BB0\u5F55\u7684\u58F0\u660E\u68C0\u67E5\u9879\uFF1A\u65E0</li>" : `<li>\u65E0\u8BB0\u5F55\u7684\u58F0\u660E\u68C0\u67E5\u9879\uFF1A${esc(view.unverified.unrecordedIds.join("\u3001"))}</li>`}
  </ul>
  ${table}
</section>`;
  }
  function failureBlock(failure) {
    const status = statusDisplay(failure.status);
    const part = (label, value, unknown) => `      <div class="part${unknown ? " unknown" : ""}"><span class="k">${esc(label)}</span>${esc(value)}</div>`;
    return `  <article class="failure ${status.tone}">
    <div class="head">
      <span class="status-pill ${status.tone}">${status.glyph} ${esc(status.text)}</span>
      <strong>${esc(failure.scenario)} / ${esc(failure.id)}</strong>
      <span class="badge">${esc(failure.level)}</span>
    </div>
    <div class="parts">
${part("\u9884\u671F", failure.expected, failure.expected === MISSING_TEXT2)}
${part("\u5B9E\u9645", failure.actual, failure.actual === MISSING_TEXT2)}
${part("\u539F\u56E0", failure.cause, failure.cause.startsWith("\u539F\u56E0\u672A\u786E\u5B9A"))}
${part("\u5F71\u54CD", failure.impact, failure.impact.startsWith("\u5F71\u54CD\u672A\u63D0\u4F9B"))}
${part("\u590D\u73B0\u5EFA\u8BAE", failure.remediation, failure.remediation.startsWith("\u590D\u73B0\u5EFA\u8BAE\u672A\u63D0\u4F9B"))}
    </div>
  </article>`;
  }
  function failuresBlock(view) {
    if (view.failures.length === 0) {
      return `<section class="panel">
  <h3>\u5931\u8D25\u4E0E\u6CE8\u610F\u4E8B\u9879</h3>
  <p class="note">\u672C\u6B21\u6CA1\u6709\u4EFB\u4F55 fail \u6216 warn \u884C\u3002</p>
</section>`;
    }
    return `<section class="panel">
  <h3>\u5931\u8D25\u4E0E\u6CE8\u610F\u4E8B\u9879\uFF08${view.failures.length} \u6761\uFF09</h3>
${view.failures.map(failureBlock).join("\n")}
  <p class="note">"\u539F\u56E0\u672A\u786E\u5B9A / \u5F71\u54CD\u672A\u63D0\u4F9B / \u590D\u73B0\u5EFA\u8BAE\u672A\u63D0\u4F9B"\u8868\u793A\u62A5\u544A\u91CC\u6CA1\u6709\u53EF\u4EE5\u6838\u5BF9\u7684\u4F9D\u636E\uFF0C\u672C\u9875\u4E0D\u628A\u63A8\u6D4B\u5199\u6210\u4E8B\u5B9E\u3002</p>
</section>`;
  }
  function scenariosBlock(view) {
    if (view.scenarios.length === 0) {
      return `<section class="panel">
  <h3>\u9010\u573A\u666F\u660E\u7EC6</h3>
  <p class="note">\u62A5\u544A\u91CC\u6CA1\u6709\u65AD\u8A00\u884C\uFF0C\u56E0\u6B64\u6CA1\u6709\u53EF\u5C55\u5F00\u7684\u573A\u666F\u3002</p>
</section>`;
    }
    return `<section class="panel">
  <h3>\u9010\u573A\u666F\u660E\u7EC6\uFF08${view.scenarios.length} \u4E2A\u573A\u666F\uFF09</h3>
${view.scenarios.map(
      (scenario) => `  <details class="scenario">
    <summary>\u573A\u666F ${esc(scenario.id)} \xB7 ${esc(scenario.title)}\uFF08${scenario.rows.length} \u884C\uFF09</summary>
    <table class="detail">
      <thead><tr><th>\u68C0\u67E5\u9879</th><th>\u540D\u79F0</th><th>\u7B49\u7EA7</th><th>\u72B6\u6001</th><th>HTTP</th><th>\u9884\u671F</th><th>\u5B9E\u9645</th><th>\u4F9D\u636E</th></tr></thead>
      <tbody>
${scenario.rows.map((row) => {
        const status = statusDisplay(row.status, row.skipKind);
        return `        <tr${row.duplicateId ? ' class="dup"' : ""}><td class="mono">${esc(row.id)}</td><td>${esc(
          row.name
        )}</td><td class="mono">${esc(row.level)}</td><td><span class="status-pill ${status.tone}">${status.glyph} ${esc(
          status.text
        )}</span></td><td class="mono">${esc(row.httpStatus)}</td><td>${esc(row.expected)}</td><td>${esc(
          row.actual
        )}</td><td>${esc(row.evidence)}</td></tr>`;
      }).join("\n")}
      </tbody>
    </table>
  </details>`
    ).join("\n")}
  <p class="note">\u5E95\u7EB9\u884C\u8868\u793A\u540C\u4E00\u68C0\u67E5\u9879\u5728\u540C\u4E00\u4EFD\u62A5\u544A\u91CC\u51FA\u73B0\u4E86\u591A\u884C\uFF1A\u672C\u9875\u9010\u884C\u5448\u73B0\uFF0C\u4E0D\u5408\u5E76\u3001\u4E0D\u541E\u6389\u4EFB\u4F55\u4E00\u884C\u3002</p>
</section>`;
  }
  function fixesBlock(view) {
    if (view.fixes.length === 0) {
      return `<section class="panel">
  <h3>\u5904\u7F6E\u6761\u76EE\uFF08fixes\uFF09</h3>
  <p class="note">\u62A5\u544A\u6CA1\u6709\u7ED9\u51FA\u5904\u7F6E\u6761\u76EE\uFF0C\u56E0\u6B64\u5931\u8D25\u884C\u7684"\u5F71\u54CD / \u590D\u73B0\u5EFA\u8BAE"\u663E\u793A\u4E3A\u672A\u63D0\u4F9B\u3002</p>
</section>`;
    }
    return `<section class="panel">
  <h3>\u5904\u7F6E\u6761\u76EE\uFF08${view.fixes.length} \u6761\uFF09</h3>
${view.fixes.map(
      (fix) => `  <article class="failure">
    <div class="head"><strong>${esc(fix.id)}</strong><span class="badge">${esc(fix.confidence)}</span></div>
    <div class="parts">
      <div class="part"><span class="k">\u6807\u9898</span>${esc(fix.title)}</div>
      <div class="part"><span class="k">\u5EFA\u8BAE\u52A8\u4F5C</span>${esc(fix.action)}</div>
      <div class="part"><span class="k">\u89E6\u53D1\u68C0\u67E5\u9879</span>${esc(fix.triggeredBy.join("\u3001") || MISSING_TEXT2)}</div>
    </div>
  </article>`
    ).join("\n")}
</section>`;
  }
  function countersBlock(view) {
    return `<section class="panel">
  <h3>\u8BF7\u6C42\u8BA1\u6570</h3>
  <div class="counts">
    ${countCell("\u5B9E\u9645\u8BF7\u6C42", view.counters.requests.value, "skip", "counters.requests")}
    ${countCell("\u4E0A\u9650", view.counters.maxRequests.value, "skip", "counters.maxRequests")}
    ${countCell("\u8D85\u65F6", view.counters.timeouts.value, "skip", "counters.timeouts")}
    ${countCell("\u8DF3\u8FC7\u573A\u666F", view.counters.skippedScenarios.value, "skip", "counters.skippedScenarios")}
  </div>
</section>`;
  }
  function warningsBlock(view) {
    if (view.warnings.length === 0) return "";
    return `<section class="panel">
  <h3>\u9605\u8BFB\u8FD9\u4EFD\u62A5\u544A\u65F6\u8981\u6CE8\u610F\u7684\u4E8B\uFF08${view.warnings.length} \u6761\uFF09</h3>
  <ul class="warning-list">
${view.warnings.map((warning) => `    <li>${esc(warning)}</li>`).join("\n")}
  </ul>
</section>`;
  }
  function renderD03Page(view, manifest) {
    const entry = manifest?.samples?.[manifest.active ?? ""] ?? null;
    const provenance = entry === null ? `<p class="note">\u6837\u672C\u6765\u6E90\uFF1A\u89C1\u6784\u5EFA\u6E05\u5355\uFF08\u672A\u968F\u6B64\u9875\u7ED9\u51FA\uFF09\u3002</p>` : `<p class="note">\u6837\u672C\u6765\u6E90\uFF08\u6784\u5EFA\u65F6\u8BB0\u5F55\uFF09\uFF1A<code>${esc(entry.path)}</code><br>SHA-256\uFF1A<code>${esc(
      entry.sha256
    )}</code></p>`;
    return `${headerBlock(view, manifest?.samples !== void 0)}
${bannerFor(view)}
${verdictTitle(view)}
${questionsBlock(view)}
${ceilingsBlock(view)}
${countsBlock(view)}
${notTestedBlock(view)}
${unverifiedBlock(view)}
${failuresBlock(view)}
${scenariosBlock(view)}
${fixesBlock(view)}
${countersBlock(view)}
${warningsBlock(view)}
<footer class="footer">
  <p>\u672C\u9875\u53EA\u5448\u73B0\u62A5\u544A\u91CC\u5DF2\u6709\u7684\u5B57\u6BB5\uFF1A\u4E0D\u91CD\u7B97\u5224\u5B9A\u3001\u4E0D\u63A8\u65AD\u539F\u56E0\u3001\u4E0D\u628A\u7F3A\u5931\u503C\u5199\u6210 0 \u6216\u9ED8\u8BA4\u503C\u3002\u5B57\u6BB5\u4E0E\u6765\u6E90\u5BF9\u7167\u89C1 <code>docs/gui-d03-field-map.md</code>\u3002</p>
  <p>\u7AEF\u70B9\u4E3A\u62A5\u544A\u539F\u6587\uFF08\u5DF2\u5728\u62A5\u544A\u751F\u6210\u9636\u6BB5\u8131\u654F\uFF09\uFF1B\u672C\u9875\u4E0D\u89E3\u6790 DNS\uFF0C\u4E5F\u4E0D\u6539\u5199\u62A5\u544A\u5185\u5BB9\u3002</p>
  ${provenance}
</footer>`;
  }

  // src/gui/d03/main.ts
  function readBundle() {
    const holder = document.getElementById("d03-samples");
    const text2 = holder === null ? "{}" : holder.textContent ?? "{}";
    return JSON.parse(text2);
  }
  function renderSample(bundle2, key) {
    const entry = bundle2.samples[key];
    const body = document.getElementById("d03-body");
    if (body === null) return;
    if (entry === void 0) {
      body.textContent = `\u6837\u672C ${key} \u4E0D\u5728\u6784\u5EFA\u6E05\u5355\u91CC\u3002`;
      return;
    }
    const view = buildD03View(entry.raw);
    body.innerHTML = renderD03Page(view, { samples: bundle2.manifest.samples, active: key });
    const select = document.getElementById("sample-select");
    if (select !== null) {
      select.innerHTML = Object.entries(bundle2.samples).map(([id, sample]) => `<option value="${esc(id)}"${id === key ? " selected" : ""}>${esc(sample.label)}</option>`).join("");
      select.addEventListener("change", () => renderSample(bundle2, select.value));
    }
    const note = document.createElement("p");
    note.className = "note";
    note.textContent = entry.note;
    const header = document.querySelector(".header");
    if (header !== null) header.insertAdjacentElement("afterend", note);
    document.title = `D03 \xB7 ${entry.label} \xB7 ${view.verdict.levelLabel}`;
  }
  var bundle = readBundle();
  function requestedSample() {
    const query = location.search.replace(/^\?/, "");
    for (const pair of query.split("&")) {
      const [key, value] = pair.split("=");
      if (key === "sample" && value !== void 0 && value !== "") {
        const decoded = decodeURIComponent(value);
        if (bundle.samples[decoded] !== void 0) return decoded;
      }
    }
    const fromHash = location.hash.replace(/^#/, "");
    if (fromHash !== "" && bundle.samples[fromHash] !== void 0) return fromHash;
    return bundle.initial;
  }
  renderSample(bundle, requestedSample());
})();
