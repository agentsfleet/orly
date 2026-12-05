#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { burst } from "./burst/index";
import { printHelp } from "./cli_help";
import { noteCommand, overrideCommand, proofCommand, repositoryPath, reviewCommand, rulesCommand } from "./cli_records";
import { CONFIG_PATH, localSelection, managedDrift, NOT_INSTALLED, readConfig } from "./config";
import { GateReport, isGateName, runGate, runGates } from "./gates";
import { agentRuntimes, antigravityPresent, defaultHomes, helperSources, missingHelpers } from "./helpers";
import { install, InstallResult } from "./install";
import { isString, messageOf, OrlyError, readJsonObject, RulesModel } from "./model";
import { Renderer } from "./render";
import { verifyRuleset } from "./verify";
import { setupErrors } from "./validation";
import { git } from "./git_env";

const PASS_RESULT = "pass";
const ACCEPT_DIRTY_FLAG = "--accept-dirty";
const REUSE_VERIFICATION_FLAG = "--reuse-verification";
const REQUIRE_REVIEW_FLAG = "--require-review";
const HELP_FLAG = "--help";
const SHORT_HELP_FLAG = "-h";
const PACKAGE_MANIFEST = "package.json";
const FORCE_FLAG = "--force";
const NO_HOOKS_FLAG = "--no-hooks";
const WITH_FLAG = "--with";
const DRY_RUN_FLAG = "--dry-run";
const JSON_FLAG = "--json";
const JSON_INDENT = 2;
const PASS_GLYPH = "🟢";
const FAIL_GLYPH = "🔴";
const PR_GATE = "pr";
const SPEC_GATE = "spec";
const ENGINE_MARKER = "evals/install/run.sh";
const VERIFY_COMMAND = "verify";
const BURST_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const GATE_ERRORS = {
  options: "[ORLY-GATE-001] gate accepts one name (plus <SPEC_PATH> for spec) and only --accept-dirty, --reuse-verification or --require-review",
  reuse: "[ORLY-GATE-002] --reuse-verification requires the named pr gate",
  review: "[ORLY-GATE-003] --require-review applies only to gate spec or gate pr",
  specPath: "[ORLY-GATE-004] gate spec requires one spec path: orly gate spec <SPEC_PATH>",
} as const;
const INSTALL_OPTIONS_ERROR = "[ORLY-INSTALL-001] install accepts only --force, --no-hooks, --with <PACK>, --dry-run and --json";

const { root, arguments: commandArguments } = parseRoot(Bun.argv.slice(2));
process.exit(await execute(root, commandArguments));

async function execute(engineRoot: string, args: string[]): Promise<number> {
  try {
    return await run(await RulesModel.load(engineRoot), args);
  } catch (error) {
    const message = messageOf(error);
    console.error(`orly: ${message}`);
    return 1;
  }
}

async function run(model: RulesModel, args: string[]): Promise<number> {
  const [command, ...rest] = args;
  if (!command || command === HELP_FLAG || command === SHORT_HELP_FLAG) {
    printHelp();
    return command ? 0 : 1;
  }
  if (command === "--version" || command === "-v") return printVersion(model);
  if (command === "doctor") {
    model.validate();
    requireNoArguments(rest, "doctor checks the installed ruleset: orly doctor");
    return doctorGlobal(model);
  }
  if (command === "init") return materialise(model, rest, true);
  if (command === "update") return materialise(model, rest, false);
  if (command === VERIFY_COMMAND) return verify(model, rest);
  if (command === "gate") return gate(model, rest);
  if (command === "override") return overrideCommand(projectRoot(), rest);
  if (command === "burst") return burstCommand(rest);
  if (command === "proof") return proofCommand(projectRoot(), rest);
  if (command === "note") return noteCommand(model, projectRoot(), rest);
  if (command === "rules") return rulesCommand(projectRoot(), rest);
  if (command === "review") return reviewCommand(projectRoot(), rest);
  throw new OrlyError(`unknown command: ${command}`);
}

