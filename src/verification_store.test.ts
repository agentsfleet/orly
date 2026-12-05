import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { cleanupTemporaryDirectories, newRepository, ROOT } from "./gates_test_support";
import { RulesModel } from "./model";
import { runVerification } from "./verification";
import { readSignedRecord, VerificationLock, verificationState, writeSignedRecord } from "./verification_store";

afterEach(cleanupTemporaryDirectories);

describe("verification_store locks and signed records", () => {
  test("VerificationLock rejects contention, supports abandon, and blocks runVerification cleanly", async () => {
    const repo = newRepository();
    const state = verificationState(repo);
    const lock = new VerificationLock(state);
    expect(() => new VerificationLock(state)).toThrow("already running");
    lock.abandon();
    lock.release();
    rmSync(join(state, "lock"), { recursive: true, force: true });

    const schema = z.object({ ok: z.boolean() }).strict();
    expect(readSignedRecord(repo, "custom", "missing", schema)).toBeUndefined();
    writeSignedRecord(repo, "custom", "k1", { ok: true });
    expect(readSignedRecord(repo, "custom", "k1", schema)).toEqual({ ok: true });

    const blocker = new VerificationLock(state);
    try {
      const model = await RulesModel.load(ROOT);
      const config = {
        schema_version: 1,
        packs: [],
        commands: { "verify.unit": [["true"]] },
        surfaces: undefined,
        managed: [],
        reuse: { "verify.unit": { hermetic: true as const, max_age_ms: 1000, toolchain: [["true"]], inputs: [] } },
      };
      const blocked = runVerification({ root: repo, model, acceptDirty: false }, config, "verify.unit", { timeout_ms: 5000, output_bytes: 4096 });
      expect(blocked.status).toBe("blocked");
    } finally {
      blocker.release();
    }
  });
});
