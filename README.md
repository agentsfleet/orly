<div align="center">

<img src="https://raw.githubusercontent.com/agentsfleet/orly/main/branding/agentsfleet-mark-glow.png" width="140" alt="agentsfleet" />

# orly

[![Bun ≥1.4.5](https://img.shields.io/badge/Bun-%E2%89%A51.4.5-black)](https://bun.sh)
[![MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

Repository rules, diff-scoped rule routing, and verification gates for coding agents.

</div>

Works with Claude Code, Codex, Antigravity, OpenCode, and Amp. **Agents:** read [llms.txt](llms.txt).

## How It Works

Skills conduct the workflow; `orly` enforces each boundary mechanically:

```text
  spec  ──▶ orly gate spec <spec>   checks spec structure + review receipt
  build ──▶ orly gate work          checks active spec scope + stop-triggers + conform (pre-commit)
  ship  ──▶ orly gate pr            checks branch + docs + scope + triggers + review + verify.*
```

Run `orly rules` once to map a 3-file or 300-file diff to its minimal standard set.

## Install

Needs Git and Bun 1.4.5 or newer (no Node runtime required). In the repository you want governed:

```bash
bunx --bun @agentsfleet/orly init
```

Commit what `init` writes, and run `init` in each checkout, because Git does not clone hooks.
Generated Git hooks invoke the pinned package through `bunx`, so no global install is needed; `bunx --bun @agentsfleet/orly doctor` checks the setup.

Declare your existing commands (at least one `verify.*`) and optional `triggers.stop_paths` in `.orly/orly.json`:

```json
{
  "commands": { "conform": [["make", "conform"]], "verify.unit": [["make", "test"]] },
  "triggers": { "stop_paths": ["schema/**", ".github/workflows/**"] }
}
```

## Commands

| Command | What it does |
|---|---|
| `orly gate spec <PATH>` | checks spec structure (`SPEC-FILL`, line cap, Read-First paths, Files Changed, Dimensions, Failure Modes, `[?]`) and review receipt |
| `orly gate work` | runs at commit: config, active spec `Files Changed` scope, `triggers.stop_paths`, and `conform` |
| `orly gate verify` | runs at push: config, docs prose checks, and fast `verify.*` commands |
| `orly gate pr [--require-review]` | proves the Pull Request (`PR`) boundary: git state, docs, coupled paths, scope, triggers, code review receipt, and every `verify.*` |
| `orly rules [--spec <PATH>] [--json]` | maps the whole diff or spec to one deduplicated rule list for agents and `orly-standards-reviewer` |
| `orly review [--spec <PATH>] [--input <FILE>]` | validates structured reviewer JSON (file or stdin) and writes a signed receipt for `gate spec` / `gate pr` |
| `orly note "<QUOTE>" [--trigger <PAT>] [--adr <URL>]` | records the owner's verbatim ruling in Indian Standard Time (`IST`) / Coordinated Universal Time (`UTC`) and satisfies a stop-trigger |
| `orly override <CRITERION> --reason "<WHY>"` | records an owner-approved exception as a branch commit trailer |

Default `orly gate` runs `work` then `pr`. Set `"review": { "required": true }` in `.orly/orly.json` to always require fresh review receipts.

## External Memory (Notion + Model Context Protocol (`MCP`))

Keep live rules, playbooks, project briefs, decisions, and session handoffs in Notion while Git holds code:

1. Enable the opt-in pack: `bunx --bun @agentsfleet/orly update --with workflow.memory`
2. Add `"memory": { "project": "<slug>" }` to `.orly/orly.json` and run `orly doctor`.
3. Connect Notion's hosted `MCP` (`https://mcp.notion.com/mcp`) in your agent harness and create five items: `Core Rules`, `Playbooks`, `Projects`, `Decisions`, and `Sessions`.

When enabled, `triggers.decided` automatically blocks newly committed handoff files, auto-memory dumps, and `docs/v*/done/` entries while permitting archive deletions. Full setup: [docs/MEMORY.md](docs/MEMORY.md).

## Burst, Update, and Develop

- **Burst:** `bunx --bun @agentsfleet/orly burst <lane> --provider aws-spot|e2e` runs slow lanes on rented machines over Tailscale ([docs/BURST.md](docs/BURST.md)).
- **Update:** Commit first, then run `bunx --bun @agentsfleet/orly update` ([docs/architecture/installation.md](docs/architecture/installation.md)).
- **Develop:** `bun install --frozen-lockfile`, `git config core.hooksPath .githooks`, `make audit`, `bun run test:install`. Regenerate root rules with `bin/orly update --no-hooks`.

[Architecture](docs/ORLY_ARCHITECTURE.md) · [External memory](docs/MEMORY.md) · [Changelog](docs/CHANGELOG.md) · [Schema](schemas/profile.schema.json)
