import { describe, expect, test } from "bun:test";

import { ROOT } from "./gates_test_support";
import { commandSetupErrors, memorySetupErrors, setupErrors, validateActiveRule, validateRelativePath } from "./validation";

describe("validation", () => {
  test("validateRelativePath rejects empty, non-string, absolute, and escaping paths", () => {
    const errors: string[] = [];
    validateRelativePath("", "empty", errors);
    validateRelativePath(123, "num", errors);
    validateRelativePath("/etc/passwd", "abs", errors);
    validateRelativePath("../up", "up", errors);
    validateRelativePath("standards/code.md", "ok", errors);
    expect(errors).toHaveLength(4);
  });

  test("commandSetupErrors, memorySetupErrors, and setupErrors enforce required repo config", () => {
    expect(commandSetupErrors({})).toHaveLength(1);
    expect(commandSetupErrors({ "verify.unit": [["true"]] })).toEqual([]);
    expect(memorySetupErrors(["workflow.memory"], undefined)).toHaveLength(1);
    expect(memorySetupErrors(["workflow.memory"], { project: "demo" })).toEqual([]);
    expect(setupErrors({ commands: { "verify.unit": [["true"]] }, packs: ["workflow.memory"], memory: { project: "demo" } })).toEqual([]);
  });

  test("validateActiveRule checks mechanical fixtures, repository commands, and decision kinds", () => {
    const errors: string[] = [];
    validateActiveRule("r1", { decision: "mechanical" }, ROOT, errors);
    validateActiveRule("r2", { decision: "mechanical", checker: ["true"], fixtures: {} }, ROOT, errors);
    validateActiveRule("r3", { decision: "mechanical", checker: ["true"], fixtures: { pass: ["missing-pass"], fail: ["missing-fail"] } }, ROOT, errors);
    validateActiveRule("r4", { decision: "repository" }, ROOT, errors);
    validateActiveRule("r5", { decision: "weird" }, ROOT, errors);
    expect(errors.some((e) => e.includes("needs a checker"))).toBeTrue();
    expect(errors.some((e) => e.includes("needs fixtures"))).toBeTrue();
    expect(errors.some((e) => e.includes("needs pass fixtures"))).toBeTrue();
    expect(errors.some((e) => e.includes("fixture source is missing"))).toBeTrue();
    expect(errors.some((e) => e.includes("needs a command name"))).toBeTrue();
    expect(errors.some((e) => e.includes("invalid decision"))).toBeTrue();
  });
});
