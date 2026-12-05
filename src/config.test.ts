import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { selectPacks } from "./config_discovery";
import { CONFIG_PATH, managedDrift, readConfig, readConfigSync, seedConfig, writeConfig } from "./config";
import { RulesModel } from "./model";
import { git } from "./gates_test_support";

const ROOT = resolve(import.meta.dir, "..");
const RUST_SOURCE = "src/lib.rs";
const SHELL_PACK = "language.shell";
const RUST_PACK = "language.rust";
const GO_PACK = "language.go";

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "orly-config-"));
  temporary.push(root);
  return root;
}
const temporary: string[] = [];

function writeConfigText(root: string, body: unknown): void {
  mkdirSync(join(root, ".orly"), { recursive: true });
  writeFileSync(join(root, CONFIG_PATH), JSON.stringify(body));
}

describe("selectPacks", () => {
  test("selects a language pack only when the repository carries that language", async () => {
    const model = await RulesModel.load(ROOT);
    const root = scratch();
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, RUST_SOURCE), "pub fn main() {}\n");

    const packs = selectPacks(model, root, []);

    expect(packs).toContain(RUST_PACK);
    expect(packs).not.toContain(GO_PACK);
  });

  test("never infers an opt-in pack, and takes it when the config names it", async () => {
    const model = await RulesModel.load(ROOT);
    const root = scratch();

    expect(selectPacks(model, root, [])).not.toContain("persona.indy");
    expect(selectPacks(model, root, ["persona.indy"])).toContain("persona.indy");
    expect(selectPacks(model, root, [])).not.toContain("workflow.memory");
    expect(selectPacks(model, root, ["workflow.memory"])).toContain("workflow.memory");
  });

  test("an unknown pack in the config is named, not silently dropped", async () => {
    const model = await RulesModel.load(ROOT);

    expect(() => selectPacks(model, scratch(), ["language.cobol"])).toThrow("unknown pack");
  });

  // Regression: install once wrote shell gate scripts. Counting them would
  // select the shell pack on the next install, which writes more shell — a set
  // that never settles. Files the lock records are excluded from the scan.
  test("files orly materialised are excluded, so selection settles", async () => {
    const model = await RulesModel.load(ROOT);
    const root = scratch();
    mkdirSync(join(root, "standards"), { recursive: true });
    writeFileSync(join(root, "standards/check.sh"), "#!/usr/bin/env bash\n");

    expect(selectPacks(model, root, [])).toContain(SHELL_PACK);
    expect(selectPacks(model, root, [], new Set(["standards/check.sh"]))).not.toContain(SHELL_PACK);
  });
});

describe("seedConfig", () => {
  test("maps Makefile targets onto gate commands, following one include level", async () => {
    const root = scratch();
    mkdirSync(join(root, "make"), { recursive: true });
    writeFileSync(join(root, "Makefile"), "include make/test.mk\nhelp:\n\t@echo help\n");
    writeFileSync(join(root, "make/test.mk"), "harness-verify:\n\t@true\ntest-unit-all:\n\t@true\n");

    const seed = await seedConfig(root);

    expect(seed.commands.conform).toEqual([["make", "harness-verify"]]);
    expect(seed.commands["verify.unit"]).toEqual([["make", "test-unit-all"]]);
  });

  test("maps package.json scripts when there is no Makefile", async () => {
    const root = scratch();
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest", build: "tsc" } }));

    const seed = await seedConfig(root);

    expect(seed.commands["verify.unit"]).toEqual([["bun", "run", "test"]]);
    expect(seed.commands["verify.build"]).toEqual([["bun", "run", "build"]]);
  });

  // A repository whose only quality target is `lint` matches both CONFORM and
  // verify.lint. Emitting both makes the gate run one command twice, in two
  // tiers, for one signal.
  test("a command that satisfies conform is not repeated as a verify tier", async () => {
    const root = scratch();
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { lint: "eslint ." } }));

    const seed = await seedConfig(root);

    expect(seed.commands.conform).toEqual([["bun", "run", "lint"]]);
    expect(seed.commands["verify.lint"]).toBeUndefined();
  });

  test("a Makefile target beats a package.json script of the same name", async () => {
    const root = scratch();
    writeFileSync(join(root, "Makefile"), "test:\n\t@true\n");
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "vitest" } }));

    expect((await seedConfig(root)).commands["verify.unit"]).toEqual([["make", "test"]]);
  });

  test("a repository with no build files seeds no commands rather than wrong ones", async () => {
    expect((await seedConfig(scratch())).commands).toEqual({});
  });
});

describe("readConfig", () => {
  test("a malformed command is rejected by name", async () => {
    const root = scratch();
    writeConfigText(root, { schema_version: 1, packs: [], commands: { conform: "make audit" } });

    expect(readConfig(root)).rejects.toThrow("conform");
  });

  test("an unknown surface field is rejected", () => {
    const root = scratch();
    writeConfigText(root, { schema_version: 1, packs: [], commands: {}, surfaces: { sideways: ["src/"] } });

    expect(() => readConfigSync(root)).toThrow("sideways");
  });

  test("the sync and async readers agree", async () => {
    const root = scratch();
    writeConfigText(root, { schema_version: 1, packs: [], commands: { conform: [["make", "audit"]] }, surfaces: { user: ["src/"] } });

    expect(await readConfig(root)).toEqual(readConfigSync(root)!);
  });

  test("an absent config is undefined, not an error — the normal pre-init state", async () => {
    expect(await readConfig(scratch())).toBeUndefined();
  });
});

