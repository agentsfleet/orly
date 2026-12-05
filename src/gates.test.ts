import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";

import { branchOverrides, recordOverride, runGate, runGates } from "./gates";
import {
  cleanupTemporaryDirectories, fixtureRegistry, git, gitOutput, modelFor,
  names, newRepository, newSpecRepository, orly, pushFixture, temporaryDirectory,
} from "./gates_test_support";

const GIT_FIXTURE_TIMEOUT_MS = 30_000;

// Every case creates real Git repositories, so wall time follows local process load.
setDefaultTimeout(GIT_FIXTURE_TIMEOUT_MS);
afterEach(cleanupTemporaryDirectories);

describe("gate groups", () => {
  test("run in order and stop at the first red group", async () => {
    const project = newSpecRepository();
    // A failing conform reds the work gate, so verify and pr never run.
    const model = await modelFor(project, undefined, { conform: [["false"]] });
    const reports = runGates(model, project);

    expect(reports.map((report) => report.gate)).toEqual(["work"]);
    expect(reports[0]?.ok).toBeFalse();
    expect(reports[0]?.results.find((result) => result.name === "cmd.conform")?.ok).toBeFalse();
  });

  // One gate per cadence: work asks whether the commit conforms, verify whether
  // the work holds up, pr whether it can ship. Branch shape and a clean tree are
  // pr's questions alone — asked at commit time they refuse the commit being
  // made, and asked at push time they refuse a scratch file that is not being
  // pushed.
  test("each gate evaluates exactly its declared criteria", async () => {
    const project = newSpecRepository();
    const model = await modelFor(project);

    expect(names(runGate(model, project, "spec", false, false, { specPath: "docs/v1/active/M99_001_P2_CLI_FIXTURE.md" }))).toEqual([
      "review.receipt", "spec.structure",
    ]);
    expect(names(runGate(model, project, "work"))).toEqual(["cmd.conform", "repo.config", "spec.scope", "triggers.decided"]);
    expect(names(runGate(model, project, "verify"))).toEqual(["docs.language", "repo.config"]);
    expect(names(runGate(model, project, "pr"))).toEqual([
      "cmd.verify.unit", "docs.language", "docs.updated", "git.base", "git.branch", "git.pushed", "git.tree", "paths.coupled", "repo.config", "review.receipt", "spec.scope", "tests.proven", "triggers.decided",
    ]);
  });

  // The bug this composition exists to kill: the hook orly generates runs
  // `orly gate work`, and a commit hook's tree is dirty by construction — that
  // is what is being committed. On the default branch, which the operating
  // model itself says a new spec is committed on, it failed twice over. A fresh
  // install could not commit itself without `--no-verify`, which Hard Safety
  // forbids outright.
  test("the work gate passes on the default branch with a staged edit", async () => {
    const project = newSpecRepository();
    const model = await modelFor(project);
    await Bun.write(join(project, "src/staged.txt"), "an edit on its way into a commit\n");
    git(project, "add", "src/staged.txt");

    const report = runGate(model, project, "work");

    expect(report.ok).toBeTrue();
    expect(names(report)).not.toContain("git.tree");
    expect(names(report)).not.toContain("git.branch");
  });

  test("gates never write: the tree is byte-identical after a run", async () => {
    const project = newSpecRepository();
    const model = await modelFor(project);
    const before = gitOutput(project, "status", "--porcelain=v1", "-uall");

    runGates(model, project);

    expect(gitOutput(project, "status", "--porcelain=v1", "-uall")).toBe(before);
  });
});

describe("burst lanes", () => {
  // A burst lane rents a machine by the hour; the gate is free and runs on
  // every commit and push, so no gate may ever run one.
  test("no gate runs a burst.* command", async () => {
    const project = newSpecRepository();
    const marker = join(project, "burst-ran");
    const model = await modelFor(project, undefined, { "burst.acceptance": [["touch", marker]], "verify.integration": [["true"]] });
    pushFixture(project);

    const reports = runGates(model, project);

    expect(reports.map((report) => report.gate)).toEqual(["work", "pr"]);
    expect(reports.flatMap((report) => report.results.map((result) => result.name)).filter((name) => name.includes("burst"))).toEqual([]);
    expect(await Bun.file(marker).exists()).toBeFalse();
  });
});

describe("repository resolution", () => {
  test("a linked worktree resolves the config its checkout committed", async () => {
    const project = newSpecRepository();
    const model = await modelFor(project);
    const worktree = join(temporaryDirectory(), "stream");
    git(project, "worktree", "add", "-q", "-b", "feat/stream", worktree);

    const config = runGate(model, worktree, "work").results.find((result) => result.name === "repo.config");

    expect(config?.ok).toBeTrue();
    expect(config?.detail).toBe("2 command(s) declared");
  });

  test("the declared commands run in the worktree, not in the main checkout", async () => {
    const project = newSpecRepository();
    const model = await modelFor(project, undefined, { conform: [["test", "-f", "stream-only.txt"]] });
    const worktree = join(temporaryDirectory(), "stream");
    git(project, "worktree", "add", "-q", "-b", "feat/stream", worktree);
    await Bun.write(join(worktree, "stream-only.txt"), "present only in the worktree\n");

    expect(runGate(model, worktree, "work").results.find((result) => result.name === "cmd.conform")?.ok).toBeTrue();
    expect(runGate(model, project, "work").results.find((result) => result.name === "cmd.conform")?.ok).toBeFalse();
  });

  test("a repository with no orly config is red, and names the install command", async () => {
    const project = newSpecRepository();
    const model = await modelFor(project);
    const stranger = newRepository();

    const config = runGate(model, stranger, "work").results.find((result) => result.name === "repo.config");

    expect(config?.ok).toBeFalse();
    expect(config?.detail).toContain("orly init");
  });
});

