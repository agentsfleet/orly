import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { gitPaths } from "./git_env";
import { parseSpec } from "./spec_lint";
import { ruleBlocks } from "./standards";
import { defaultMergeBase, TEST_PATH } from "./surfaces";

export type RoutedRule = {
  id: string;
  standard: string;
  statement: string;
  applies_to: string;
  checked_by: string;
  mode: "mechanical" | "review";
};

export type RouteReport = {
  files: string[];
  standards: string[];
  mechanical: RoutedRule[];
  review: RoutedRule[];
};

type PathMatcher = { test: (file: string) => boolean; standards: readonly string[] };

const UTF8 = "utf8";
const MECHANICAL_CHECKER = /^(?:gate:|linter:|clippy\b|`docs\.language`)/i;
const SPEC_PATH = /^docs\/v\d+(?:\.\d+)*\/(?:pending|active|done)\/.*\.md$/;

const PATH_MATCHERS: readonly PathMatcher[] = [
  { test: (file) => /\.rs$/.test(file), standards: ["languages/rust.md", "code.md", "tests.md"] },
  { test: (file) => /\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(file), standards: ["languages/typescript.md", "code.md"] },
  { test: (file) => /\.go$/.test(file), standards: ["languages/go.md", "code.md"] },
  { test: (file) => /\.py$/.test(file), standards: ["languages/python.md", "code.md"] },
  { test: (file) => /\.(?:sh|bash)$/.test(file), standards: ["languages/shell.md", "code.md"] },
  { test: (file) => /\.sql$/.test(file) || /(?:^|\/)migrations?(?:\/|\.)/.test(file), standards: ["domains/sql.md"] },
  { test: (file) => /(?:^|\/)[^/]*(?:auth|token|session|oauth|credential)[^/]*$/i.test(file) || file === "docs/AUTH.md", standards: ["domains/auth.md"] },
  { test: (file) => /(?:^|\/)(?:http|routes?|handlers?|api|openapi)[^/]*(?:\/|$)/i.test(file), standards: ["domains/http.md", "domains/http-responses.md", "domains/http-surface.md"] },
  { test: (file) => /(?:^|\/)[^/]*(?:log|metric|trace|observ)[^/]*$/i.test(file), standards: ["domains/logging.md"] },
  { test: (file) => TEST_PATH.test(file), standards: ["tests.md"] },
  { test: (file) => file.startsWith("docs/architecture/"), standards: ["domains/architecture.md", "docs.md"] },
  { test: (file) => SPEC_PATH.test(file), standards: ["spec.md"] },
  { test: (file) => /(?:^|\/)changelog\.md$/i.test(file), standards: ["changelog.md"] },
  { test: (file) => /\.mdx$/.test(file), standards: ["languages/mdx.md", "docs.md"] },
  { test: (file) => /\.md$/.test(file) && !SPEC_PATH.test(file), standards: ["docs.md", "docs-pages.md"] },
];

export function standardsRoot(root: string): string {
  const installed = join(root, ".orly", "standards");
  return existsSync(installed) ? installed : join(root, "standards");
}

export function diffFilesForRules(root: string, base = defaultMergeBase(root)): string[] {
  const committed = base ? gitPaths(root, ["diff", "--name-only", "-z", `${base}..HEAD`], true) : [];
  const working = gitPaths(root, ["status", "--porcelain=v1", "-z", "--no-renames", "-uall"], true).map((entry) => entry.slice(3));
  return [...new Set([...committed, ...working])].sort();
}

export function specFilesForRules(root: string, specPath: string): { files: string[]; explicitRuleIds: string[] } {
  const parsed = parseSpec(readFileSync(join(root, specPath), UTF8));
  const files = [...new Set(parsed.filesChanged.flatMap((row) => row.patterns))].sort();
  return { files, explicitRuleIds: parsed.applicableRules };
}

export function routeRules(
  root: string,
  files: string[],
  explicitRuleIds: readonly string[] = [],
  includeMemory = false,
): RouteReport {
  const dir = standardsRoot(root);
  const matched = new Set<string>();
  for (const file of files) {
    for (const matcher of PATH_MATCHERS) {
      if (matcher.test(file)) {
        for (const standard of matcher.standards) matched.add(standard);
      }
    }
  }
  if (includeMemory) matched.add("memory.md");

  const byId = new Map<string, RoutedRule>();
  const loadedStandards: string[] = [];
  for (const standard of [...matched].sort()) {
    const path = join(dir, standard);
    if (!existsSync(path)) continue;
    loadedStandards.push(standard);
    for (const block of ruleBlocks(readFileSync(path, UTF8))) {
      byId.set(block.id, toRoutedRule(standard, block));
    }
  }
  addExplicitRules(dir, explicitRuleIds, byId, loadedStandards);
  const all = [...byId.values()].sort((left, right) => left.id.localeCompare(right.id));
  return {
    files: [...files].sort(),
    standards: [...new Set(loadedStandards)].sort(),
    mechanical: all.filter((rule) => rule.mode === "mechanical"),
    review: all.filter((rule) => rule.mode === "review"),
  };
}

export function formatRulesReport(report: RouteReport): string {
  const total = report.mechanical.length + report.review.length;
  const lines = [
    `🔆 rules (${report.files.length} file(s) → ${report.standards.length} standard(s), ${total} rule(s))`,
    `   Standards: ${report.standards.length > 0 ? report.standards.join(", ") : "none"}`,
    `   🟢 mechanical (${report.mechanical.length}): ${report.mechanical.map((rule) => rule.id).join(", ") || "none"}`,
    `   🟡 review (${report.review.length}):`,
    ...report.review.map((rule) => `      • ${rule.id} (${rule.standard}) — ${rule.statement}`),
  ];
  return lines.join("\n");
}

function addExplicitRules(dir: string, ids: readonly string[], byId: Map<string, RoutedRule>, loaded: string[]): void {
  const missing = new Set(ids.filter((id) => !byId.has(id)));
  if (missing.size === 0 || !existsSync(dir)) return;
  for (const standard of [...new Bun.Glob("**/*.md").scanSync({ cwd: dir, onlyFiles: true })].sort()) {
    const path = join(dir, standard);
    for (const block of ruleBlocks(readFileSync(path, UTF8))) {
      if (!missing.has(block.id)) continue;
      byId.set(block.id, toRoutedRule(standard, block));
      loaded.push(standard);
      missing.delete(block.id);
    }
  }
}

function toRoutedRule(standard: string, block: ReturnType<typeof ruleBlocks>[number]): RoutedRule {
  const checkedBy = block.fields["Checked by"] ?? "review";
  return {
    id: block.id,
    standard,
    statement: block.statement,
    applies_to: block.fields["Applies to"] ?? "",
    checked_by: checkedBy,
    mode: MECHANICAL_CHECKER.test(checkedBy) ? "mechanical" : "review",
  };
}
