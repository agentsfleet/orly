import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { contentDigest, type RepoConfig } from "../config";
import { git } from "../git_env";
import { assertWritableInside, EXECUTE_BITS, OrlyError } from "../model";
import type { FileDelete } from "./transaction";

// `git status --porcelain=v1` prints "XY path"; the path starts at column 3.
const STATUS_PREFIX_LENGTH = 3;

// Git holds every committed version, so only an uncommitted change can be lost.
export function uncommittedPaths(root: string, paths: string[]): Set<string> {
  if (paths.length === 0) return new Set();
  const tracked = git(root, ["--literal-pathspecs", "ls-files", "--cached", "--stage", "-v", "-z", "--", ...paths]);
  if (tracked.exitCode !== 0 || tracked.signalCode) throw new OrlyError("cannot prove managed files are tracked");
  const trackedPaths = new Set<string>();
  for (const entry of tracked.stdout.toString().split("\0")) {
    const match = /^H (100644|100755) [a-f0-9]+ 0\t([\s\S]+)$/.exec(entry);
    const path = match?.[2];
    if (!path || !existsSync(join(root, path))) continue;
    const stat = lstatSync(join(root, path));
    // core.fileMode=false hides executable edits from status; cleanup cannot.
    if (stat.isFile() && ((stat.mode & EXECUTE_BITS) !== 0) === (match[1] === "100755")) trackedPaths.add(path);
  }
  const result = git(root, ["--literal-pathspecs", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--", ...paths]);
  if (result.exitCode !== 0 || result.signalCode) throw new OrlyError(`cannot read git status: ${result.stderr.toString().trim()}`);
  return new Set([...paths.filter((path) => !trackedPaths.has(path)), ...result.stdout.toString().split("\0").filter(Boolean).map((entry) => entry.slice(STATUS_PREFIX_LENGTH))]);
}

// Managed paths this version no longer ships; clean ones are deleted.
export function migrationDeletes(root: string, config: RepoConfig, destinations: Set<string>): FileDelete[] {
  const obsolete = config.managed.filter((path) => !destinations.has(path) && path !== "AGENTS.md");
  for (const path of obsolete) assertWritableInside(root, path, "migration source");
  const present = obsolete.filter((path) => existsSync(join(root, path)));
  const dirty = uncommittedPaths(root, present);
  const conflicts = present.filter((path) => dirty.has(path));
  if (conflicts.length) throw new OrlyError(`migration conflict: ${conflicts.join(", ")} has uncommitted changes; commit or stash them before updating`);
  return present.map((path) => ({ path, before: contentDigest(readFileSync(join(root, path))) }));
}
