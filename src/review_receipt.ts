import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { contentDigest } from "./config";
import { gitOutput } from "./git_env";
import { OrlyError } from "./model";
import { readSignedRecord, writeSignedRecord } from "./verification_store";

export type ReviewKind = "spec" | "code";
export type ReviewFinding = z.infer<typeof findingSchema>;
export type RecordedReview = z.infer<typeof receiptSchema>;

const BUCKET = "reviews";
const UTF8 = "utf8";
const CODE_TARGET = "code";

const findingSchema = z.object({
  rule_id: z.string().min(1),
  file: z.string().min(1),
  line: z.number().int().positive(),
  severity: z.enum(["blocker", "major", "nit"]),
  quote: z.string().min(1),
  fix: z.string().min(1),
}).strict();

const inputSchema = z.object({
  rules_checked: z.array(z.string().min(1)).min(1),
  findings: z.array(findingSchema),
}).strict();

const receiptSchema = z.object({
  format: z.literal(1),
  kind: z.enum(["spec", "code"]),
  target: z.string().min(1),
  digest: z.string().min(1),
  rules_checked: z.array(z.string().min(1)).min(1),
  blockers: z.number().int().nonnegative(),
  majors: z.number().int().nonnegative(),
  nits: z.number().int().nonnegative(),
  recorded_at: z.number().int().nonnegative(),
}).strict();

export function recordReview(root: string, options: { kind: ReviewKind; specPath?: string; inputJson: string }): RecordedReview {
  let raw: unknown;
  try { raw = JSON.parse(options.inputJson); }
  catch (error) { throw new OrlyError(`review input must be valid JSON: ${String(error)}`); }
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new OrlyError(`invalid review JSON: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`).join("; ")}`);
  }
  const { target, digest, key } = reviewTarget(root, options.kind, options.specPath);
  const blockers = parsed.data.findings.filter((item) => item.severity === "blocker").length;
  const majors = parsed.data.findings.filter((item) => item.severity === "major").length;
  const nits = parsed.data.findings.filter((item) => item.severity === "nit").length;
  const receipt = receiptSchema.parse({
    format: 1,
    kind: options.kind,
    target,
    digest,
    rules_checked: [...new Set(parsed.data.rules_checked)].sort(),
    blockers,
    majors,
    nits,
    recorded_at: Date.now(),
  });
  writeSignedRecord(root, BUCKET, key, receipt);
  return receipt;
}

export function checkReviewReceipt(
  root: string,
  kind: ReviewKind,
  specPath: string | undefined,
  required: boolean,
): { ok: boolean; detail: string } {
  const { target, digest, key } = reviewTarget(root, kind, specPath);
  const receipt = readSignedRecord(root, BUCKET, key, receiptSchema);
  if (!receipt) {
    const label = kind === "spec" ? `spec ${target}` : `revision ${target.slice(0, 12)}`;
    const command = kind === "spec" ? `orly review --spec ${target}` : "orly review";
    return required
      ? { ok: false, detail: `no review receipt for ${label}; run reviewer and pipe JSON to ${command}` }
      : { ok: true, detail: `reported, not required: no local review receipt for ${label}; record with ${command}` };
  }
  if (receipt.digest !== digest) {
    return { ok: false, detail: `stale ${kind} review receipt (${receipt.digest.slice(0, 16)} != current ${digest.slice(0, 16)}); re-run review` };
  }
  if (receipt.blockers > 0 || receipt.majors > 0) {
    return { ok: false, detail: `${kind} review found ${receipt.blockers} blocker(s) and ${receipt.majors} major(s); resolve and re-run review` };
  }
  return { ok: true, detail: `verified (${receipt.rules_checked.length} rule(s), 0 blockers, 0 majors, ${receipt.nits} nit(s))` };
}

function reviewTarget(root: string, kind: ReviewKind, specPath?: string): { target: string; digest: string; key: string } {
  if (kind === "spec") {
    if (!specPath) throw new OrlyError("spec review requires a spec path");
    const full = join(root, specPath);
    if (!lstatSync(full, { throwIfNoEntry: false })?.isFile()) throw new OrlyError(`${specPath} is not a spec file in this repository`);
    return { target: specPath, digest: contentDigest(readFileSync(full, UTF8)), key: `spec:${specPath}` };
  }
  const head = gitOutput(root, ["rev-parse", "HEAD"]);
  if (!head) throw new OrlyError("cannot resolve HEAD for code review receipt");
  return { target: head, digest: head, key: CODE_TARGET };
}
