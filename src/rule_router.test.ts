import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { cleanupTemporaryDirectories, git, newRepository, ROOT } from "./gates_test_support";
import { diffFilesForRules, formatRulesReport, routeRules, specFilesForRules, standardsRoot } from "./rule_router";

afterEach(cleanupTemporaryDirectories);

describe("rule_router", () => {
  test("routes 120 mixed files in one deduplicated pass and splits mechanical vs review rules", () => {
    const files = [
      ...Array.from({ length: 100 }, (_, index) => `ui/src/component_${index}.tsx`),
      "rustd/crates/app/src/lib.rs",
      "go/cmd/server.go",
      "scripts/helper.py",
      "scripts/deploy.sh",
      "schema/001_init.sql",
      "rustd/src/auth/token.rs",
      "rustd/src/http/routes.rs",
      "rustd/src/observability/metrics.rs",
      "src/feature.test.ts",
      "docs/architecture/overview.md",
      "docs/v2/pending/M01_001.md",
      "docs/CHANGELOG.md",
      "docs/guide.mdx",
      "docs/HOWTO.md",
    ];
    const report = routeRules(ROOT, files, ["PR-REVIEW", "NONEXISTENT-RULE"], true);
    expect(report.files).toHaveLength(114);
    expect(report.standards).toContain("languages/typescript.md");
    expect(report.standards).toContain("languages/rust.md");
    expect(report.standards).toContain("languages/go.md");
    expect(report.standards).toContain("languages/python.md");
    expect(report.standards).toContain("languages/shell.md");
    expect(report.standards).toContain("domains/sql.md");
    expect(report.standards).toContain("domains/auth.md");
    expect(report.standards).toContain("domains/http.md");
    expect(report.standards).toContain("domains/logging.md");
    expect(report.standards).toContain("domains/architecture.md");
    expect(report.standards).toContain("tests.md");
    expect(report.standards).toContain("spec.md");
    expect(report.standards).toContain("changelog.md");
    expect(report.standards).toContain("languages/mdx.md");
    expect(report.standards).toContain("memory.md");
    expect(report.standards).toContain("pr.md");
    expect(report.mechanical.length).toBeGreaterThan(0);
    expect(report.review.some((rule) => rule.id === "PR-REVIEW")).toBeTrue();

    const formatted = formatRulesReport(report);
    expect(formatted).toContain("🔆 rules (");
    expect(formatted).toContain("🟢 mechanical (");
    expect(formatted).toContain("🟡 review (");
  });

  test("prefers .orly/standards in consumer repositories and handles empty diffs cleanly", () => {
    const repo = newRepository();
    mkdirSync(join(repo, ".orly/standards"), { recursive: true });
    writeFileSync(join(repo, ".orly/standards/code.md"), "# Code\n\n### DEMO-1 — Keep functions short.\n- **Applies to:** all files\n- **Checked by:** review\n- **Bad:** long\n- **Good:** short\n- **Why:** clarity\n");
    expect(standardsRoot(repo)).toBe(join(repo, ".orly/standards"));

    const empty = routeRules(repo, []);
    expect(empty.standards).toEqual([]);
    expect(formatRulesReport(empty)).toContain("Standards: none");
    expect(formatRulesReport(empty)).toContain("🟢 mechanical (0): none");

    writeFileSync(join(repo, "src.ts"), "export const x = 1;\n");
    expect(diffFilesForRules(repo, "")).toContain("src.ts");
    git(repo, "add", "src.ts");
    git(repo, "commit", "-q", "-m", "feat: add src");
    git(repo, "checkout", "-q", "-b", "feat/branch");
    writeFileSync(join(repo, "next.ts"), "export const y = 2;\n");
    git(repo, "add", "next.ts");
    git(repo, "commit", "-q", "-m", "feat: next");
    expect(diffFilesForRules(repo)).toContain("next.ts");

    mkdirSync(join(repo, "docs/v2/pending"), { recursive: true });
    writeFileSync(join(repo, "docs/v2/pending/M1_001.md"), "## Files Changed\n| File | Action | Why |\n|---|---|---|\n| `src/a.ts` | EDIT | fix |\n## Applicable Rules\n- DEMO-1\n");
    expect(specFilesForRules(repo, "docs/v2/pending/M1_001.md")).toEqual({ files: ["src/a.ts"], explicitRuleIds: ["DEMO-1"] });
  });
});
