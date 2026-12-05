import { existsSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

import type { JsonObject } from "./model";

export function validateRelativePath(value: unknown, label: string, errors: string[]): void {
  if (!isString(value) || value.length === 0) {
    errors.push(`${label} must be a string`);
    return;
  }
  if (isAbsolute(value) || relative(".", value).split(/[\\/]/).includes("..")) errors.push(`${label} must stay below the output root: ${value}`);
}

export function commandSetupErrors(commands: Record<string, string[][]>): string[] {
  const errors: string[] = [];
  // `conform` is optional: a repository whose pre-commit hook already runs its
  // own fast checks declares none, and `orly gate work` checks configuration.
  if (!Object.keys(commands).some((name) => /^verify\..+/.test(name) && commands[name]?.length)) {
    errors.push("declare at least one verify.* command in .orly/orly.json (for example, verify.unit or verify.docs)");
  }
  return errors;
}

export function memorySetupErrors(packs: readonly string[], memory: { project: string } | undefined): string[] {
  if (packs.includes("workflow.memory") && !memory?.project) {
    return ["workflow.memory requires memory.project in .orly/orly.json"];
  }
  return [];
}

export function setupErrors(config: { commands: Record<string, string[][]>; packs: readonly string[]; memory?: { project: string } }): string[] {
  return [...commandSetupErrors(config.commands), ...memorySetupErrors(config.packs, config.memory)];
}

export function validateActiveRule(
  key: string,
  rule: JsonObject,
  root: string,
  errors: string[],
): void {
  if (rule.decision === "mechanical") {
    validateMechanicalRule(key, rule, root, errors);
    return;
  }
  if (rule.decision === "repository") {
    if (!isString(rule.command) || rule.command.length === 0) errors.push(`repository rule ${key} needs a command name`);
    return;
  }
  if (rule.decision !== "judgment") errors.push(`rule ${key} has invalid decision ${String(rule.decision)}`);
}

function validateMechanicalRule(key: string, rule: JsonObject, root: string, errors: string[]): void {
  if (!Array.isArray(rule.checker) || rule.checker.length === 0) errors.push(`mechanical rule ${key} needs a checker`);
  if (!isObject(rule.fixtures)) {
    errors.push(`mechanical rule ${key} needs fixtures`);
    return;
  }
  for (const kind of ["pass", "fail"]) {
    const fixtures = rule.fixtures[kind];
    if (!Array.isArray(fixtures) || fixtures.length === 0) {
      errors.push(`mechanical rule ${key} needs ${kind} fixtures`);
      continue;
    }
    for (const fixture of fixtures) {
      validateRelativePath(fixture, `rule ${key} ${kind} fixture`, errors);
      if (isString(fixture) && !existsSync(join(root, fixture))) errors.push(`rule ${key} ${kind} fixture source is missing: ${fixture}`);
    }
  }
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}