describe("managedDrift", () => {
  function repository(): string {
    const root = scratch();
    git(root, "init", "--initial-branch=main");
    return root;
  }

  test("failed Git inspection is refused instead of reporting no ignored files", async () => {
    const root = scratch();
    writeFileSync(join(root, "AGENTS.md"), "managed rules\n");
    const config = { ...(await seedConfig(root)), managed: ["AGENTS.md"] };
    expect(() => managedDrift(root, config)).toThrow("Git inspection failed");
  });

  test("every managed file present reports no drift", async () => {
    const root = repository();
    writeFileSync(join(root, "AGENTS.md"), "rules\n");
    const config = { ...(await seedConfig(root)), managed: ["AGENTS.md"] };
    expect(managedDrift(root, config)).toEqual([]);
  });

  // Edits are deliberately NOT drift: the tree is a git repository, so a hand
  // edit and `orly update` replacing it both show in `git diff` first.
  test("an edited managed file is not drift — git already shows it", async () => {
    const root = repository();
    writeFileSync(join(root, "AGENTS.md"), "edited by hand\n");
    const config = { ...(await seedConfig(root)), managed: ["AGENTS.md"] };
    expect(managedDrift(root, config)).toEqual([]);
  });

  test("a deleted managed file is reported, sorted, with a recovery command", async () => {
    const root = repository();
    const config = { ...(await seedConfig(root)), managed: ["zzz.md", "aaa.md"] };
    const findings = managedDrift(root, config);
    expect(findings).toHaveLength(2);
    expect(findings[0]).toContain("aaa.md");
    expect(findings[1]).toContain("zzz.md");
    expect(findings[0]).toContain("orly update");
  });

  // The failure this pair exists for: agentsfleet ignored .claude/skills/ while
  // .orly/orly.json declared four files under it managed. Every local
  // checkout passed `orly doctor` because the files sat on disk, and CI failed
  // against a clone that never received them.
  // Without -z, check-ignore printed café as a quoted escape, so the ignored file went unreported.
  test("an ignored managed file with an unusual name is reported by its real path", async () => {
    const root = repository();
    mkdirSync(join(root, "skills/café"), { recursive: true });
    writeFileSync(join(root, "skills/café/SKILL.md"), "skill\n");
    writeFileSync(join(root, ".gitignore"), "skills/\n");
    const config = { ...(await seedConfig(root)), managed: ["skills/café/SKILL.md"] };
    expect(managedDrift(root, config)).toEqual([expect.stringContaining("managed file is ignored by git: skills/café/SKILL.md")]);
  });

  test("a managed file git refuses to track is drift, even though it is present", async () => {
    const root = repository();
    mkdirSync(join(root, ".claude/skills/orly-spec"), { recursive: true });
    writeFileSync(join(root, ".claude/skills/orly-spec/SKILL.md"), "skill\n");
    writeFileSync(join(root, ".gitignore"), ".claude/skills/\n");
    const config = { ...(await seedConfig(root)), managed: [".claude/skills/orly-spec/SKILL.md"] };
    const findings = managedDrift(root, config);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain("ignored by git");
    expect(findings[0]).toContain(".claude/skills/orly-spec/SKILL.md");
  });

  test("the same file reports nothing once the ignore is scoped to spare it", async () => {
    const root = repository();
    mkdirSync(join(root, ".claude/skills/orly-spec"), { recursive: true });
    writeFileSync(join(root, ".claude/skills/orly-spec/SKILL.md"), "skill\n");
    writeFileSync(join(root, ".gitignore"), ".claude/skills/*\n!.claude/skills/orly-spec/\n");
    const config = { ...(await seedConfig(root)), managed: [".claude/skills/orly-spec/SKILL.md"] };
    expect(managedDrift(root, config)).toEqual([]);
  });
});

describe("writeConfig", () => {
  // The whole point of folding the lock in: orly rewrites this file on every
  // install, so the repository's own three fields must survive byte-for-byte.
  test("a rewrite preserves the repository's fields and updates only orly's", async () => {
    const root = scratch();
    const mine = {
      schema_version: 1,
      orly_version: "0.3.0",
      packs: ["persona.indy"],
      commands: { conform: [["make", "audit"]] },
      surfaces: { user: ["src/"], docs: ["docs/"] },
      managed: ["AGENTS.md"],
    };
    await writeConfig(root, mine);
    await writeConfig(root, { ...(await readConfig(root))!, orly_version: "0.4.0", managed: [".orly/standards/languages/rust.md", "AGENTS.md"] });

    const after = await readConfig(root);
    expect(after?.packs).toEqual(["persona.indy"]);
    expect(after?.commands).toEqual({ conform: [["make", "audit"]] });
    expect(after?.surfaces).toEqual({ user: ["src/"], docs: ["docs/"] });
    expect(after?.orly_version).toBe("0.4.0");
    expect(after?.managed).toEqual([".orly/standards/languages/rust.md", "AGENTS.md"]);
  });

  test("managed paths are sorted, so a rewrite diffs cleanly", async () => {
    const root = scratch();
    await writeConfig(root, { ...(await seedConfig(root)), managed: ["zzz.md", "aaa.md"] });
    expect((await readConfig(root))?.managed).toEqual(["aaa.md", "zzz.md"]);
  });

  test("writeConfig creates the .orly/ parent directory", async () => {
    const root = scratch();
    await writeConfig(root, await seedConfig(root));
    expect(existsSync(join(root, CONFIG_PATH))).toBeTrue();
  });
});

process.on("exit", () => {
  for (const path of temporary) rmSync(path, { recursive: true, force: true });
});
