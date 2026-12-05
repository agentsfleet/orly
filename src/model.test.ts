import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { assertWritableInside, isObject, readJsonObject, RulesModel } from "./model";
import { cleanupTemporaryDirectories, temporaryDirectory } from "./gates_test_support";

const ROOT = resolve(import.meta.dir, "..");
const FIRST_LINK = "first-link";
const SECOND_LINK = "second-link";
const MISSING = "missing-destination";

afterEach(cleanupTemporaryDirectories);

test("a dangling multi-link destination refuses before creating outside content", () => {
  const root = temporaryDirectory();
  const outside = temporaryDirectory();
  symlinkSync(join(outside, MISSING), join(root, SECOND_LINK));
  symlinkSync(SECOND_LINK, join(root, FIRST_LINK));
  expect(() => assertWritableInside(root, FIRST_LINK, "probe")).toThrow("unresolved symbolic link");
  expect(() => assertWritableInside(root, `${FIRST_LINK}/child`, "probe")).toThrow("unresolved symbolic link");
  expect(existsSync(join(outside, MISSING))).toBe(false);
});

describe("RulesModel", () => {
  test("validates the current registry", async () => {
    const model = await RulesModel.load(ROOT);

    expect(() => model.validate()).not.toThrow();
  });

  test("rejects the declared invalid registry fixture", async () => {
    const registry = await readJsonObject(resolve(ROOT, "fixtures/registry-invalid.json"));
    const model = new RulesModel(ROOT, registry);

    expect(() => model.validate()).toThrow();
  });

  test.each([["", "blank"], [7, "a number"]])("rejects a pack owner that is %j (%s)", async (owner) => {
    const source = await RulesModel.load(ROOT);
    const registry = structuredClone(source.registry);
    const packs = registry.packs;
    const persona = isObject(packs) ? packs["persona.indy"] : undefined;
    if (!isObject(packs) || !isObject(persona)) throw new Error("persona pack missing");
    packs["persona.indy"] = { ...persona, owner };
    expect(() => new RulesModel(source.root, registry).validate()).toThrow("pack persona.indy owner must be a non-empty string");
  });

  test("rejects missing mechanical rule fixtures", async () => {
    const source = await RulesModel.load(ROOT);
    const registry = structuredClone(source.registry);
    if (!Array.isArray(registry.rules) || typeof registry.rules[0] !== "object" || registry.rules[0] === null) throw new Error("mechanical rule missing");
    registry.rules[0] = { ...registry.rules[0], fixtures: { pass: ["fixtures/missing.json"], fail: ["fixtures/registry-invalid.json"] } };
    const model = new RulesModel(source.root, registry);

    expect(() => model.validate()).toThrow("fixture source is missing");
  });

  test("rejects malformed packs, rules, sources, and non-object JSON files", async () => {
    const dir = temporaryDirectory();
    const badModel = new RulesModel(dir, {
      schema_version: 2,
      core_documents: [123],
      packs: { badPack: "nope", badFiles: { extensions: "no", managed_files: "no" }, badEntry: { extensions: [], managed_files: ["nope"] } },
      rules: ["nope", { key: "" }, { key: "dup", state: "bogus", pack: "missing" }],
    });
    expect(() => badModel.validate()).toThrow();
    expect(() => new RulesModel(dir, { packs: { p: { managed_files: [{ source: 1, target: "x" }] } } }).managedFiles("p")).toThrow("string source and target");
    writeFileSync(join(dir, "array.json"), "[]");
    await expect(readJsonObject(join(dir, "array.json"))).rejects.toThrow("not an object");
  });
});
