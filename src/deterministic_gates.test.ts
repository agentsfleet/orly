import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { noteCommand, overrideCommand, parseFlags, proofCommand, repositoryPath, reviewCommand, rulesCommand } from "./cli_records";
import { CONFIG_PATH, type RepoConfig } from "./config";
import { isGateName, runGate } from "./gates";
import { cleanupTemporaryDirectories, git, modelFor, newRepository, orly, pushFixture, ROOT } from "./gates_test_support";
import { appendNote, stampIstUtc } from "./note";
import { checkReviewReceipt, recordReview } from "./review_receipt";
import { hasDecision, matchedTriggers, saveDecision, undecidedTriggers } from "./triggers";

afterEach(cleanupTemporaryDirectories);

const SPEC = "docs/v2/active/M55_001.md";
const CLEAN_SPEC = `# M55_001: Feature

## Implementing agent — read these first
1. \`README.md\`

## Files Changed
| File | Action | Why |
|------|--------|-----|
| \`src/allowed.ts\` | CREATE | implementation |
| \`schema/001.sql\` | CREATE | table |

## Sections
### §1 — Core
- **Dimension 1.1** — works → Test \`works_ok\`

## Failure Modes
| Mode | Cause | Test |
|------|-------|------|
| Empty | missing | \`rejects_empty\` |

## Discovery
- initial
`;

function writeConfig(repo: string, extra: Partial<RepoConfig>): void {
  const base: Record<string, unknown> = {
    schema_version: 1,
    packs: ["persona.indy"],
    commands: { conform: [["true"]], "verify.unit": [["true"]] },
    managed: [],
    ...extra,
  };
  mkdirSync(join(repo, ".orly"), { recursive: true });
  writeFileSync(join(repo, CONFIG_PATH), JSON.stringify(base, undefined, 2));
}

