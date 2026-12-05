import { existsSync, lstatSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { gitOutput, gitPaths } from "./git_env";
import { specFillFindings } from "./spec_fill";

export const SPEC_MAX_LINES = 500;

export type FilesChangedRow = { raw: string; patterns: string[]; action: string; conditional: boolean };
export type ParsedSection = { number: number; line: number; gated: boolean };
export type ParsedDimension = { id: string; line: number; hasTest: boolean };
export type ParsedFailureMode = { mode: string; line: number; hasTest: boolean };
export type ParsedSpec = {
  lineCount: number;
  readFirst: string[];
  filesChanged: FilesChangedRow[];
  sections: ParsedSection[];
  dimensions: ParsedDimension[];
  failureModes: ParsedFailureMode[];
  unresolvedQuestions: number[];
  applicableRules: string[];
};
export type SpecLintResult = { ok: boolean; findings: string[]; parsed: ParsedSpec };

const ACTIVE_SPECS = "docs/v*/active/*.md";
const UTF8 = "utf8";
const NEWLINE = /\r?\n/;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;
const H2 = /^##[ \t]+(.+)$/;
const SECTION_HEADING = /^###[ \t]+§(\d+)\b/;
const DIMENSION_LINE = /^\s*-\s+\*\*Dimension\s+([0-9]+(?:\.[0-9]+)*)\*\*(.*)$/;
const BACKTICK_TOKEN = /`([^`]+)`/g;
const RULE_ID = /\b[A-Z][A-Z0-9-]{2,}\b/g;
const UNRESOLVED_QUESTION = /\[\?\](?!:gate\b)/;
const GATED_MARKER = /\[\?:gate\b/;
const NON_TEST = /^(?:n\/a|none|tbd|-|—)$/i;
const PATH_EXTENSION = /\.(?:ts|tsx|js|jsx|mjs|cjs|rs|go|py|sh|bash|sql|md|mdx|json|toml|yml|yaml|mk|txt|tsv|css|html|Dockerfile)$/i;

export function parseSpec(text: string): ParsedSpec {
  const lines = text.split(NEWLINE);
  const readFirst: string[] = [];
  const filesChanged: FilesChangedRow[] = [];
  const sections: ParsedSection[] = [];
  const dimensions: ParsedDimension[] = [];
  const failureModes: ParsedFailureMode[] = [];
  const unresolvedQuestions: number[] = [];
  const applicableRules = new Set<string>();
  let fence = "";
  let heading = "";
  let currentSection: ParsedSection | undefined;

  for (const [index, line] of lines.entries()) {
    const number = index + 1;
    const marker = FENCE.exec(line)?.[1] ?? "";
    if (fence) {
      if (marker.startsWith(fence)) fence = "";
      continue;
    }
    if (marker) { fence = marker; continue; }

    const h2 = H2.exec(line);
    if (h2) { heading = (h2[1] ?? "").trim().toLowerCase(); currentSection = undefined; continue; }

    const sec = SECTION_HEADING.exec(line);
    if (sec) {
      currentSection = { number: Number(sec[1]), line: number, gated: false };
      sections.push(currentSection);
      continue;
    }
    if (currentSection && GATED_MARKER.test(line)) currentSection.gated = true;
    if (UNRESOLVED_QUESTION.test(line) && !GATED_MARKER.test(line)) unresolvedQuestions.push(number);

    if (heading.includes("read these first") || heading.startsWith("read first")) collectReadFirst(line, readFirst);
    else if (heading.startsWith("files changed")) collectFilesRow(line, filesChanged);
    else if (heading.startsWith("applicable rules")) collectRuleIds(line, applicableRules);
    else if (heading.startsWith("failure modes")) collectFailureRow(line, number, failureModes);

    const dim = DIMENSION_LINE.exec(line);
    if (dim) dimensions.push({ id: dim[1] ?? "", line: number, hasTest: hasTestReference(dim[2] ?? "") });
  }
  return { lineCount: lines.length, readFirst, filesChanged, sections, dimensions, failureModes, unresolvedQuestions, applicableRules: [...applicableRules].sort() };
}

export function lintSpec(root: string, specPath: string): SpecLintResult {
  const full = join(root, specPath);
  if (!lstatSync(full, { throwIfNoEntry: false })?.isFile()) {
    const empty = parseSpec("");
    return { ok: false, findings: [`${specPath}: spec file does not exist`], parsed: empty };
  }
  const text = readFileSync(full, UTF8);
  const parsed = parseSpec(text);
  const findings: string[] = [];

  for (const fill of specFillFindings(specPath, text)) findings.push(`${fill.file}:${fill.line} ${fill.message}`);
  if (parsed.lineCount > SPEC_MAX_LINES) findings.push(`${specPath}: ${parsed.lineCount} lines exceeds SPEC-SIZE limit of ${SPEC_MAX_LINES}`);
  if (parsed.filesChanged.length === 0) findings.push(`${specPath}: missing Files Changed rows (SPEC-FILES)`);

  const created = parsed.filesChanged.filter((row) => /^create\b/i.test(row.action)).flatMap((row) => row.patterns);
  for (const ref of parsed.readFirst) {
    if (created.some((pattern) => matchSpecPattern(pattern, ref))) continue;
    if (!existsSync(join(root, ref))) findings.push(`${specPath}: Read-First path missing on disk: ${ref} (SPEC-READ)`);
  }
  checkSectionOrder(specPath, parsed.sections, findings);
  for (const dim of parsed.dimensions) {
    if (!dim.hasTest) findings.push(`${specPath}:${dim.line}: Dimension ${dim.id} names no test (SPEC-DIM)`);
  }
  for (const mode of parsed.failureModes) {
    if (!mode.hasTest) findings.push(`${specPath}:${mode.line}: Failure Mode "${mode.mode}" names no test (SPEC-FAIL)`);
  }
  for (const line of parsed.unresolvedQuestions) findings.push(`${specPath}:${line}: unresolved [?] marker (SPEC-GOLDEN)`);
  return { ok: findings.length === 0, findings, parsed };
}

export function activeSpecs(root: string): string[] {
  return [...new Bun.Glob(ACTIVE_SPECS).scanSync({ cwd: root, onlyFiles: true })].sort();
}

export function specScopeGaps(root: string, changedPaths: string[], base?: string): { specs: string[]; outOfScope: string[] } {
  const active = activeSpecs(root);
  const closed = active.length === 0 && base ? closedBranchSpecs(root, base) : [];
  const scopedSpecs: string[] = [];
  const allowed: string[] = [];
  const entries = active.length > 0
    ? active.map((spec) => ({ spec, text: readFileSync(join(root, spec), UTF8) }))
    : closed;
  for (const { spec, text } of entries) {
    const parsed = parseSpec(text);
    if (parsed.filesChanged.length === 0) continue;
    scopedSpecs.push(spec);
    allowed.push(spec, `docs/v*/pending/${basename(spec)}`, `docs/v*/active/${basename(spec)}`);
    for (const row of parsed.filesChanged) allowed.push(...row.patterns);
  }
  if (scopedSpecs.length === 0) return { specs: [], outOfScope: [] };
  const outOfScope = changedPaths.filter((path) => !allowed.some((pattern) => matchSpecPattern(pattern, path)));
  return { specs: scopedSpecs, outOfScope };
}

// A spec opened on this branch (CHORE(open)) and removed at CHORE(close) under
// workflow.memory still locks the branch's Files Changed scope; deleting an
// unrelated legacy file that already sat on base does not.
function closedBranchSpecs(root: string, base: string): Array<{ spec: string; text: string }> {
  const opened = gitPaths(root, ["log", "--diff-filter=A", "--name-only", "-z", "--pretty=format:", `${base}..HEAD`, "--", "docs/v*/active/*.md"], true);
  const specs = [...new Set(opened)].sort();
  const entries: Array<{ spec: string; text: string }> = [];
  for (const spec of specs) {
    const commit = gitOutput(root, ["log", "--diff-filter=AM", "-n", "1", "--format=%H", `${base}..HEAD`, "--", spec]);
    if (!commit) continue;
    const text = gitOutput(root, ["show", `${commit}:${spec}`]);
    if (text) entries.push({ spec, text });
  }
  return entries;
}

// Expand shell-style brace lists (`a/{b,c}.rs` -> `a/b.rs`, `a/c.rs`) recursively.
export function expandBracePattern(pattern: string): string[] {
  const match = /\{([^{}]+)\}/.exec(pattern);
  if (!match) return [pattern];
  const prefix = pattern.slice(0, match.index);
  const suffix = pattern.slice(match.index + match[0].length);
  return (match[1] ?? "").split(",").flatMap((part) => expandBracePattern(`${prefix}${part.trim()}${suffix}`));
}

export function matchSpecPattern(rawPattern: string, filePath: string): boolean {
  const target = filePath.replace(/^\.\//, "");
  const normalized = rawPattern.trim().replace(/^\.\//, "").replace(/<[^>/]+>/g, "*");
  if (!normalized || normalized.startsWith("~/")) return false;
  if (normalized.endsWith("/")) return target.startsWith(normalized);
  if (normalized === target) return true;
  return new Bun.Glob(normalized).match(target);
}

function collectReadFirst(line: string, out: string[]): void {
  let previous = "";
  for (const match of line.matchAll(BACKTICK_TOKEN)) {
    const token = (match[1] ?? "").trim();
    if (!looksLikeRepoPath(token)) continue;
    for (const expanded of expandBracePattern(token)) {
      const resolved = resolveRelativeShorthand(expanded, previous);
      out.push(resolved);
      if (resolved.includes("/")) previous = resolved;
    }
  }
}

function collectFilesRow(line: string, out: FilesChangedRow[]): void {
  const cells = tableCells(line);
  if (!cells || cells.length < 2) return;
  const raw = cells[0] ?? "";
  const action = (cells[1] ?? "").trim();
  if (/^file$/i.test(raw) || /^none$/i.test(action) || raw.includes("~/")) return;
  const tokens = [...raw.matchAll(BACKTICK_TOKEN)].map((match) => (match[1] ?? "").trim()).filter(looksLikeRepoPath);
  if (tokens.length === 0) return;
  const patterns: string[] = [];
  let previous = "";
  for (const token of tokens) {
    for (const expanded of expandBracePattern(token)) {
      const resolved = resolveRelativeShorthand(expanded, previous);
      patterns.push(resolved);
      if (resolved.includes("/")) previous = resolved;
    }
  }
  out.push({ raw, patterns, action, conditional: /only if|fallback|after /i.test(action) });
}

function collectFailureRow(line: string, lineNumber: number, out: ParsedFailureMode[]): void {
  const cells = tableCells(line);
  if (!cells || cells.length < 2) return;
  const mode = cells[0] ?? "";
  if (/^mode$/i.test(mode)) return;
  const testCell = (cells.at(-1) ?? "").replaceAll("`", "").trim();
  out.push({ mode, line: lineNumber, hasTest: testCell.length > 0 && !NON_TEST.test(testCell) });
}