// Gates leave the working tree unchanged. Eligible verification records live
// privately beneath Git metadata, outside the files a branch publishes.
function gate(model: RulesModel, args: string[]): number {
  if (args.includes(HELP_FLAG) || args.includes(SHORT_HELP_FLAG)) {
    printHelp();
    return 0;
  }
  const acceptDirty = args.includes(ACCEPT_DIRTY_FLAG);
  const reuse = args.includes(REUSE_VERIFICATION_FLAG);
  const requireReview = args.includes(REQUIRE_REVIEW_FLAG);
  const positionals = args.filter((argument) => !argument.startsWith("-"));
  const unknown = args.filter((argument) => argument.startsWith("-") && ![ACCEPT_DIRTY_FLAG, REUSE_VERIFICATION_FLAG, REQUIRE_REVIEW_FLAG].includes(argument));
  const named = positionals[0];
  if (unknown.length > 0 || positionals.length > (named === SPEC_GATE ? 2 : 1)) throw new OrlyError(GATE_ERRORS.options);
  if (named !== undefined && !isGateName(named)) throw new OrlyError(`unknown gate: ${named} (spec, work, verify, pr)`);
  if (reuse && named !== PR_GATE) throw new OrlyError(GATE_ERRORS.reuse);
  if (requireReview && named !== PR_GATE && named !== SPEC_GATE) throw new OrlyError(GATE_ERRORS.review);
  const root = projectRoot();
  if (named === SPEC_GATE && positionals.length !== 2) throw new OrlyError(GATE_ERRORS.specPath);
  const specPath = named === SPEC_GATE ? repositoryPath(root, positionals[1] ?? "") : undefined;
  const reports = named
    ? [runGate(model, root, named, acceptDirty, reuse, { ...(specPath ? { specPath } : {}), ...(requireReview ? { requireReview: true } : {}) })]
    : runGates(model, root, acceptDirty);
  for (const report of reports) printGate(report);
  const allGreen = reports.every((report) => report.ok);
  if (allGreen && (named === undefined || named === PR_GATE)) console.log(`${PASS_GLYPH} PR boundary open — CHORE(close) is the next motion`);
  return allGreen ? 0 : 1;
}

// Ctrl-C and SIGTERM cancel the run instead of killing orly, so every machine
// it started is deleted before it exits.
async function burstCommand(args: string[]): Promise<number> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  for (const signal of BURST_SIGNALS) process.on(signal, cancel);
  try {
    // logging: lane logs and summary lines are the command's output.
    return await burst(args, { root: projectRoot(), env: process.env, fetch, signal: controller.signal, write: (line) => console.log(line) });
  } finally {
    for (const signal of BURST_SIGNALS) process.off(signal, cancel);
  }
}

// The published manifest is the single version source — nothing in the sources
// carries a second copy that could disagree with what was installed.
async function printVersion(model: RulesModel): Promise<number> {
  console.log(await packageVersion(model));
  return 0;
}

async function packageVersion(model: RulesModel): Promise<string> {
  const manifest = await readJsonObject(join(model.root, PACKAGE_MANIFEST));
  if (!isString(manifest.version)) throw new OrlyError(`${PACKAGE_MANIFEST} carries no version string`);
  return manifest.version;
}

// Both verbs materialise the same way: the repository's own `.orly/orly.json`
// names its packs and commands, so neither asks the caller who this repo is.
async function materialise(model: RulesModel, args: string[], isInit: boolean): Promise<number> {
  const requested: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === WITH_FLAG) {
      const value = args[++index];
      if (!value || value.startsWith("-")) throw new OrlyError(`${WITH_FLAG} requires a pack name`);
      requested.push(value);
    } else if (!argument || ![FORCE_FLAG, NO_HOOKS_FLAG, DRY_RUN_FLAG, JSON_FLAG].includes(argument)) throw new OrlyError(INSTALL_OPTIONS_ERROR);
  }
  model.validate();
  const targetRoot = projectRoot();
  const existing = await readConfig(targetRoot);
  if (!isInit && !existing) throw new OrlyError(NOT_INSTALLED);
  // --dry-run changes nothing, and recording an opt-in pack is a change. It
  // still previews as though the pack were taken, so what you see is what the
  // real run would write.
  if (args.includes(DRY_RUN_FLAG)) return preview(model, targetRoot, requested);
  // Otherwise the pack is a property of the repository, recorded before the
  // render rather than passed through it: the next `orly update` in a
  // teammate's clone selects the same set with no flag to remember.
  const result = await install(model, {
    targetRoot,
    requestedPacks: requested,
    force: args.includes(FORCE_FLAG),
    installHooks: !args.includes(NO_HOOKS_FLAG),
    orlyVersion: await packageVersion(model),
  });
  const installed = result.ok ? await readConfig(targetRoot) : undefined;
  const incomplete = installed ? setupErrors(installed) : [];
  if (args.includes(JSON_FLAG)) console.log(JSON.stringify({ ...result, setupErrors: incomplete }, undefined, JSON_INDENT));
  else printInstall(result, incomplete);
  return result.ok ? 0 : 1;
}

function printInstall(result: InstallResult, setupErrors: string[]): void {
  for (const error of result.errors) console.log(`${FAIL_GLYPH} ${error.path}: ${error.message} — ${error.suggestion}`);
  if (!result.ok) return;
  console.log(`${PASS_GLYPH} ${result.written.length} written, ${result.skipped.length} already current (${result.packs.length} packs)`);
  for (const error of setupErrors) console.log(`🟠 setup incomplete: ${error}`);
  if (setupErrors.length > 0) console.log("Then run orly doctor to check the completed setup.");
}

