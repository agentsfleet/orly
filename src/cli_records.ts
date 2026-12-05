import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { realpathSync } from "node:fs";

import { readConfigSync } from "./config";
import { recordOverride } from "./gates";
import { isBelow, OrlyError, type RulesModel } from "./model";
import { appendNote } from "./note";
import { recordProof } from "./proof";
import { recordReview } from "./review_receipt";
import { diffFilesForRules, formatRulesReport, routeRules, specFilesForRules } from "./rule_router";

const PASS_GLYPH = "🟢";
const JSON_INDENT = 2;
const REASON_FLAG = "--reason";
const TEST_FLAG = "--test";
const CONTEXT_FLAG = "--context";
const SPEC_FLAG = "--spec";
const TRIGGER_FLAG = "--trigger";
const ADR_FLAG = "--adr";
const INPUT_FLAG = "--input";
const JSON_FLAG = "--json";
const COMMAND_SEPARATOR = "--";
const MEMORY_PACK = "workflow.memory";

const PROOF_USAGE = "[ORLY-PROOF-001] usage: orly proof <TEST_FILE> --test <NAME> -- <COMMAND>...";
const NOTE_USAGE = "[ORLY-NOTE-001] usage: orly note \"<QUOTE>\" [--context \"<TEXT>\"] [--spec <PATH>] [--trigger <PATTERN>] [--adr <URL>]";
const RULES_USAGE = "[ORLY-RULES-001] usage: orly rules [--spec <PATH>] [--json]";
const REVIEW_USAGE = "[ORLY-REVIEW-001] usage: orly review [--spec <PATH>] [--input <FILE>]";

export function proofCommand(root: string, args: string[]): number {
  const separator = args.indexOf(COMMAND_SEPARATOR);
  const command = separator < 0 ? [] : args.slice(separator + 1);
  const { values, positional } = parseFlags(separator < 0 ? args : args.slice(0, separator), [TEST_FLAG], PROOF_USAGE);
  const test = values.get(TEST_FLAG);
  if (positional.length !== 1 || !test || command.length === 0) throw new OrlyError(PROOF_USAGE);
  const file = repositoryPath(root, positional[0] ?? "");
  const recorded = recordProof(root, file, test, command);
  console.log(`${PASS_GLYPH} fail-before proof recorded for ${file} › ${test}`);
  console.log(`   ${recorded.failing_line}`);
  console.log(`   ran ${recorded.revision.slice(0, 12)}${recorded.mutation ? " with the code changes shown by git diff HEAD" : " with its code unchanged"}`);
  return 0;
}

export async function noteCommand(model: RulesModel, root: string, args: string[]): Promise<number> {
  const { values, positional } = parseFlags(args, [CONTEXT_FLAG, SPEC_FLAG, TRIGGER_FLAG, ADR_FLAG], NOTE_USAGE);
  if (positional.length !== 1) throw new OrlyError(NOTE_USAGE);
  const spec = values.get(SPEC_FLAG);
  const context = values.get(CONTEXT_FLAG);
  const trigger = values.get(TRIGGER_FLAG);
  const adr = values.get(ADR_FLAG);
  const written = await appendNote(model, root, {
    quote: positional[0] ?? "",
    now: new Date(),
    ...(context === undefined ? {} : { context }),
    ...(spec === undefined ? {} : { spec: repositoryPath(root, spec) }),
    ...(trigger === undefined ? {} : { trigger }),
    ...(adr === undefined ? {} : { adr }),
  });
  const where = written.spec ? `${written.spec} Discovery` : `trigger ${written.trigger ?? ""}`;
  console.log(`${PASS_GLYPH} noted in ${where}:\n${written.line}`);
  return 0;
}

export function rulesCommand(root: string, args: string[]): number {
  const json = args.includes(JSON_FLAG);
  const filtered = args.filter((arg) => arg !== JSON_FLAG);
  const { values, positional } = parseFlags(filtered, [SPEC_FLAG], RULES_USAGE);
  if (positional.length > 0) throw new OrlyError(RULES_USAGE);
  const spec = values.get(SPEC_FLAG);
  const config = readConfigSync(root);
  const includeMemory = Boolean(config?.packs.includes(MEMORY_PACK));
  const target = spec ? specFilesForRules(root, repositoryPath(root, spec)) : { files: diffFilesForRules(root), explicitRuleIds: [] };
  const report = routeRules(root, target.files, target.explicitRuleIds, includeMemory);
  console.log(json ? JSON.stringify(report, undefined, JSON_INDENT) : formatRulesReport(report));
  return 0;
}

export function reviewCommand(root: string, args: string[]): number {
  const { values, positional } = parseFlags(args, [SPEC_FLAG, INPUT_FLAG], REVIEW_USAGE);
  if (positional.length > 0) throw new OrlyError(REVIEW_USAGE);
  const spec = values.get(SPEC_FLAG);
  const inputFile = values.get(INPUT_FLAG);
  const inputJson = inputFile ? readFileSync(resolve(process.cwd(), inputFile), "utf8") : readFileSync(0, "utf8");
  const recorded = recordReview(root, {
    kind: spec ? "spec" : "code",
    ...(spec ? { specPath: repositoryPath(root, spec) } : {}),
    inputJson,
  });
  const clean = recorded.blockers === 0 && recorded.majors === 0;
  console.log(`${clean ? PASS_GLYPH : "🔴"} ${recorded.kind} review receipt recorded for ${recorded.target} (${recorded.rules_checked.length} rule(s), ${recorded.blockers} blocker(s), ${recorded.majors} major(s), ${recorded.nits} nit(s))`);
  return clean ? 0 : 1;
}

export function overrideCommand(root: string, args: string[]): number {
  const criterion = args.find((argument) => !argument.startsWith("-")) ?? "";
  if (!criterion) throw new OrlyError("override requires one criterion name");
  const index = args.indexOf(REASON_FLAG);
  const reason = (index < 0 ? undefined : args[index + 1])?.trim();
  if (!reason) throw new OrlyError(`${REASON_FLAG} is required and must not be empty — an override without a reason is not a record`);
  recordOverride(root, criterion, reason);
  console.log(`🟡 recorded override of ${criterion} as an empty commit — it rides the branch into the PR`);
  return 0;
}

export function parseFlags(args: string[], flags: string[], usage: string): { values: Map<string, string>; positional: string[] } {
  const values = new Map<string, string>();
  const positional: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index] ?? "";
    if (!argument.startsWith("-")) { positional.push(argument); continue; }
    const value = args[++index];
    if (!flags.includes(argument) || values.has(argument) || value === undefined || value.startsWith("-")) throw new OrlyError(usage);
    values.set(argument, value);
  }
  return { values, positional };
}

export function repositoryPath(root: string, path: string): string {
  const resolvedRoot = realpathSync(root);
  const target = resolve(realpathSync(process.cwd()), path);
  const inside = relative(resolvedRoot, target);
  if (!inside || !isBelow(target, resolvedRoot)) throw new OrlyError(`${path} is outside this repository`);
  return inside;
}