function collectRuleIds(line: string, out: Set<string>): void {
  for (const match of line.matchAll(RULE_ID)) out.add(match[0]);
}

function checkSectionOrder(specPath: string, sections: ParsedSection[], findings: string[]): void {
  let previous = 0;
  for (const section of sections) {
    if (section.number <= previous) {
      findings.push(`${specPath}:${section.line}: section §${section.number} is out of order after §${previous} (SPEC-ORDER)`);
    }
    previous = section.number;
  }
}

function tableCells(line: string): string[] | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return undefined;
  const cells = trimmed.slice(1, -1).split("|").map((cell) => cell.trim());
  if (cells.every((cell) => /^:?-{2,}:?$/.test(cell))) return undefined;
  return cells;
}

function hasTestReference(tail: string): boolean {
  return /\bTest\s+`[^`]+`|\bTest\s+[A-Za-z0-9_]+(?:_[A-Za-z0-9_]+|::[A-Za-z0-9_]+)|(?:→|->)\s*`[^`]+`/.test(tail);
}

function looksLikeRepoPath(token: string): boolean {
  if (!token || /\s/.test(token) || token.startsWith("~/") || token.startsWith("/") || token.startsWith("http")) return false;
  return token.includes("/") || PATH_EXTENSION.test(token);
}

// A row like `` `a/b/track/mod.rs` and `track/resolve.rs` `` repeats the tail
// directory `track/`; splice the prefix before `track/` onto the shorthand.
function resolveRelativeShorthand(token: string, previous: string): string {
  if (!previous) return token;
  const first = token.split("/")[0] ?? "";
  if (!first) return token;
  const anchor = previous.indexOf(`/${first}/`);
  if (anchor >= 0) return `${previous.slice(0, anchor + 1)}${token}`;
  if (!token.includes("/") && previous.includes("/")) return `${previous.slice(0, previous.lastIndexOf("/") + 1)}${token}`;
  return token;
}
