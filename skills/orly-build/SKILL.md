---
name: orly-build
description: |
  Open a spec's stream and build it Section by Section: move the spec to
  active/, cut the branch, read the standards for the files each Section
  touches, write code and tests, and commit through `orly gate work`. Use on
  "start M{N}", "implement §2", "build this spec", or "continue M{N}".
---

# orly-build

This skill owns the steps from CHORE(open) to the last Section commit. The rules
it applies are the standards listed in `AGENTS.md`; tests follow
`.orly/standards/tests.md`.

## Steps

1. **Check the setup.** Run `orly doctor` and stop on any red line.
   When `.orly/orly.json` enables `workflow.memory`, load Notion context (`MEM-BOOT`) before planning.
2. **Open the stream (CHORE(open)).** Fetch `origin/main`. A product repository
   gets a worktree on `feat/m{N}-<slug>`; a rules repository cuts the branch in
   its main checkout.
3. **Record the opening.** Move the spec to `active/` and set
   `Status: IN_PROGRESS`. Commit before any code.
4. **Plan.** Restate the intent and list `ASSUMPTIONS I'M MAKING`. A mismatch
   with the spec's Intent stops the work. Keep the restatement for the Pull
   Request Session Notes.
5. **Build each Section.** Read the standards for the files the Section touches.
   Write a test per Dimension and a negative test per failure mode.

   Prove each new test fails: revert or mutate the code it covers, run
   `orly proof <TEST_FILE> --test <NAME> -- <COMMAND>`, then restore the code.
   Record owner rulings with `orly note` (and Notion per `MEM-DECIDE` when `workflow.memory` is active).
6. **Commit.** The pre-commit hook runs `orly gate work`; if hooks did not run,
   run it yourself. Mark the Section's Dimensions `DONE` in the same commit as
   their code and tests.
7. **When stuck or pausing.** Use gstack `/qa` to exercise a user-facing path.
   When pausing mid-stream with `workflow.memory` active, write one Notion handoff row (`MEM-HANDOFF`) instead of committing a handoff file.
8. **Hand off.** When every Dimension is `DONE`, continue with `orly-ship`.

## Codex cloud tasks

A cloud task may run without Git hooks; run required gates manually when hooks are unavailable.
An explicit user instruction permits feature-branch pushes and Pull Requests in cloud runtimes; continue with `orly-ship` and its checks.

Without that authorization, leave the prepared work and verification evidence for the owner. A cloud runtime never waives a required check.
