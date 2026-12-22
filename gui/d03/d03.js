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
    if (duplicateIds.size > 0) {
      warnings.push(
        `\u6709 ${duplicateIds.size} \u4E2A\u68C0\u67E5\u9879\u5728\u540C\u4E00\u4EFD\u62A5\u544A\u91CC\u51FA\u73B0\u4E86\u591A\u884C\uFF1A\u672C\u9875\u6309\u884C\u8BA1\u6570\u5E76\u9010\u884C\u6807\u6CE8\uFF0C\u53E6\u8BB0\u53BB\u91CD\u540E\u7684\u68C0\u67E5\u9879\u6761\u6570\u3002`
      );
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
    if (incomplete === true) boundaryBits.push("\u672C\u6B21\u8FD0\u884C\u6CA1\u8DD1\u5B8C\uFF1A\u62A5\u544A\u6807\u4E3A\u4E0D\u5B8C\u6574");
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
        appliesTo: asArray(fx.appliesTo).map((item) => text(item)),
        /** `connection` / `protocol`, or null when the report predates the field. */
        layer: asString(fx.layer)
      };
    });
    const fixById = new Map(fixes.map((fx) => [fx.id, fx]));
    const failureFacts = [];
    const failures = sortRows(rows.filter((row) => row.status === "fail" || row.status === "warn")).map(
      (row) => {
        const detail = toDetailRow(row, duplicateIds);
        const fixId = asString(row.fixId);
        const fix = fixId === null ? void 0 : fixById.get(fixId);
        if (detail.status === "fail") {
          failureFacts.push({ id: detail.id, httpStatus: asString(row.httpStatus), layer: fix?.layer ?? null });
        }
        return {
          scenario: detail.scenario,
          id: detail.id,
          level: detail.level,
          status: detail.status,
          httpStatus: detail.httpStatus,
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
    if (unrecordedIds.length > 0) {
      unverifiedBits.push(`\u65E0\u8BB0\u5F55\u7684\u58F0\u660E\u68C0\u67E5\u9879\uFF1A${unrecordedIds.length} \u4E2A\uFF08\u6E05\u5355\u5728\u6280\u672F\u8BE6\u60C5\u91CC\uFF09`);
    }
    if (criticalNotApplicable !== null && criticalNotApplicable > 0) {
      unverifiedBits.push(`\u5173\u952E\u9879\u4E0D\u9002\u7528\u6570\uFF1A${criticalNotApplicable}\uFF08\u4E0D\u9002\u7528\u4E0D\u7B49\u4E8E\u5DF2\u9A8C\u8BC1\uFF09`);
    }
    if (realCliTested === null) unverifiedBits.push("\u771F\u5B9E Codex CLI\uFF1A\u62A5\u544A\u672A\u63D0\u4F9B\u8BE5\u5B57\u6BB5");
    else if (realCliTested === false) unverifiedBits.push("\u771F\u5B9E Codex CLI\uFF1A\u672A\u9A8C\u8BC1");
    if (cliLevel === null && realCliTested === true) unverifiedBits.push("CLI \u80FD\u529B\u7B49\u7EA7\uFF1A\u62A5\u544A\u672A\u63D0\u4F9B");
    if (cliVerified === false) unverifiedBits.push("\u771F\u5B9E CLI \u4F1A\u8BDD\uFF1A\u6CA1\u6709\uFF0C\u6240\u4EE5\u8FD9\u6761\u7ED3\u8BBA\u6CA1\u6709 CLI \u4FA7\u8BC1\u636E");
    const questions = [
      {
        question: "\u8FD9\u6B21\u5F97\u51FA\u4E86\u4EC0\u4E48\u7ED3\u8BBA\uFF1F",
        answer: mock ? `\u6A21\u62DF\u8FD0\u884C\u7684\u5224\u5B9A\uFF1A${levelText}\uFF08\u6A21\u62DF\u8BC1\u636E\u7684\u7ED3\u8BBA\uFF0C\u4E0D\u662F\u771F\u5B9E\u7F51\u5173\u7684\u7ED3\u8BBA\uFF09` : `\u5224\u5B9A\uFF1A${levelText}\uFF08\u7B49\u7EA7\u6CBF\u7528\u62A5\u544A\u81EA\u5DF1\u7684\u7ED3\u8BBA\uFF0C\u672C\u9875\u4E0D\u91CD\u65B0\u8BA1\u7B97\uFF09`,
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
        boundary: notTested.length > 0 ? `\u672A\u6D4B\u8BD5\u6E05\u5355\uFF08${notTested.length} \u6761\uFF0C\u4E0E skipped \u5206\u5F00\u5448\u73B0\uFF09\uFF1A${notTested.slice(0, 3).join("\uFF1B")}${notTested.length > 3 ? " \u2026" : ""}` : "\u672C\u6B21\u8FD0\u884C\u6CA1\u6709\u7ED9\u51FA\u672A\u6D4B\u8BD5\u6E05\u5355\u3002"
      }
    ];
    const warningsExtra = [];
    if (Object.keys(countersBlock2).length === 0) warningsExtra.push('\u62A5\u544A\u91CC\u6CA1\u6709\u8BF7\u6C42\u8BA1\u6570\u8FD9\u4E00\u5757\uFF1A\u8BA1\u6570\u4E00\u5F8B\u663E\u793A"\u672A\u63D0\u4F9B"\uFF0C\u4E0D\u663E\u793A 0\u3002');
    if (schemaVersion === null) warningsExtra.push("\u62A5\u544A\u6CA1\u6709\u7248\u672C\u53F7\uFF1A\u65E0\u6CD5\u6838\u5BF9\u62A5\u544A\u5B57\u6BB5\u53E3\u5F84\u3002");
    if (asString(report.generatedAt) === null) warningsExtra.push("\u62A5\u544A\u6CA1\u6709\u751F\u6210\u65F6\u95F4\u3002");
    const conclusion = buildConclusion({
      level: verdictLevel,
      levelText,
      incomplete,
      scope: scopeRaw,
      failureLayer: asString(v.failureLayer),
      mock,
      warned: warned ?? 0,
      failureFacts,
      fixes,
      notTested,
      completenessNote
    });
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
      /** §2 of the segment order: the three-class conclusion, above every other panel. */
      conclusion,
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
  var OPERATIONAL_BY_STATUS = {
    "401": "\u7AEF\u70B9\u62D2\u7EDD\u4E86\u8FD9\u4EFD\u51ED\u636E",
    "402": "\u7AEF\u70B9\u62A5\u544A\u4F59\u989D\u4E0D\u8DB3",
    "403": "\u7AEF\u70B9\u62A5\u544A\u6CA1\u6709\u989D\u5EA6\u6216\u6743\u9650",
    "404": "\u7AEF\u70B9\u6CA1\u6709\u8FD9\u4E2A\u6A21\u578B\u6216\u8DEF\u5F84",
    "429": "\u7AEF\u70B9\u9650\u6D41"
  };
  function operationalReason(status) {
    const named = OPERATIONAL_BY_STATUS[status];
    if (named !== void 0) return named;
    const code = Number(status);
    if (Number.isFinite(code) && code >= 500) return "\u7AEF\u70B9\u6216\u5B83\u7684\u4E0A\u6E38\u6545\u969C";
    return null;
  }
  function operationalNext(status) {
    const named = {
      "401": "\u786E\u8BA4\u8FD9\u4EFD Key \u6709\u6548\u3001\u6CA1\u6709\u8FC7\u671F\u6216\u88AB\u64A4\u9500\uFF0C\u7136\u540E\u91CD\u8DD1\u4E00\u6B21\uFF1B\u5730\u5740\u4E0D\u7528\u6539\u3002",
      "402": "\u5148\u5145\u503C\u6216\u6362\u4E00\u4E2A\u6709\u4F59\u989D\u7684\u8D26\u53F7\uFF0C\u518D\u91CD\u8DD1\u4E00\u6B21\uFF1B\u5730\u5740\u4E0D\u7528\u6539\u3002",
      "403": "\u786E\u8BA4\u8D26\u53F7\u6709\u989D\u5EA6\u4E0E\u6743\u9650\uFF0C\u518D\u91CD\u8DD1\u4E00\u6B21\uFF1B\u5730\u5740\u4E0D\u7528\u6539\u3002",
      "404": "\u5148\u6362\u6A21\u578B\u5E76\u67E5\u4E00\u6B21 /v1/models\uFF0C\u518D\u51B3\u5B9A\u5730\u5740\u8981\u4E0D\u8981\u6539\u3002",
      "429": "\u7B49\u9650\u6D41\u7A97\u53E3\u8FC7\u53BB\u6216\u51CF\u5C11\u8BF7\u6C42\u91CF\uFF0C\u518D\u91CD\u8DD1\u4E00\u6B21\uFF1B\u5730\u5740\u4E0D\u7528\u6539\u3002"
    };
    const hit = named[status];
    if (hit !== void 0) return hit;
    const code = Number(status);
    if (Number.isFinite(code) && code >= 500) return "\u7AEF\u70B9\u6216\u5B83\u7684\u4E0A\u6E38\u6B63\u5728\u6545\u969C\uFF0C\u7A0D\u540E\u91CD\u8DD1\u4E00\u6B21\uFF1B\u5730\u5740\u4E0D\u7528\u6539\u3002";
    return null;
  }
  function buildConclusion(input) {
    const rank = ladderIndex(input.level);
    const scopeUnfinished = input.scope !== null && input.scope !== "complete";
    const unfinished = input.incomplete === true || scopeUnfinished;
    const operational = [];
    const protocol = [];
    const connectionRun = input.failureLayer === "connection";
    let firstOperationalStatus = null;
    let firstOperationalReason = null;
    for (const fact of input.failureFacts) {
      if (connectionRun || fact.layer === "connection") {
        operational.push("\u8FDE\u63A5\u5C42\uFF1A\u8BF7\u6C42\u6CA1\u6709\u5230\u8FBE\u7AEF\u70B9\uFF0C\u8FD9\u4E00\u884C\u4E0D\u662F\u534F\u8BAE\u517C\u5BB9\u6027\u7ED3\u8BBA\u3002");
        continue;
      }
      const reason = fact.httpStatus === null ? null : operationalReason(fact.httpStatus);
      if (reason !== null) {
        firstOperationalStatus ??= fact.httpStatus;
        firstOperationalReason ??= reason;
        const advice = fact.httpStatus === "404" ? "\u5148\u6362\u6A21\u578B\u5E76\u67E5\u4E00\u6B21 /v1/models\uFF0C\u518D\u8003\u8651\u5730\u5740" : "\u8FD9\u662F\u7AEF\u70B9\u6216\u8D26\u53F7\u7684\u72B6\u6001\uFF0C\u4E0D\u662F\u534F\u8BAE\u4E0D\u517C\u5BB9";
        operational.push(`${fact.httpStatus} ${reason}\uFF1A${advice}\u3002`);
        continue;
      }
      protocol.push(
        `\u534F\u8BAE\u5C42\uFF1A${fact.httpStatus === null ? "\u7AEF\u70B9\u6CA1\u6709\u7ED9\u51FA\u53EF\u7528\u7684 HTTP \u72B6\u6001" : `HTTP ${fact.httpStatus}`}\uFF0C\u54CD\u5E94\u4E0D\u7B26\u5408 Responses \u534F\u8BAE\u7684\u5F62\u72B6\u3002`
      );
    }
    const reachable = rank !== null && rank >= 1 && !unfinished;
    const kind = reachable ? "usable" : firstOperationalStatus !== null ? "operational" : protocol.length > 0 || rank === 0 ? "unusable" : "not-measured";
    const operationalCause = firstOperationalStatus !== null && firstOperationalReason !== null ? `${firstOperationalStatus} ${firstOperationalReason}` : null;
    const modelRow = input.failureFacts.find((fact) => fact.httpStatus === "404");
    let next;
    if (kind === "usable") {
      next = input.mock ? "\u4E0B\u4E00\u6B65\uFF1A\u8FD9\u53EA\u662F\u4E00\u6B21\u6F14\u793A\u8FD0\u884C\uFF1B\u63A5\u5165\u771F\u5B9E\u7AEF\u70B9\u624D\u80FD\u5F97\u5230\u771F\u5B9E\u5224\u5B9A\u3002" : "\u4E0B\u4E00\u6B65\uFF1A\u7528\u8FD9\u4E2A\u7AEF\u70B9\u8DD1\u4E00\u6B21\u771F\u5B9E Codex CLI \u4F1A\u8BDD\uFF0C\u624D\u6709\u53EF\u80FD\u5230 CODEX-SMOKE-TESTED \u53CA\u4EE5\u4E0A\u3002";
    } else if (kind === "unusable") {
      const firstFix = input.fixes[0];
      const operationalAdvice = firstOperationalStatus === null ? null : operationalNext(firstOperationalStatus);
      if (operationalAdvice !== null) {
        next = protocol.length > 0 ? `\u4E0B\u4E00\u6B65\uFF1A${operationalAdvice}\u53E6\u5916\uFF0C\u534F\u8BAE\u5C42\u8FD8\u6709\u5931\u8D25\u884C\u8981\u5355\u72EC\u4FEE\uFF0C\u660E\u7EC6\u89C1\u4E0B\u9762\u300C\u5931\u8D25\u4E0E\u6CE8\u610F\u4E8B\u9879\u300D\u3002` : `\u4E0B\u4E00\u6B65\uFF1A${operationalAdvice}`;
      } else if (modelRow !== void 0) next = "\u4E0B\u4E00\u6B65\uFF1A\u5148\u6362\u6A21\u578B\uFF0C\u5E76\u67E5\u4E00\u6B21 /v1/models \u518D\u51B3\u5B9A\u5730\u5740\u8981\u4E0D\u8981\u6539\u3002";
      else if (firstFix === void 0) next = "\u4E0B\u4E00\u6B65\uFF1A\u62A5\u544A\u6CA1\u6709\u7ED9\u51FA\u5904\u7F6E\u6761\u76EE\uFF1B\u6309\u4E0A\u9762\u7B2C\u4E00\u6761\u5931\u8D25\u7684\u8BC1\u636E\u81EA\u67E5\u3002";
      else next = `\u4E0B\u4E00\u6B65\uFF1A${firstFix.action}`;
    } else if (kind === "operational") {
      const advice = firstOperationalStatus === null ? null : operationalNext(firstOperationalStatus);
      const lead = advice ?? "\u5148\u786E\u8BA4\u7AEF\u70B9\u4E0E\u8D26\u53F7\u7684\u72B6\u6001\uFF08\u4F59\u989D\u3001\u989D\u5EA6\u3001\u9650\u6D41\uFF09\uFF0C\u518D\u91CD\u8DD1\u4E00\u6B21\uFF1B\u5730\u5740\u4E0D\u7528\u6539\u3002";
      next = `\u4E0B\u4E00\u6B65\uFF1A${lead}`;
      if (protocol.length > 0) next += "\u53E6\u5916\uFF0C\u534F\u8BAE\u5C42\u8FD8\u6709\u5931\u8D25\u884C\u8981\u5355\u72EC\u4FEE\uFF0C\u660E\u7EC6\u89C1\u4E0B\u9762\u300C\u5931\u8D25\u4E0E\u6CE8\u610F\u4E8B\u9879\u300D\u3002";
      if (unfinished) next += "\uFF08\u8FD9\u6B21\u6CA1\u8DD1\u5B8C\uFF1A\u5148\u628A\u8FD9\u6B21\u6CA1\u6D4B\u5B8C\u7684\u90E8\u5206\u8DD1\u5B8C\u3002\uFF09";
    } else {
      next = "\u4E0B\u4E00\u6B65\uFF1A\u5148\u628A\u8FD9\u6B21\u6CA1\u6D4B\u5B8C\u7684\u90E8\u5206\u8DD1\u5B8C\uFF0C\u518D\u4E0B\u7ED3\u8BBA\u3002";
    }
    let why;
    if (kind === "operational") {
      why = `\u7B49\u7EA7\u662F ${input.levelText}\uFF1A\u8FD9\u6B21\u6CA1\u8DD1\u51FA\u5224\u5B9A\uFF0C\u539F\u56E0\u5728\u7AEF\u70B9\u6216\u8D26\u53F7\u4FA7\uFF08${operationalCause ?? "\u62A5\u544A\u8BB0\u5F55\u7684\u5931\u8D25\u72B6\u6001"}\uFF09\uFF0C\u4E0D\u662F\u534F\u8BAE\u4E0D\u517C\u5BB9\u3002`;
    } else if (kind === "not-measured") {
      why = rank === null ? "\u62A5\u544A\u6CA1\u6709\u7ED9\u51FA\u5224\u5B9A\u7B49\u7EA7\uFF1A\u8FD9\u6B21\u8FD0\u884C\u6CA1\u6709\u5F97\u51FA\u5224\u5B9A\u3002" : `\u8FD9\u6B21\u8FD0\u884C\u6CA1\u8DD1\u5B8C\uFF08${input.completenessNote ?? "\u62A5\u544A\u6CA1\u6709\u7ED9\u51FA\u5B8C\u6574\u6027\u8BF4\u660E"}\uFF09\uFF0C\u7B49\u7EA7 ${input.levelText} \u53EA\u8986\u76D6\u5DF2\u7ECF\u8DD1\u5230\u7684\u90A3\u90E8\u5206\u3002`;
    } else if (kind === "usable") {
      why = `\u534F\u8BAE\u65B9\u8A00\u5728\u8FD9\u6B21\u8FD0\u884C\u91CC\u4FDD\u6301\u4E00\u81F4\uFF1A\u7B49\u7EA7 ${input.levelText} \u5DF2\u8FBE\u5230\u53EF\u7528\u95E8\u69DB\uFF08\u7B49\u7EA7\u53EA\u770B\u62A5\u544A\u81EA\u5E26\u7684\u7ED3\u8BBA\uFF0C\u672C\u9875\u4E0D\u91CD\u7B97\uFF09\u3002`;
    } else {
      why = `\u7B49\u7EA7\u662F ${input.levelText}\uFF1A\u4F9D\u636E\u5168\u90E8\u6765\u81EA\u62A5\u544A\u81EA\u5DF1\u8BB0\u5F55\u7684\u5931\u8D25\u884C\uFF0C\u4E0D\u662F\u672C\u9875\u7684\u63A8\u6D4B\u3002`;
    }
    let headline;
    const demoTag = input.mock ? "\uFF08\u6A21\u62DF\uFF09" : "";
    if (kind === "usable") {
      headline = `\u80FD\u7528${demoTag}\uFF1A\u7B49\u7EA7 ${input.levelText} \u5DF2\u8FBE\u5230\u53EF\u7528\u95E8\u69DB\uFF0C\u800C\u4E14\u8FD9\u6B21\u8FD0\u884C\u662F\u5B8C\u6574\u7684\u3002`;
    } else if (kind === "operational") {
      headline = `\u6CA1\u6D4B\u51FA\u7ED3\u679C${demoTag}\uFF1A\u5361\u5728\u7AEF\u70B9\u6216\u8D26\u53F7\u4FA7\uFF08${operationalCause ?? "\u62A5\u544A\u8BB0\u5F55\u4E86\u5931\u8D25\u72B6\u6001"}\uFF09\u2014\u2014\u5148\u628A\u8FD9\u4E00\u5C42\u89E3\u51B3\uFF0C\u518D\u8C08\u534F\u8BAE\u517C\u5BB9\u6027\u3002`;
    } else if (kind === "unusable") {
      headline = `\u4E0D\u80FD\u7528${demoTag}\uFF1A\u7B49\u7EA7\u662F ${input.levelText}\uFF0C\u4E0B\u9762\u662F\u62A5\u544A\u8BB0\u5F55\u7684\u539F\u56E0\u3002`;
    } else {
      headline = rank === null ? `\u6CA1\u6D4B\u51FA\u6765${demoTag}\uFF1A\u62A5\u544A\u91CC\u6CA1\u6709\u5224\u5B9A\u3002` : `\u6CA1\u6D4B\u5B8C${demoTag}\uFF1A\u7B49\u7EA7 ${input.levelText} \u53EA\u662F\u5DF2\u7ECF\u8DD1\u5230\u7684\u90A3\u90E8\u5206\u3002`;
    }
    const warning = (kind === "usable" || kind === "not-measured") && input.warned > 0 ? `\u9876\u5C42\u7ED3\u8BBA\u4E4B\u5916\u8FD8\u6709 ${input.warned} \u6761\u8B66\u544A\u7EA7\u65AD\u8A00\u6CA1\u6709\u901A\u8FC7\uFF1A\u53EA\u770B\u9876\u5C42\u7ED3\u8BBA\u4E0D\u7B49\u4E8E\u5168\u7EFF\uFF0C\u660E\u7EC6\u89C1\u4E0B\u9762\u300C\u5931\u8D25\u4E0E\u6CE8\u610F\u4E8B\u9879\u300D\u91CC\u5E26\u300C\u6CE8\u610F\u300D\u7684\u6761\u76EE\u3002` : null;
    let notMeasured = [];
    if (unfinished) {
      notMeasured = input.notTested.length > 0 ? input.notTested : ["\u62A5\u544A\u6CA1\u6709\u7ED9\u51FA\u672A\u6D4B\u8BD5\u6E05\u5355\u3002"];
    }
    return { kind, headline, why, next, operational, protocol, warning, notMeasured, demo: input.mock };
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
      `\u751F\u6210\u65F6\u95F4 ${esc(view.identity.generatedAt.display)}`
    ].join(" \xB7 ");
    const picker = withSamplePicker ? `  <label class="sample-picker">\u62A5\u544A\u6837\u672C
    <select id="sample-select"></select>
  </label>
` : "";
    return `<header class="header">
  <h1>codex-compat \u68C0\u6D4B\u7ED3\u679C</h1>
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
  </div>`
    ).join("\n")}
</section>`;
  }
  function sourcesBlock(view) {
    return `<section>
  <h3>\u56DB\u4E2A\u7B54\u6848\u7684\u5B57\u6BB5\u6765\u6E90</h3>
  <ul class="list">
${view.questions.map((q, index) => `    <li>${QUESTION_INDEX[index] ?? ""} \u6765\u6E90\uFF1A${esc(q.source)}</li>`).join("\n")}
  </ul>
</section>`;
  }
  function fieldLinesBlock(view) {
    return `<section>
  <h3>\u62A5\u544A\u6807\u8BC6\u5B57\u6BB5\uFF08\u539F\u6837\uFF09</h3>
  <ul class="list">
    <li>schemaVersion\uFF1A${esc(view.identity.schemaVersion.display)}</li>
    <li>mode\uFF1A${esc(view.identity.mode.display)}</li>
    <li>verdict.level\uFF1A${esc(view.verdict.level.display)}</li>
    <li>verdict.scope\uFF1A${esc(view.verdict.scope.display)}</li>
    <li>verdict.incomplete\uFF1A${view.verdict.incomplete.value === null ? esc(view.verdict.incomplete.display) : String(view.verdict.incomplete.value)}</li>
  </ul>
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
    ${countCell("\u901A\u8FC7", c.passed, "pass", "\u2713")}
    ${countCell("\u6CE8\u610F", c.warned, "warn", "!")}
    ${countCell("\u5931\u8D25", c.failed, "fail", "\u2715")}
    ${countCell("\u8DF3\u8FC7", c.skipped, "skip", `\u4E0D\u9002\u7528 ${c.skippedNotApplicable ?? MISSING_TEXT2} / \u672A\u9A8C\u8BC1 ${c.skippedUnverified ?? MISSING_TEXT2}`)}
  </div>
  <p class="note">${esc(c.note)} \u540C\u4E00\u62A5\u544A\u5185\u91CD\u590D\u51FA\u73B0\u7684\u68C0\u67E5\u9879\u884C\u6570\uFF1A${scalar(c.duplicateIdRows.value, { mono: true })}\uFF08\u6765\u6E90 <code>${esc(
      c.duplicateIdRows.source
    )}</code>\uFF09\u3002</p>
</section>`;
  }
  function notTestedBlock(view) {
    if (view.notTested.items.length === 0) {
      return `<section class="panel not-tested">
  <h3>\u672A\u6D4B\u8BD5\u6E05\u5355\uFF080 \u6761\uFF09</h3>
  <p class="note">\u62A5\u544A\u6CA1\u6709\u7ED9\u51FA\u672A\u6D4B\u8BD5\u6E05\u5355\uFF1B\u672C\u9875\u4E0D\u628A\u5B83\u5F53\u6210"\u5168\u90E8\u5DF2\u6D4B"\u3002</p>
</section>`;
    }
    return `<section class="panel not-tested">
  <h3>\u672A\u6D4B\u8BD5\u6E05\u5355\uFF08${view.notTested.items.length} \u6761\uFF0C\u4E0E\u300C\u8DF3\u8FC7\u300D\u90A3\u4E00\u680F\u5206\u5F00\u5448\u73B0\uFF09</h3>
  <ul class="list">
${view.notTested.items.map((item) => `    <li>${esc(item)}</li>`).join("\n")}
  </ul>
  <p class="note">\u8FD9\u4E00\u680F\u4E0D\u662F\u7B2C\u4E94\u79CD\u8BA1\u6570\uFF0C\u4E5F\u4E0E\u300C\u8DF3\u8FC7\u300D\u4E0D\u662F\u4E00\u56DE\u4E8B\uFF1A\u5B83\u8BF4\u660E"\u672C\u6B21\u8FD0\u884C\u6839\u672C\u6CA1\u6709\u8986\u76D6\u8FD9\u4EF6\u4E8B"\u3002</p>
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
  function conclusionBlock(view) {
    if (view.error !== null) return "";
    const c = view.conclusion;
    const group = (tone2, title, items) => items.length === 0 ? "" : `  <div class="conclusion-group ${tone2}">
    <h4>${esc(title)}</h4>
    <ul>
${items.map((item) => `      <li>${esc(item)}</li>`).join("\n")}
    </ul>
  </div>`;
    const warning = c.warning === null ? "" : `  <p class="warning-line">\u26A0 ${esc(c.warning)}</p>
`;
    const notMeasured = c.notMeasured.length === 0 ? "" : `  <details class="not-measured">
    <summary>\u6CA1\u6D4B\u5230\u7684\u90E8\u5206\uFF08${c.notMeasured.length} \u9879\uFF09</summary>
    <ul>
${c.notMeasured.map((item) => `      <li>${esc(item)}</li>`).join("\n")}
    </ul>
  </details>
`;
    const tone = c.kind === "operational" ? "tone-warn" : c.kind === "not-measured" ? "tone-skip" : c.kind === "unusable" ? c.protocol.length === 0 ? "tone-warn" : "tone-fail" : c.warning !== null || c.operational.length > 0 ? "tone-warn" : "tone-pass";
    const toneWord = {
      "tone-pass": "\u80FD\u7528",
      "tone-warn": c.kind === "operational" ? "\u672A\u901A\u8FC7\uFF1A\u5361\u5728\u7AEF\u70B9\u6216\u8D26\u53F7\u4FA7" : c.kind === "usable" ? "\u80FD\u7528\uFF0C\u4F46\u6709\u4FDD\u7559" : "\u4E0D\u80FD\u7528\uFF1A\u539F\u56E0\u5728\u7AEF\u70B9\u6216\u8D26\u53F7\u4FA7",
      "tone-fail": "\u4E0D\u80FD\u7528\uFF1A\u534F\u8BAE\u5C42\u4E0D\u517C\u5BB9",
      // R12-3: 「没测完」 and 「没测出来」 are told apart by the same words the headline uses, so
      // class, tone word and headline never disagree about which of the two this page is.
      "tone-skip": c.headline.startsWith("\u6CA1\u6D4B\u5B8C") ? "\u6CA1\u6D4B\u5B8C" : "\u6CA1\u6D4B\u51FA\u6765"
    };
    return `<section class="panel conclusion ${c.kind} ${tone}">
  <span class="conclusion-tone">${esc(toneWord[tone])}</span>
  <h2 class="conclusion-headline">${esc(c.headline)}</h2>
  <p class="note">${esc(c.why)}</p>
  <p class="note">${esc(c.next)}</p>
${warning}${group("operational", "\u8FD0\u8425\u6027\u95EE\u9898\uFF08\u7AEF\u70B9\u548C\u8D26\u53F7\u7684\u72B6\u6001\uFF0C\u4E0D\u662F\u534F\u8BAE\u4E0D\u517C\u5BB9\uFF09", c.operational)}${group(
      "protocol",
      "\u534F\u8BAE\u5C42\u4E0D\u517C\u5BB9",
      c.protocol
    )}${notMeasured}</section>`;
  }
  function technicalFold(view) {
    return `<details class="panel technical">
  <summary>\u6280\u672F\u8BE6\u60C5 \xB7 \u62A5\u544A\u5B57\u6BB5\u539F\u6837</summary>
  <p class="note">\u8FD9\u4E00\u6BB5\u662F\u7ED9\u590D\u67E5\u7528\u7684\uFF1A\u754C\u9762\u4E0A\u7684\u7ED3\u8BBA\u6765\u81EA\u8FD9\u91CC\u5217\u51FA\u7684\u5B57\u6BB5\uFF0C\u672C\u9875\u4E0D\u91CD\u7B97\u3001\u4E0D\u6539\u5199\u3002\u9875\u9762\u4EE3\u53F7\uFF08\u9A8C\u6536\u8BB0\u5F55\u91CC\u7528\u8FD9\u4E9B\u540D\u5B57\uFF09\uFF1AD03 \u7ED3\u679C\u9875 \xB7 D01 \u9996\u6B21\u6D41\u7A0B \xB7 D02 \u6267\u884C \xB7 R01 \u5DE5\u4F5C\u533A \xB7 R06 \u5BFC\u51FA\u3002</p>
${verdictTitle(view)}
${fieldLinesBlock(view)}
${sourcesBlock(view)}
${ceilingsBlock(view)}
${countsBlock(view)}
${unverifiedBlock(view)}
${scenariosBlock(view)}
${fixesIndexBlock(view)}
${countersBlock(view)}
</details>`;
  }
  function codexConfigBlock(view, snippet, reason = null) {
    if (view.mock) {
      return `<section class="panel config-handover demo">
  <h3>Codex \u914D\u7F6E</h3>
  <p class="note">\u8FD9\u6B21\u662F\u79BB\u7EBF\u6F14\u793A\uFF08DEMO\uFF09\uFF1A\u7AEF\u70B9\u662F\u4E00\u4E2A\u672C\u5730\u6869\uFF0C\u6CA1\u6709\u53EF\u4EE5\u5199\u8FDB Codex \u914D\u7F6E\u7684\u771F\u5B9E\u5730\u5740\u3002</p>
</section>`;
    }
    if (view.conclusion.kind !== "usable") {
      return `<section class="panel config-handover blocked">
  <h3>Codex \u914D\u7F6E</h3>
  <p class="note">\u8FD9\u6B21\u8FD0\u884C\u6CA1\u6709\u5230\u300C\u80FD\u7528\u300D\uFF0C\u6240\u4EE5\u6CA1\u6709\u914D\u7F6E\u53EF\u4EE5\u4EA4\u7ED9 Codex\uFF1A\u5148\u6309\u4E0A\u9762\u7684\u5931\u8D25\u9879\u628A\u7AEF\u70B9\u4FEE\u597D\uFF0C\u518D\u8DD1\u4E00\u6B21\u3002</p>
  <p class="note">\u6362\u7AD9\u63A8\u8350\uFF1A\u672C\u7248\u4E0D\u63D0\u4F9B\uFF08\u63A8\u8350\u7CFB\u7EDF\u4E0D\u5728\u672C\u6BB5\u8303\u56F4\u5185\uFF09\u3002</p>
</section>`;
    }
    if (snippet === null) {
      const why = reason === "redacted" ? "\u8FD9\u6B21\u8FD0\u884C\u662F\u4ECE\u78C1\u76D8\u8BFB\u51FA\u6765\u7684\u8BB0\u5F55\uFF0C\u8BB0\u5F55\u91CC\u7684\u5730\u5740\u5DF2\u7ECF\u6309\u8131\u654F\u89C4\u5219\u6539\u5199\uFF0C\u6240\u4EE5\u6CA1\u6709\u751F\u6210\u914D\u7F6E\uFF1A\u7528\u539F\u6765\u7684\u5730\u5740\u91CD\u8DD1\u4E00\u6B21\u5C31\u80FD\u62FF\u5230\u3002" : "\u8FD9\u6B21\u8FD0\u884C\u7684\u5730\u5740\u65E0\u6CD5\u89E3\u6790\u6210 base_url\uFF0C\u6240\u4EE5\u6CA1\u6709\u751F\u6210\u914D\u7F6E\uFF1B\u786E\u8BA4\u5730\u5740\u540E\u91CD\u8DD1\u4E00\u6B21\u5373\u53EF\u3002";
      return `<section class="panel config-handover blocked">
  <h3>Codex \u914D\u7F6E</h3>
  <p class="note">${why}</p>
  <p class="note">\u6362\u7AD9\u63A8\u8350\uFF1A\u672C\u7248\u4E0D\u63D0\u4F9B\uFF08\u63A8\u8350\u7CFB\u7EDF\u4E0D\u5728\u672C\u6BB5\u8303\u56F4\u5185\uFF09\u3002</p>
</section>`;
    }
    return `<section class="panel config-handover">
  <h3>Codex \u914D\u7F6E</h3>
  <p class="note">\u628A\u4E0B\u9762\u8FD9\u6BB5\u7C98\u8FDB Codex \u7684\u914D\u7F6E\u6587\u4EF6\u3002\u7247\u6BB5\u91CC\u6CA1\u6709 Key \u672C\u8EAB\uFF0C\u53EA\u6709\u4E00\u4E2A\u73AF\u5883\u53D8\u91CF\u540D\u3002</p>
  <div class="snippet">
    <pre id="codex-config">${esc(snippet.toml)}</pre>
    <button type="button" class="copy" onclick="navigator.clipboard.writeText(document.getElementById('codex-config').textContent)">\u590D\u5236\u914D\u7F6E</button>
  </div>
  <ol class="placement">
${snippet.placement.map((step) => `    <li>${esc(step)}</li>`).join("\n")}
  </ol>
  <p class="note assumption">${esc(snippet.assumption)}</p>
</section>`;
  }
  var maskStepIds = (text2) => text2.replace(/\bscenario-[A-Za-z0-9-]+\/[A-Za-z0-9-]+\b/g, "\u8BE5\u573A\u666F\u6B65\u9AA4");
  function failureBlock(failure, ordinal) {
    const status = statusDisplay(failure.status);
    const unknown = (value, prefix) => value.startsWith(prefix);
    const part = (label, value, unknownFlag) => `      <div class="part${unknownFlag ? " unknown" : ""}"><span class="k">${esc(label)}</span>${esc(value)}</div>`;
    const happened = `\u9884\u671F ${maskStepIds(failure.expected)}\uFF1B\u5B9E\u9645 ${maskStepIds(failure.actual)}`;
    const happenedUnknown = unknown(failure.expected, MISSING_TEXT2) && unknown(failure.actual, MISSING_TEXT2);
    const operationalReasonText = operationalReason(failure.httpStatus);
    const operationalNextText = operationalReasonText === null ? null : operationalNext(failure.httpStatus);
    const cause = operationalReasonText === null ? maskStepIds(failure.cause) : `\u7AEF\u70B9\u56DE\u7B54 ${failure.httpStatus}\uFF1A${operationalReasonText}\uFF0C\u4E0D\u662F\u534F\u8BAE\u4E0D\u517C\u5BB9\u3002`;
    const remediation = operationalReasonText === null ? maskStepIds(failure.remediation) : operationalNextText ?? "\u5148\u786E\u8BA4\u7AEF\u70B9\u4E0E\u8D26\u53F7\u7684\u72B6\u6001\uFF08\u4F59\u989D\u3001\u989D\u5EA6\u3001\u9650\u6D41\uFF09\uFF0C\u518D\u91CD\u8DD1\u4E00\u6B21\uFF1B\u5730\u5740\u4E0D\u7528\u6539\u3002";
    return `  <article class="failure ${status.tone}">
    <div class="head">
      <span class="status-pill ${status.tone}">${status.glyph} ${esc(status.text)}</span>
      <strong>\u7B2C ${ordinal} \u9879</strong>
    </div>
    <div class="parts">
${part("\u53D1\u751F\u4E86\u4EC0\u4E48", happened, happenedUnknown)}
${part("\u4E3A\u4EC0\u4E48", cause, unknown(cause, "\u539F\u56E0\u672A\u786E\u5B9A"))}
${part("\u4E0B\u4E00\u6B65\u505A\u4EC0\u4E48", remediation, unknown(remediation, "\u590D\u73B0\u5EFA\u8BAE\u672A\u63D0\u4F9B"))}
    </div>
    <details class="evidence">
      <summary>\u67E5\u770B\u8BC1\u636E</summary>
      <div class="part"><span class="k">\u573A\u666F</span>${esc(failure.scenario)}</div>
      <div class="part"><span class="k">\u68C0\u67E5\u9879</span>${esc(failure.id)}</div>
      <div class="part"><span class="k">\u7B49\u7EA7</span>${esc(failure.level)}</div>
      <div class="part"><span class="k">\u5904\u7F6E\u6761\u76EE</span>${esc(failure.impact)}</div>
      <div class="part"><span class="k">\u62A5\u544A\u539F\u6587</span>\u9884\u671F ${esc(failure.expected)}\uFF1B\u5B9E\u9645 ${esc(failure.actual)}</div>
      <div class="part"><span class="k">\u539F\u56E0\u539F\u6587</span>${esc(failure.cause)}</div>
      <div class="part"><span class="k">\u5904\u7F6E\u539F\u6587</span>${esc(failure.remediation)}</div>
    </details>
  </article>`;
  }
  function failuresBlock(view) {
    if (view.failures.length === 0) {
      return `<section class="panel">
  <h3>\u5931\u8D25\u4E0E\u6CE8\u610F\u4E8B\u9879</h3>
  <p class="note">\u672C\u6B21\u6CA1\u6709\u4EFB\u4F55\u300C\u5931\u8D25\u300D\u6216\u300C\u6CE8\u610F\u300D\u884C\u3002</p>
</section>`;
    }
    return `<section class="panel">
  <h3>\u5931\u8D25\u4E0E\u6CE8\u610F\u4E8B\u9879\uFF08${view.failures.length} \u6761\uFF09</h3>
${view.failures.map((failure, index) => failureBlock(failure, index + 1)).join("\n")}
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
  <h3>\u5904\u7F6E\u6761\u76EE</h3>
  <p class="note">\u62A5\u544A\u6CA1\u6709\u7ED9\u51FA\u5904\u7F6E\u6761\u76EE\uFF0C\u56E0\u6B64\u5931\u8D25\u884C\u7684"\u5F71\u54CD / \u590D\u73B0\u5EFA\u8BAE"\u663E\u793A\u4E3A\u672A\u63D0\u4F9B\u3002</p>
</section>`;
    }
    return `<section class="panel">
  <h3>\u5904\u7F6E\u6761\u76EE\uFF08${view.fixes.length} \u6761\uFF09</h3>
${view.fixes.map(
      (fix) => `  <article class="failure">
    <div class="parts">
      <div class="part"><span class="k">\u8FD9\u662F\u4EC0\u4E48</span>${esc(fix.title)}</div>
      <div class="part"><span class="k">\u5EFA\u8BAE\u52A8\u4F5C</span>${esc(fix.action)}</div>
    </div>
  </article>`
    ).join("\n")}
</section>`;
  }
  function fixesIndexBlock(view) {
    if (view.fixes.length === 0) return "";
    return `<section>
  <h3>\u5904\u7F6E\u6761\u76EE\u5BF9\u7167\uFF08\u539F\u6837\uFF09</h3>
  <table class="detail">
    <thead><tr><th>\u5904\u7F6E\u6761\u76EE</th><th>\u7F6E\u4FE1\u5EA6</th><th>\u89E6\u53D1\u68C0\u67E5\u9879</th></tr></thead>
    <tbody>
${view.fixes.map(
      (fix) => `      <tr><td class="mono">${esc(fix.id)}</td><td class="mono">${esc(
        fix.confidence
      )}</td><td class="mono">${esc(fix.triggeredBy.join("\u3001") || MISSING_TEXT2)}</td></tr>`
    ).join("\n")}
    </tbody>
  </table>
</section>`;
  }
  function countersBlock(view) {
    return `<section class="panel">
  <h3>\u8BF7\u6C42\u8BA1\u6570</h3>
  <div class="counts">
    ${countCell("\u5B9E\u9645\u8BF7\u6C42", view.counters.requests.value, "skip", "\u8FD0\u884C\u65F6\u771F\u7684\u53D1\u51FA\u53BB\u4E86\u51E0\u6761")}
    ${countCell("\u4E0A\u9650", view.counters.maxRequests.value, "skip", "\u672C\u6B21\u5141\u8BB8\u7684\u6700\u5927\u6761\u6570")}
    ${countCell("\u8D85\u65F6", view.counters.timeouts.value, "skip", "\u7B49\u4E0D\u5230\u54CD\u5E94\u7684\u6B21\u6570")}
    ${countCell("\u8DF3\u8FC7\u573A\u666F", view.counters.skippedScenarios.value, "skip", "\u6CA1\u6709\u8986\u76D6\u5230\u7684\u573A\u666F\u6570")}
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
    const provenance = entry === null ? `<details class="panel advanced fold-inline">
  <summary>\u6280\u672F\u8BE6\u60C5\uFF1A\u8FD9\u4E2A\u6837\u672C\u7684\u6765\u6E90</summary>
  <p class="note">\u6837\u672C\u6765\u6E90\uFF1A\u89C1\u6784\u5EFA\u6E05\u5355\uFF08\u672A\u968F\u6B64\u9875\u7ED9\u51FA\uFF09\u3002</p>
</details>` : `<details class="panel advanced fold-inline">
  <summary>\u6280\u672F\u8BE6\u60C5\uFF1A\u8FD9\u4E2A\u6837\u672C\u7684\u6765\u6E90\u4E0E\u6821\u9A8C\u503C</summary>
  <p class="note">\u6837\u672C\u6765\u6E90\uFF08\u6784\u5EFA\u65F6\u8BB0\u5F55\uFF09\u4E0E SHA-256\uFF1A\u6784\u5EFA\u4FE1\u606F\uFF0C\u7559\u5728\u6280\u672F\u8BE6\u60C5\u91CC\uFF0C\u4E0D\u5360\u4E3B\u533A\u3002</p>
  <p class="note"><code>${esc(entry.path)}</code><br>SHA-256\uFF1A<code>${esc(entry.sha256)}</code></p>
</details>`;
    return `${headerBlock(view, manifest?.samples !== void 0)}
${bannerFor(view)}
${conclusionBlock(view)}
${codexConfigBlock(view, manifest?.codexConfig ?? null, manifest?.codexConfigReason ?? null)}
${questionsBlock(view)}
${failuresBlock(view)}
${fixesBlock(view)}
${notTestedBlock(view)}
${warningsBlock(view)}
${technicalFold(view)}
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
    document.title = `${entry.label} \xB7 ${view.verdict.levelLabel}`;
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
