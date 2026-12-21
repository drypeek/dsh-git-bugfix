![Import the defect list, fix each defect in its own local worktree, then review the comparison and apply it](preview.svg)

# Auto Bug Fix (`dsh-git-bugfix`)

An **isolated Git-worktree automated bug-fix workbench plugin** for **DeepSeek Harness (DSH)** (third-party). Import defect spreadsheets (`.xlsx` / `.csv`), plain text, or pasted screenshots, and let AI subagents investigate and fix each item inside its own temporary local Git worktree branched from your chosen base branch. Finished fixes land on one local `bugfix/*` integration branch for diff review or AI-assisted conflict resolution, then merge cleanly back via `git merge --no-ff`.

---

## Key Highlights

- **Flexible Import, Excel Images & Screenshot Paste (`Ctrl+V`)**: Supports `.xlsx` (auto-extracting row-anchored embedded images and `attachmentDir`), `.csv` (UTF-8 & GB18030), and free-form text in **Replace** or **Append** mode. Paste screenshots directly inside Text Import, Edit Description, and `Needs input` continuation boxes; temporary attachments are auto-cleaned with zero local accumulation.
- **Strict Local Git Worktree Isolation**: Each defect runs in `.dsh-git-bugfix/worktrees/` without touching your active checkout or uncommitted work. The plugin’s Git wrapper blocks `push`, `fetch`, and `pull` (host permissions govern external agents), and `.dsh-git-bugfix/` is only excluded via `.git/info/exclude`.
- **Diagnose-First Workflow, Tiered Resume Budget & Incremental Memory**:
  - **Ask early (default)**: Pauses within ≤ 15 steps when key conditions are missing or ambiguous, surfacing **questions to confirm** and **already-located clues** right inside the card. After user clarification, subsequent rounds scale up step limits progressively (≤ 22 steps on round 2, ≤ 30 steps on round 3+).
  - **Thorough mode**: Allows deeper verification (≤ 30 steps) before asking.
  - Caches a per-round project brief (`repoBrief`) and compact incremental fix memory across defects in the same round.
- **Single `bugfix/*` Integration Branch & AI Conflict Resolution**: Commits fixes using your template, `cherry-pick`s onto `bugfix/<timestamp>`, previews conflict markers in the right sidebar, and supports **Resolve with AI**, per-defect **Withdraw & re-fix**, full cleanup on merge/reset, and locked-folder recovery banners (**Open folder** / **Retry cleanup**).
- **Global Concurrency Enforcement**: Batch runs and manual **Continue** / **Fix** / **Retry** actions share the configured concurrency limit (`1–8`), queueing overflow items in `Preparing` and prioritizing user-resumed fixes.
- **Optional Codex CLI Execution Engine**: Switch the **Execution engine** in **Settings** from the default DSH built-in subagent (`spawn`) to `Codex CLI (codex)` (via `@deepseek-ai/dsh-subagent-codex`), using Codex's own model and `permissionMode` while parsing fenced JSON result blocks seamlessly.
- **Embedded Live Progress & DSH 0.3.0 Compatibility**: Expanded running cards show live progress and touched files directly; supports tracing child subagent views back to the root conversation across restarts and adapts to DSH 0.3.0 `OUTPUT_SCHEMA` and provider capabilities.

---

## Quick Start

1. **Open the workbench**: Open any Git repository session in DSH and click **Auto Bug Fix** in the conversation tab bar.
2. **Configure & import**: Open **Settings** to confirm your **Base branch** (keep concurrency at `1` for large repos), then import an `.xlsx` / `.csv` file or add a text issue.
3. **Fix & merge locally**: Run single **Fix** or batch **Fix all pending**, inspect diffs or resolve any conflicts, and click **Merge bug-fix branch into base branch**.

> **Tip**: Providing a root `AGENTS.md` (architecture guardrails, encoding/EOL rules, build/test commands) and domain docs in the target repository greatly improves fix accuracy and reduces token usage.
