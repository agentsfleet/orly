# External Memory

This standard covers how coding agents read and update the external Notion brain across local and cloud harnesses.
The repository keeps only the project slug in `.orly/orly.json` (`memory.project`) and commit-coupled engineering references.
Notion holds live taste, craft playbooks, project steer, decisions, and session handoffs.

## Boot and lookup

### MEM-BOOT — Every session reads Core Taste, the repository decision brief, and the latest session row before planning or editing.
- **Applies to:** every agent session in a repository opting into `workflow.memory`
- **Checked by:** review
- **Bad:** starting an edit from chat alone without fetching Notion context
- **Good:** calling Notion Model Context Protocol (MCP) for `Indy — Core Taste & Craft`, the `Projects` row for `memory.project`, and the latest `Sessions` row, then citing active decisions
- **Why:** reading the compact brief prevents repeating settled mistakes across harnesses.

### MEM-MIDTURN — Mid-turn domain shifts and design history questions query Notion on demand instead of loading every page at boot.
- **Applies to:** domain pivots and architectural questions raised during a session
- **Checked by:** review
- **Bad:** dumping every playbook and past decision into the opening prompt
- **Good:** searching `Taste & Craft Playbooks` (`Status = Active`) for the current domain or Architecture Decision Records (`Decisions (ADRs)`) for a specific topic when it arises
- **Why:** on-demand lookup keeps boot cost bounded even when the workspace grows to hundreds of notes.

### MEM-CAP — Keep Core Taste within 80 lines and each project decision brief within 150 lines.
- **Applies to:** `Indy — Core Taste & Craft` and every `Projects` row body in Notion
- **Checked by:** review
- **Bad:** appending every meeting note to the brief until it reaches 600 lines
- **Good:** moving superseded entries to `Decisions (ADRs)` with `Status = Superseded` so the boot brief stays compact
- **Why:** an unbounded boot page wastes tokens on every turn and buries active rules.

## Decisions, taste, and handoffs

### MEM-DECIDE — Frame human judgment, architecture, priority, or risk calls in Responsible, Accountable, Consulted, Informed (RACI) format before selection, and record approved choices in Notion.
- **Applies to:** non-routine decisions that belong to the repository owner
- **Checked by:** review
- **Bad:** stating "X causes Y, so I chose Z" and proceeding without approval
- **Good:** opening with an American Standard Code for Information Interchange (ASCII) diagram, an Explain Like I'm 20 (ELI20) summary, and a RACI block. Present options through `AskUserQuestion` when available and log choices to `Decisions (ADRs)`; gate-flag triage keeps its compact format.
- **Why:** explicit decision blocks stop agents from silently making owner-level calls.

### MEM-CAPTURE — Record repeated owner corrections in Notion with `Status = Candidate`, never in local auto-memory or directly in `orly`.
- **Applies to:** style, tone, workflow, or domain preferences corrected by the owner
- **Checked by:** review
- **Bad:** writing preferences into `~/.claude/memory` or opening a rules Pull Request (PR) for every phrasing tweak
- **Good:** adding a row to `Taste & Craft Playbooks` with `Status = Candidate`, the domain tag, and the owner's verbatim quote for review
- **Why:** keeping taste live in Notion lets one approval reach every project without releasing `orly`.

### MEM-HANDOFF — End every completed task or paused stream with one distilled row in Notion `Sessions`, never a raw transcript.
- **Applies to:** task completion, mid-stream pauses, and `orly-ship` close-out
- **Checked by:** review
- **Bad:** pasting a 400-line terminal log or skipping handoff notes when switching from local to cloud
- **Good:** adding one `Sessions` row titled `yyyy-mm-dd-hhmm-ist-<user>-<agent>-<slug>` with what changed, open questions, failed paths, and the next action
- **Why:** concise handoffs let the next local or cloud harness resume without repeating dead ends.

## Boundaries and fallback

### MEM-BOUNDARY — Keep brainstorms, session handoffs, review ledgers, and completed specs in Notion rather than code worktrees.
- **Applies to:** all Markdown and text files added to repositories opting into `workflow.memory`
- **Checked by:** review
- **Bad:** committing `SESSION_HANDOFF.md`, `docs/reviews/audit.md`, or piling finished specs into `docs/v2/done/`
- **Good:** keeping only commit-coupled references (`docs/architecture/`, `docs/AUTH.md`, in-flight `docs/v2/pending/` or `docs/v2/active/` specs) in Git and closing finished specs into Notion
- **Why:** keeping thinking and history in Notion prevents branch drift and multi-megabyte repository bloat.

### MEM-FALLBACK — When Notion MCP is unreachable, declare it upfront, keep core formatting rules, and emit the handoff in chat.
- **Applies to:** restricted cloud sandboxes or offline sessions without Notion MCP access
- **Checked by:** review
- **Bad:** guessing past decisions silently or committing a temporary handoff file into Git
- **Good:** opening with `unverified: Notion MCP unavailable`, applying RACI, ASCII, ELI20, and Indian Standard Time (IST) defaults, and printing a fenced session block for Notion
- **Why:** an explicit fallback preserves honesty and keeps temporary notes out of code commits.