describe("triggers, review receipts, and spec gates", () => {
  test("triggers.decided enforces configured stop_paths and workflow.memory additions while allowing deletions", async () => {
    const repo = newRepository();
    const model = await modelFor(repo);
    mkdirSync(join(repo, "docs/v2/done"), { recursive: true });
    writeFileSync(join(repo, "docs/v2/done/OLD_M01.md"), "old archive\n");
    writeConfig(repo, {
      packs: ["persona.indy", "workflow.memory"],
      memory: { project: "demo" },
      triggers: { stop_paths: ["schema/**"] },
    });
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "chore: seed");
    pushFixture(repo);

    // Deleting an old archive + editing docs/MEMORY.md stays clean.
    rmSync(join(repo, "docs/v2/done/OLD_M01.md"));
    mkdirSync(join(repo, "docs"), { recursive: true });
    writeFileSync(join(repo, "docs/MEMORY.md"), "# Memory\n\nClean guide.\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "chore: archive cleanup");
    git(repo, "push", "-q");
    expect(runGate(model, repo, "pr").results.find((r) => r.name === "triggers.decided")?.ok).toBeTrue();

    // Adding a handoff file or touching schema/** trips triggers.decided.
    mkdirSync(join(repo, "schema"), { recursive: true });
    writeFileSync(join(repo, "schema/001.sql"), "CREATE TABLE t (id INT);\n");
    writeFileSync(join(repo, "SESSION_HANDOFF.md"), "handoff\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "feat: add schema and handoff");
    git(repo, "push", "-q");

    const red = runGate(model, repo, "pr").results.find((r) => r.name === "triggers.decided");
    expect(red?.ok).toBeFalse();
    expect(red?.detail).toContain("schema/001.sql");
    expect(red?.detail).toContain("SESSION_HANDOFF.md");

    // Recording signed decisions clears triggers.decided.
    saveDecision(repo, { trigger: "schema/**", quote: "approved schema", recorded_at: Date.now() });
    saveDecision(repo, { trigger: "SESSION_HANDOFF.md", quote: "keep for test", recorded_at: Date.now() });
    expect(hasDecision(repo, "schema/**", "schema/001.sql")).toBeTrue();
    expect(matchedTriggers(["schema/**"], ["schema/001.sql"])).toHaveLength(1);
    expect(undecidedTriggers(repo, undefined, ["schema/001.sql"], ["schema/001.sql"])).toEqual({ active: false, hits: [] });
    expect(runGate(model, repo, "pr").results.find((r) => r.name === "triggers.decided")?.ok).toBeTrue();
  });

  test("spec.scope and Discovery trigger notes integrate across work and pr gates", async () => {
    const repo = newRepository();
    const model = await modelFor(repo);
    writeConfig(repo, { packs: ["persona.indy"], triggers: { stop_paths: ["schema/**"] } });
    mkdirSync(join(repo, "docs/v2/active"), { recursive: true });
    writeFileSync(join(repo, SPEC), CLEAN_SPEC);
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "chore: open M55");
    pushFixture(repo);

    // Out-of-scope file fails work gate immediately.
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src/rogue.ts"), "export const x = 1;\n");
    const workRed = runGate(model, repo, "work");
    expect(workRed.ok).toBeFalse();
    expect(workRed.results.find((r) => r.name === "spec.scope")?.ok).toBeFalse();

    // Remove rogue, add allowed + schema, record trigger via appendNote into Discovery.
    rmSync(join(repo, "src/rogue.ts"));
    writeFileSync(join(repo, "src/allowed.ts"), "export const ok = 1;\n");
    mkdirSync(join(repo, "schema"), { recursive: true });
    writeFileSync(join(repo, "schema/001.sql"), "SELECT 1;\n");
    const noted = await appendNote(model, repo, {
      quote: "approved table",
      context: "needed for M55",
      trigger: "schema/**",
      adr: "https://app.notion.com/p/adr",
      now: new Date("2026-12-05T20:30:00Z"),
    });
    expect(noted.line).toContain("Dec 06, 2026: 02:00 AM IST (08:30 PM UTC)");
    expect(noted.line).toContain("[trigger: schema/**]");
    expect(noted.line).toContain("(ADR: https://app.notion.com/p/adr)");
    expect(readFileSync(join(repo, SPEC), "utf8")).toContain("[trigger: schema/**]");

    expect(runGate(model, repo, "work").ok).toBeTrue();
    expect(stampIstUtc(new Date("2026-12-05T20:30:00Z"))).toBe("Dec 06, 2026: 02:00 AM IST (08:30 PM UTC)");
  });

  test("review receipts verify fresh reviews, fail stale or blocker reviews, and enforce requireReview", async () => {
    const repo = newRepository();
    const model = await modelFor(repo);
    mkdirSync(join(repo, "docs/v2/active"), { recursive: true });
    writeFileSync(join(repo, SPEC), CLEAN_SPEC);
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "chore: add spec");

    expect(checkReviewReceipt(repo, "spec", SPEC, false).ok).toBeTrue();
    expect(checkReviewReceipt(repo, "spec", SPEC, true).ok).toBeFalse();
    expect(() => recordReview(repo, { kind: "spec", specPath: SPEC, inputJson: "{" })).toThrow("valid JSON");
    expect(() => recordReview(repo, { kind: "spec", specPath: SPEC, inputJson: JSON.stringify({ rules_checked: [], findings: [] }) })).toThrow("invalid review JSON");
    expect(() => recordReview(repo, { kind: "spec", inputJson: JSON.stringify({ rules_checked: ["R1"], findings: [] }) })).toThrow("spec review requires a spec path");
    expect(() => recordReview(repo, { kind: "spec", specPath: "docs/missing.md", inputJson: JSON.stringify({ rules_checked: ["R1"], findings: [] }) })).toThrow("is not a spec file");

    // Blocker finding fails review check.
    recordReview(repo, {
      kind: "spec",
      specPath: SPEC,
      inputJson: JSON.stringify({
        rules_checked: ["SPEC-DIM"],
        findings: [{ rule_id: "SPEC-DIM", file: SPEC, line: 10, severity: "blocker", quote: "bad", fix: "fix" }],
      }),
    });
    expect(checkReviewReceipt(repo, "spec", SPEC, true).ok).toBeFalse();

    // Clean review passes gate spec with requireReview.
    recordReview(repo, { kind: "spec", specPath: SPEC, inputJson: JSON.stringify({ rules_checked: ["SPEC-DIM"], findings: [] }) });
    const specGate = runGate(model, repo, "spec", false, false, { specPath: SPEC, requireReview: true });
    expect(specGate.ok).toBeTrue();

    // Editing the spec invalidates the receipt (stale -> hard fail even without requireReview).
    writeFileSync(join(repo, SPEC), `${CLEAN_SPEC}\n- extra\n`);
    expect(checkReviewReceipt(repo, "spec", SPEC, false).ok).toBeFalse();

    // Code review receipt binds HEAD and goes stale on new commit.
    recordReview(repo, { kind: "code", inputJson: JSON.stringify({ rules_checked: ["NRC"], findings: [] }) });
    expect(checkReviewReceipt(repo, "code", undefined, true).ok).toBeTrue();
    writeFileSync(join(repo, "README.md"), "changed\n");
    git(repo, "add", "README.md");
    git(repo, "commit", "-q", "-m", "docs: bump");
    expect(checkReviewReceipt(repo, "code", undefined, false).ok).toBeFalse();
  });

  test("cli_records and gate spec CLI commands handle valid and invalid invocations", async () => {
    const repo = newRepository();
    const model = await modelFor(repo);
    writeConfig(repo, { packs: ["persona.indy", "workflow.memory"], memory: { project: "demo" } });
    mkdirSync(join(repo, "docs/v2/active"), { recursive: true });
    writeFileSync(join(repo, SPEC), CLEAN_SPEC);
    writeFileSync(join(repo, "review.json"), JSON.stringify({ rules_checked: ["SPEC-DIM"], findings: [] }));
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "chore: setup");

    const prevCwd = process.cwd();
    try {
      process.chdir(repo);
      expect(rulesCommand(repo, ["--spec", SPEC])).toBe(0);
      expect(rulesCommand(repo, ["--json"])).toBe(0);
      expect(() => rulesCommand(repo, ["unexpected"])).toThrow("[ORLY-RULES-001]");
      expect(reviewCommand(repo, ["--spec", SPEC, "--input", "review.json"])).toBe(0);
      expect(reviewCommand(repo, ["--input", "review.json"])).toBe(0);
      expect(() => reviewCommand(repo, ["extra"])).toThrow("[ORLY-REVIEW-001]");
      expect(await noteCommand(model, repo, ["ship it", "--trigger", "schema/**", "--adr", "https://example.com"])).toBe(0);
      // Re-record spec review after noteCommand updated Discovery so the receipt stays fresh.
      expect(reviewCommand(repo, ["--spec", SPEC, "--input", "review.json"])).toBe(0);
      expect(() => overrideCommand(repo, [])).toThrow("override requires one criterion name");
      expect(() => overrideCommand(repo, ["spec.scope"])).toThrow("--reason is required");
      expect(overrideCommand(repo, ["spec.scope", "--reason", "approved by owner"])).toBe(0);
      expect(() => proofCommand(repo, [])).toThrow("[ORLY-PROOF-001]");
      mkdirSync(join(repo, "src"), { recursive: true });
      writeFileSync(join(repo, "src/p.test.ts"), `import { expect, test } from "bun:test";\ntest("fails", () => { expect(1).toBe(2); });\n`);
      expect(proofCommand(repo, ["src/p.test.ts", "--test", "fails", "--", process.execPath, "test", "src/p.test.ts"])).toBe(0);
      expect(parseFlags(["--spec", SPEC, "pos"], ["--spec"], "usage")).toEqual({ values: new Map([["--spec", SPEC]]), positional: ["pos"] });
      expect(() => repositoryPath(repo, "../escape")).toThrow("outside this repository");
      // Direct active spec Discovery trigger lookup (without private store record).
      expect(hasDecision(repo, "schema/**", "schema/001.sql")).toBeTrue();
      // Non-active trigger lookup falls through cleanly to spec Discovery scan.
      expect(hasDecision(repo, "other/**", "other/a.ts")).toBeFalse();
    } finally {
      process.chdir(prevCwd);
    }

    expect(isGateName("spec")).toBeTrue();
    expect(isGateName("invalid")).toBeFalse();
    expect(orly(repo, ROOT, "gate", "spec", SPEC, "--require-review").code).toBe(0);
    expect(orly(repo, ROOT, "gate", "spec").code).toBe(1);
    expect(orly(repo, ROOT, "gate", "work", "--require-review").code).toBe(1);
    expect(orly(repo, ROOT, "rules", "--spec", SPEC, "--json").code).toBe(0);
    expect(orly(repo, ROOT, "review", "--spec", SPEC, "--input", "review.json").code).toBe(0);
    expect(() => appendNote(model, repo, { quote: "ok", trigger: "bad\nline", now: new Date() })).toThrow("--trigger takes one non-empty line");
    expect(() => appendNote(model, repo, { quote: "ok", adr: "bad\nline", now: new Date() })).toThrow("--adr takes one non-empty line");
  });
});