function printGate(report: GateReport): void {
  console.log(`🔆 gate ${report.gate}`);
  for (const result of report.results) {
    const glyph = result.override ? "🟡" : result.status === "passed" ? PASS_GLYPH : result.status === "skipped" || result.status === "not_run" ? "⚪" : FAIL_GLYPH;
    console.log(`   ${glyph} ${result.name} [${result.status}]: ${result.detail}`);
  }
}

function projectRoot(): string {
  const result = git(process.cwd(), ["rev-parse", "--show-toplevel"]);
  if (result.exitCode !== 0) throw new OrlyError(`not inside a Git repository: ${process.cwd()} — run \`git init\` first`);
  return result.stdout.toString().trim();
}

// A repository with no lock reports missing install after helper checks. One
// that has a lock must still match it on disk; which orly version wrote them is
// not checked, because one global orly serves repositories on different pins.
async function doctorGlobal(model: RulesModel): Promise<number> {
  const homes = defaultHomes();
  const targetRoot = projectRoot();
  const config = await readConfig(targetRoot);
  const errors = [...(config ? managedDrift(targetRoot, config) : []), ...missingHelpers(helperSources(model.registry), homes)];
  if (errors.length > 0) {
    for (const error of errors) console.log(`${FAIL_GLYPH} ${error}`);
    return 1;
  }
  const runtimes = agentRuntimes(homes);
  const antigravity = antigravityPresent(homes);
  console.log(runtimes.length === 0
    ? (antigravity
      ? `${PASS_GLYPH} Antigravity detected; gstack and EGM apply to Claude Code and Codex`
      : `${PASS_GLYPH} no agent runtime on this machine; gstack and EGM not checked`)
    : `${PASS_GLYPH} gstack and EGM are installed for ${runtimes.join(" and ")}${antigravity ? "; Antigravity detected" : ""}`);
  if (!config) {
    console.log(`${FAIL_GLYPH} ${NOT_INSTALLED}`);
    return 1;
  }
  const incomplete = setupErrors(config);
  for (const error of incomplete) console.log(`${FAIL_GLYPH} setup incomplete: ${error}`);
  if (incomplete.length > 0) return 1;
  console.log(`${PASS_GLYPH} installed rules match ${CONFIG_PATH}; work and verification commands are declared`);
  return 0;
}

// What init would write, without writing it. Replaces the `render` verb: the
// preview belongs on the command you are about to run, not beside it.
async function preview(model: RulesModel, targetRoot: string, requested: string[] = []): Promise<number> {
  const local = await localSelection(model, targetRoot, requested);
  console.log(await new Renderer(model).renderText(local.packs, local.commands));
  return 0;
}

async function verify(model: RulesModel, args: string[]): Promise<number> {
  requireEngineCheckout(model, VERIFY_COMMAND);
  requireNoArguments(args, "usage: orly verify");
  const checks = await verifyRuleset(model);
  for (const check of checks) console.log(`${check.result === PASS_RESULT ? PASS_GLYPH : FAIL_GLYPH} ${check.name}${check.detail ? `: ${check.detail}` : ""}`);
  return checks.every((check) => check.result === PASS_RESULT) ? 0 : 1;
}

// Ruleset-authoring verbs operate on the engine's own sources and, in sync's
// case, repoint this machine's agent homes at the render. From a published
// payload that render lives in a package cache, so the links would resolve into
// a directory the package manager may delete — the rules would vanish mid-
// session. The marker is a file the payload allowlist deliberately excludes and
// every checkout carries; `.git` would be wrong, since a CI job or an exported
// tree is still the engine and a package cache never is.
function requireEngineCheckout(model: RulesModel, command: string): void {
  if (existsSync(join(model.root, ENGINE_MARKER))) return;
  throw new OrlyError(`orly ${command} edits the ruleset itself and only runs in an orly checkout — from an installed package use \`orly init\`, \`orly update\`, \`orly doctor\`, or \`orly gate\``);
}

function parseRoot(args: string[]): { root: string; arguments: string[] } {
  const index = args.indexOf("--root");
  if (index < 0) return { root: resolve(import.meta.dir, ".."), arguments: args };
  const value = args[index + 1];
  if (!value) throw new OrlyError("--root requires a path");
  return { root: resolve(value), arguments: args.filter((_, position) => position !== index && position !== index + 1) };
}

function requireNoArguments(args: string[], usage: string): void {
  if (args.length > 0) throw new OrlyError(usage);
}
