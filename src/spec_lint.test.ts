import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { cleanupTemporaryDirectories, git, newRepository } from "./gates_test_support";
import { activeSpecs, expandBracePattern, lintSpec, matchSpecPattern, parseSpec, SPEC_MAX_LINES, specScopeGaps } from "./spec_lint";

afterEach(cleanupTemporaryDirectories);

const VALID_SPEC = `# M99_001: Sample feature

## Implementing agent — read these first

1. \`src/app/mod.ts\` and \`app/helper.ts\`
2. \`src/new_file.ts\` (created below)
3. \`make test\` and \`~/Projects/docs/readme.md\`

## Files Changed (blast radius)

| File | Action | Why |
|------|--------|-----|
| \`docs/v2/active/M99_001.md\` | EDIT | this spec |
| \`src/app/{mod,helper}.ts\` | EDIT | main logic |
| \`src/new_file.ts\` | CREATE | new module |
| \`src/dir/\` | EDIT | directory prefix |
| \`schema/<UTC>_init.sql\` | CREATE, only if needed | conditional schema |
| changelog entry | none | no user change |
| \`~/Projects/docs/changelog.md\` | EDIT | external repo |

## Applicable Rules

- \`tests.md\` — TEST-RACE, TEST-SKIP
- \`code.md\` — NRC, FLL

## Sections

### §1 — First slice

\`\`\`markdown
[?] ignored inside code fence
### §99 ignored inside fence
\`\`\`

- **Dimension 1.1** — happy path → Test \`handles_happy_path\` (unit)

### §2 — Conditional slice

Wait on §1 [?:gate §1].

- **Dimension 2.1** — second path -> \`handles_second_path\`

## Failure Modes

| Mode | Kind | Cause | Handling | Test |
|------|------|-------|----------|------|
| Bad input | failure | empty | return error | \`rejects_empty\` |
`;

describe("spec_lint", () => {
  test("expandBracePattern and matchSpecPattern handle braces, directories, and placeholders", () => {
    expect(expandBracePattern("a/{b,c}/{d,e}.ts")).toEqual(["a/b/d.ts", "a/b/e.ts", "a/c/d.ts", "a/c/e.ts"]);
    expect(matchSpecPattern("src/dir/", "src/dir/nested/a.ts")).toBeTrue();
    expect(matchSpecPattern("schema/<UTC>_init.sql", "schema/20261206_init.sql")).toBeTrue();
    expect(matchSpecPattern("./src/a.ts", "src/a.ts")).toBeTrue();
    expect(matchSpecPattern("~/Projects/docs", "docs/a.md")).toBeFalse();
    expect(matchSpecPattern("", "src/a.ts")).toBeFalse();
  });

  test("lintSpec passes a complete valid spec and parses all sections", () => {
    const repo = newRepository();
    mkdirSync(join(repo, "src/app"), { recursive: true });
    mkdirSync(join(repo, "docs/v2/active"), { recursive: true });
    writeFileSync(join(repo, "src/app/mod.ts"), "export const a = 1;\n");
    writeFileSync(join(repo, "src/app/helper.ts"), "export const b = 2;\n");
    const specPath = "docs/v2/active/M99_001.md";
    writeFileSync(join(repo, specPath), VALID_SPEC);

    const result = lintSpec(repo, specPath);
    expect(result.ok, result.findings.join("\n")).toBeTrue();
    expect(result.parsed.readFirst).toEqual(["src/app/mod.ts", "src/app/helper.ts", "src/new_file.ts"]);
    expect(result.parsed.filesChanged).toHaveLength(5);
    expect(result.parsed.sections.map(({ number, gated }) => ({ number, gated }))).toEqual([
      { number: 1, gated: false },
      { number: 2, gated: true },
    ]);
    expect(result.parsed.applicableRules).toEqual(["FLL", "NRC", "TEST-RACE", "TEST-SKIP"]);
    expect(activeSpecs(repo)).toEqual([specPath]);
  });

  test("lintSpec reports missing file and every structural defect", () => {
    const repo = newRepository();
    expect(lintSpec(repo, "docs/v2/pending/missing.md").ok).toBeFalse();

    const broken = [
      "# M99_002: Broken",
      "",
      "## Read First",
      "- `src/missing.ts` and `missing_sibling.ts`",
      "",
      "## Sections",
      "### §2 — Out of order",
      "- **Dimension 2.1** — no test named here",
      "### §1 — Inverted",
      "Open question [?] unresolved.",
      "{{fill:slot}}",
      "",
      "## Failure Modes",
      "| Mode | Cause | Test |",
      "|---|---|---|",
      "| Crash | boom | N/A |",
      ...Array.from({ length: SPEC_MAX_LINES }, () => "filler"),
    ].join("\n");
    mkdirSync(join(repo, "docs/v2/pending"), { recursive: true });
    const specPath = "docs/v2/pending/M99_002.md";
    writeFileSync(join(repo, specPath), broken);

    const result = lintSpec(repo, specPath);
    expect(result.ok).toBeFalse();
    const joined = result.findings.join("\n");
    expect(joined).toContain("SPEC-FILL");
    expect(joined).toContain("SPEC-SIZE");
    expect(joined).toContain("SPEC-FILES");
    expect(joined).toContain("SPEC-READ");
    expect(joined).toContain("SPEC-ORDER");
    expect(joined).toContain("SPEC-DIM");
    expect(joined).toContain("SPEC-FAIL");
    expect(joined).toContain("SPEC-GOLDEN");
  });

  test("specScopeGaps enforces active and closed spec Files Changed and skips specs without Files Changed", () => {
    const repo = newRepository();
    expect(specScopeGaps(repo, ["src/any.ts"])).toEqual({ specs: [], outOfScope: [] });

    mkdirSync(join(repo, "docs/v2/active"), { recursive: true });
    const specPath = "docs/v2/active/M99_001.md";
    writeFileSync(join(repo, specPath), "# Stub spec without files table\n");
    expect(specScopeGaps(repo, ["src/any.ts"])).toEqual({ specs: [], outOfScope: [] });

    writeFileSync(join(repo, specPath), VALID_SPEC);
    expect(specScopeGaps(repo, ["src/app/mod.ts", "src/dir/x.ts", "schema/123_init.sql", specPath]).outOfScope).toEqual([]);
    expect(specScopeGaps(repo, ["src/app/mod.ts", "src/rogue.ts"]).outOfScope).toEqual(["src/rogue.ts"]);

    // Open spec on a feature branch (CHORE(open)), then delete it on the same
    // branch (CHORE(close)): specScopeGaps still enforces its Files Changed table.
    const base = Bun.spawnSync(["git", "-C", repo, "rev-parse", "HEAD"]).stdout.toString().trim();
    git(repo, "checkout", "-q", "-b", "feat/close");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "chore: open spec");
    rmSync(join(repo, specPath));
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src/rogue.ts"), "export const bad = 1;\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "chore: close spec with rogue file");

    const closed = specScopeGaps(repo, ["src/rogue.ts", specPath], base);
    expect(closed.specs).toEqual([specPath]);
    expect(closed.outOfScope).toEqual(["src/rogue.ts"]);
    expect(parseSpec("no headings").lineCount).toBe(1);
  });
});
