import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { cleanupTemporaryDirectories, git, newRepository } from "./gates_test_support";
import { recordProof } from "./proof";

afterEach(cleanupTemporaryDirectories);

describe("recordProof", () => {
  test("records a fail-before proof with mutation diff and rejects invalid invocations", () => {
    const repo = newRepository();
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src/math.ts"), "export const add = (a: number, b: number) => a + b;\n");
    writeFileSync(join(repo, "src/math.test.ts"), [
      `import { expect, test } from "bun:test";`,
      `import { add } from "./math";`,
      `test("adds numbers", () => { expect(add(1, 2)).toBe(3); });`,
      `test("%s placeholder", () => { expect(1).toBe(1); });`,
    ].join("\n"));
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "feat: math");

    expect(() => recordProof(repo, "src/math.ts", "adds numbers", ["true"])).toThrow("is not a test file");
    expect(() => recordProof(repo, "src/missing.test.ts", "adds numbers", ["true"])).toThrow("is not a file");
    expect(() => recordProof(repo, "src/math.test.ts", "unknown", ["true"])).toThrow("declares no test named");
    expect(() => recordProof(repo, "src/math.test.ts", "%s placeholder", ["true"])).toThrow("starts with a placeholder");
    expect(() => recordProof(repo, "src/math.test.ts", "adds numbers", [process.execPath, "-e", "process.exit(0)"])).toThrow("command passed");
    expect(() => recordProof(repo, "src/math.test.ts", "adds numbers", ["/nonexistent/cmd-xyz"])).toThrow("reached no verdict");
    expect(() => recordProof(repo, "src/math.test.ts", "adds numbers", [process.execPath, "-e", "console.error('other failure'); process.exit(1)"])).toThrow("no output line reports");

    writeFileSync(join(repo, "src/math.ts"), "export const add = (a: number, b: number) => a - b;\n");
    const proof = recordProof(repo, "src/math.test.ts", "adds numbers", [process.execPath, "test", "src/math.test.ts"]);
    expect(proof.test).toBe("adds numbers");
    expect(proof.mutation).toContain("a - b");
  });
});
