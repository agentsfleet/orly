import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import type { RepoConfig } from "./config";
import { activeSpecs, matchSpecPattern } from "./spec_lint";
import { readSignedRecord, writeSignedRecord } from "./verification_store";

export type TriggerHit = { pattern: string; path: string };
export type DecisionRecord = {
  trigger: string;
  quote: string;
  context?: string;
  adr?: string;
  recorded_at: number;
};

export const MEMORY_PACK = "workflow.memory";
const ALLOWED_MEMORY_DOCS = new Set(["docs/MEMORY.md", ".orly/docs/MEMORY.md"]);
const MEMORY_STOP_PATHS: readonly string[] = [
  "**/SESSION_HANDOFF*.md",
  "SESSION_HANDOFF*.md",
  "**/memory/*.md",
  "memory/*.md",
  "**/MEMORY.md",
  "MEMORY.md",
  "docs/v*/done/**",
];

const BUCKET = "decisions";
const UTF8 = "utf8";
const decisionSchema = z.object({
  format: z.literal(1),
  trigger: z.string().min(1),
  quote: z.string().min(1),
  context: z.string().optional(),
  adr: z.string().optional(),
  recorded_at: z.number().int().nonnegative(),
}).strict();

export function matchedTriggers(stopPaths: readonly string[], changed: readonly string[]): TriggerHit[] {
  const hits: TriggerHit[] = [];
  for (const path of changed) {
    const pattern = stopPaths.find((candidate) => matchSpecPattern(candidate, path));
    if (pattern) hits.push({ pattern, path });
  }
  return hits;
}

export function saveDecision(root: string, decision: DecisionRecord): void {
  const payload = decisionSchema.parse({ format: 1, ...decision });
  writeSignedRecord(root, BUCKET, decision.trigger, payload);
}

export function hasDecision(root: string, pattern: string, path: string): boolean {
  for (const key of [path, pattern]) {
    if (readSignedRecord(root, BUCKET, key, decisionSchema)) return true;
  }
  return hasSpecDecision(root, pattern, path);
}

// Evaluate both repository-configured triggers.stop_paths (on all changed files)
// and automatic workflow.memory stop paths (on added/modified files only, so
// deleting historical archives always passes).
export function undecidedTriggers(
  root: string,
  config: RepoConfig | undefined,
  changed: readonly string[],
  addedOrModified: readonly string[],
): { active: boolean; hits: TriggerHit[] } {
  const stopPaths = config?.triggers?.stop_paths ?? [];
  const memoryActive = Boolean(config?.packs.includes(MEMORY_PACK));
  if (stopPaths.length === 0 && !memoryActive) return { active: false, hits: [] };

  const configuredHits = matchedTriggers(stopPaths, changed);
  const memoryCandidates = memoryActive ? addedOrModified.filter((path) => !ALLOWED_MEMORY_DOCS.has(path)) : [];
  const memoryHits = memoryActive ? matchedTriggers(MEMORY_STOP_PATHS, memoryCandidates) : [];

  const seen = new Set<string>();
  const combined: TriggerHit[] = [];
  for (const hit of [...configuredHits, ...memoryHits]) {
    const key = `${hit.pattern}\0${hit.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!hasDecision(root, hit.pattern, hit.path)) combined.push(hit);
  }
  return { active: true, hits: combined };
}

function hasSpecDecision(root: string, pattern: string, path: string): boolean {
  for (const spec of activeSpecs(root)) {
    const text = readFileSync(join(root, spec), UTF8);
    if (text.includes(`[trigger: ${path}]`) || text.includes(`[trigger: ${pattern}]`)) return true;
  }
  return false;
}
