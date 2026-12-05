import type { Coupling, SurfacesConfig } from "./config_validation";

import { OrlyError } from "./model";
import { gitOutput, gitPaths } from "./git_env";

export const DEFAULT_BRANCHES = ["main", "master"];
const ORIGIN_PREFIX = "origin/";
const REMOTE_HEAD_PREFIX = "refs/remotes/origin/";
const SPEC_TREE = /^docs\/v\d+(?:\.\d+)*\//;
export const TEST_PATH = /(^|\/)tests?\/|\.test\.|_test\.|\.spec\.|(^|\/)test_[^/]*\.py$/;
const MARKDOWN = /\.(md|mdx)$/;
// One fixed source-extension set across every repo: handlers (.zig), CLI and
// UI TypeScript, OpenAPI YAML, scripts. A fixed set keeps the check identical
// everywhere instead of drifting per repository.
const SOURCE_EXTENSIONS = /\.(zig|ts|tsx|js|jsx|mjs|py|rs|go|sh|sql|yaml|yml|json|toml)$/;
const BUILD_INPUT = /(^|\/)(?:Makefile|GNUmakefile|Dockerfile|Containerfile)(?:\.[^/]+)?$|(^|\/)bin\/[^/.]+$|\.(?:lock|mk)$/;

export type SurfaceReport = {
  base: string;
  changed: string[];
  code: string[];
  userSurface: string[];
  docs: string[];
};

// Classify the branch diff once per inspection; every criterion reads this
// report instead of running its own git commands.
export function classifyBranch(root: string, surfaces: SurfacesConfig | undefined, mergeBase?: string): SurfaceReport {
  const base = mergeBase || defaultMergeBase(root);
  if (!base) throw new OrlyError("comparison base is unavailable; fetch the target branch and its history before verification");
  const changed = gitPaths(root, ["diff", "--no-ext-diff", "--name-only", "-z", `${base}..HEAD`], true);
  const user = surfaces?.user ?? [];
  const docs = surfaces?.docs ?? [];
  return {
    base,
    changed,
    code: changed.filter(isCode),
    userSurface: changed.filter((path) => isUserSurface(path, user)),
    docs: changed.filter((path) => isDocs(path, docs)),
  };
}

export function isCode(path: string): boolean {
  return !MARKDOWN.test(path) && (SOURCE_EXTENSIONS.test(path) || TEST_PATH.test(path) || BUILD_INPUT.test(path));
}

// User surface: a repository-declared prefix, a real source file, and not a test —
// a test-only change under a user prefix must not demand a docs edit, or the
// gate trains everyone to distrust it.
export function isUserSurface(path: string, prefixes: string[]): boolean {
  if (!prefixes.some((prefix) => path.startsWith(prefix))) return false;
  return isCode(path) && !TEST_PATH.test(path);
}

// Docs: a repository-declared prefix, but never the spec tree — every milestone
// edits its own spec, so counting docs/v*/ would make the check auto-pass.
export function isDocs(path: string, prefixes: string[]): boolean {
  if (SPEC_TREE.test(path)) return false;
  return prefixes.some((prefix) => path.startsWith(prefix));
}

// One sentence per coupling the branch breaks: a path under a `when` prefix
// changed while no path under its `then` prefixes did.
export function couplingGaps(couplings: Coupling[], changed: string[]): string[] {
  return couplings.flatMap(({ when, then }) => {
    const trigger = changed.find((path) => when.some((prefix) => path.startsWith(prefix)));
    if (trigger === undefined || changed.some((path) => then.some((prefix) => path.startsWith(prefix)))) return [];
    return [`${trigger} changed under ${when.join(", ")}, but nothing under ${then.join(", ")} did`];
  });
}

// The short branch name `refs/remotes/origin/HEAD` points to, or "".
export function remoteDefaultBranch(root: string): string {
  const ref = gitOutput(root, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  return ref.startsWith(REMOTE_HEAD_PREFIX) ? ref.slice(REMOTE_HEAD_PREFIX.length) : "";
}

export function defaultMergeBase(root: string): string {
  for (const branch of defaultBranchCandidates(root)) {
    const base = gitOutput(root, ["merge-base", branch, "HEAD"]);
    if (base) return base;
  }
  return "";
}

function defaultBranchCandidates(root: string): string[] {
  const candidates: string[] = [];
  const head = remoteDefaultBranch(root);
  if (head) candidates.push(`${ORIGIN_PREFIX}${head}`);
  for (const name of DEFAULT_BRANCHES) candidates.push(`${ORIGIN_PREFIX}${name}`, name);
  return candidates;
}