describe("overrides", () => {
  test("a trailer satisfies its criterion as overridden, never green", async () => {
    const project = newSpecRepository();
    const model = await modelFor(project, { user: ["src/"], docs: ["docs/pages/"] });
    git(project, "checkout", "-q", "-b", "feat/fixture");
    await Bun.write(join(project, "src/handler.ts"), "export const HANDLER = 1;\n");
    git(project, "add", ".");
    git(project, "commit", "-q", "-m", "feat: change a user surface");

    expect(runGate(model, project, "pr").results.find((result) => result.name === "docs.updated")?.ok).toBeFalse();

    recordOverride(project, "docs.updated", "internal rename, no page exists");
    const overridden = runGate(model, project, "pr").results.find((result) => result.name === "docs.updated");
    expect(overridden?.ok).toBeTrue();
    expect(overridden?.detail).toStartWith("overridden (internal rename, no page exists)");
    expect(branchOverrides(project)).toEqual([{ criterion: "docs.updated", reason: "internal rename, no page exists" }]);
  });

  test("an empty reason is refused and no commit is created", () => {
    const project = newSpecRepository();
    git(project, "checkout", "-q", "-b", "feat/fixture");
    const head = gitOutput(project, "rev-parse", "HEAD");

    expect(() => recordOverride(project, "docs.updated", "  ")).toThrow("not a record");
    expect(gitOutput(project, "rev-parse", "HEAD")).toBe(head);
  });

  test("a malformed hand-written trailer is not an override", async () => {
    const project = newSpecRepository();
    const model = await modelFor(project, { user: ["src/"], docs: ["docs/pages/"] });
    git(project, "checkout", "-q", "-b", "feat/fixture");
    await Bun.write(join(project, "src/handler.ts"), "export const HANDLER = 1;\n");
    git(project, "add", ".");
    git(project, "commit", "-q", "-m", "feat: surface change\n\nOrly-Override: docs.updated no parentheses here");

    expect(branchOverrides(project)).toEqual([]);
    expect(runGate(model, project, "pr").results.find((result) => result.name === "docs.updated")?.ok).toBeFalse();
  });
});

describe("docs and tiered suites", () => {
  test("docs.updated goes green when a docs page changes on the branch", async () => {
    const project = newSpecRepository();
    const model = await modelFor(project, { user: ["src/"], docs: ["docs/pages/"] });
    git(project, "checkout", "-q", "-b", "feat/fixture");
    await Bun.write(join(project, "src/handler.ts"), "export const HANDLER = 1;\n");
    await Bun.write(join(project, "docs/pages/handler.md"), "# Handler\n");
    git(project, "add", ".");
    git(project, "commit", "-q", "-m", "feat: surface change with docs");

    expect(runGate(model, project, "pr").results.find((result) => result.name === "docs.updated")?.ok).toBeTrue();
  });

  test("slow suites run on code branches and skip on prose-only branches", async () => {
    const project = newSpecRepository();
    const model = await modelFor(project, { user: [], docs: [] }, { "verify.integration": [["false"]] });
    pushFixture(project);
    await Bun.write(join(project, "notes.md"), "# Notes\n\nProse only.\n");
    git(project, "add", ".");
    git(project, "commit", "-q", "-m", "docs: prose only");
    git(project, "push", "-q");

    const skipped = runGate(model, project, "pr").results.find((result) => result.name === "cmd.verify.integration");
    expect(skipped?.ok).toBeTrue();
    expect(skipped?.detail).toContain("skipped — no code files");

    await Bun.write(join(project, "src/thing.ts"), "export const THING = 1;\n");
    git(project, "add", ".");
    git(project, "commit", "-q", "-m", "feat: add code");
    git(project, "push", "-q");
    const ran = runGate(model, project, "pr").results.find((result) => result.name === "cmd.verify.integration");
    expect(ran?.ok).toBeFalse();
    expect(ran?.detail).toContain("false -> exit 1");
  });
});

describe("end to end", () => {
  test("gate walk through the real command-line entry", async () => {
    const project = newSpecRepository();
    const registry = fixtureRegistry(project);
    const upstream = temporaryDirectory();
    git(upstream, "init", "--bare", "-q");

    // Red on the default branch, at the work gate.
    let result = orly(project, registry, "gate");
    expect(result.code).toBe(1);
    expect(result.output).toContain("🔴 git.branch");

    git(project, "checkout", "-q", "-b", "feat/fixture");
    git(project, "remote", "add", "origin", upstream);
    git(project, "push", "-q", "-u", "origin", "feat/fixture");

    result = orly(project, registry, "gate");
    expect(`${result.output}`).toContain("PR boundary open");
    expect(result.code).toBe(0);
    expect(orly(project, registry, "gate", "pr").code).toBe(0);
    expect(orly(project, registry, "gate", "nope").code).not.toBe(0);
  });
});
