# dsh-git-bugfix

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/drypeek/dsh-git-bugfix/blob/main/package.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js&logoColor=white)](package.json)
[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5-111827)](https://github.com/deepseek-ai/deepseek-harness)
[![GitHub last commit](https://img.shields.io/github/last-commit/drypeek/dsh-git-bugfix)](https://github.com/drypeek/dsh-git-bugfix/commits)
[![GitHub repo size](https://img.shields.io/github/repo-size/drypeek/dsh-git-bugfix)](https://github.com/drypeek/dsh-git-bugfix)
[![GitHub stars](https://img.shields.io/github/stars/drypeek/dsh-git-bugfix?style=social)](https://github.com/drypeek/dsh-git-bugfix)

English · [简体中文](README.md)

An **isolated Git-worktree automated bug-fix workbench plugin** for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (third-party, not an official DeepSeek project).

Import a defect list from Excel or CSV, or paste an ad-hoc problem description with screenshots. The plugin dispatches AI subagents inside **isolated local Git worktrees**, collects every fix commit onto one local `bugfix/*` branch, helps you preview or AI-resolve merge conflicts, and merges everything back into your base branch with a single local `git merge --no-ff`.

---

## Why Use This? (Scenarios & Pain Points)

Most Git bug-fixing bots (such as GitHub Copilot Coding Agent or SWE-agent) are built around **GitHub Issues + cloud CI runners + automated PRs**. In practice, many teams and developers work differently. `dsh-git-bugfix` is a **local desktop workbench for isolated batch bug fixing**, designed for these everyday scenarios:

- **Defects arrive outside GitHub Issues**: In QA acceptance rounds, intranet/enterprise environments, or client delivery projects, bug reports often arrive as **Excel/CSV exports, pasted screenshots, or ad-hoc error logs**—no cloud Issues, webhooks, or CI runners required.
- **Fixing 5–20 bugs in one chat quickly tangles your working tree**: Asking an AI chat to fix multiple issues sequentially in your main checkout mixes unrelated diffs together, risks dirtying uncommitted work, and makes reverting a single fix painful. This plugin isolates every defect in its own temporary Git worktree, creates one commit per fix onto a shared local `bugfix/*` branch, and lets you inspect diffs or **withdraw & re-fix** any single item cleanly.
- **Zero infrastructure & intranet-friendly**: No external server, API bot, or remote repo permissions needed. The plugin runs local Git operations. Configure host and external agent permissions for your project.

---

## Key Capabilities

### 1. Flexible Import, Inline Editing & Screenshot Paste
- **Spreadsheet import (`.xlsx` / `.csv`)**: Recognizes common English/Chinese header aliases (`title`, `summary`, `description`, `问题概述`, `缺陷描述`, `附件目录`, etc.) and only requires a title or description column. Automatically extracts row-anchored embedded images from `.xlsx` sheets as defect attachments, passes `attachmentDir` (relative or absolute path) to the agent, and supports both UTF-8 and GB18030 CSV files.
- **Text import**: Paste any unstructured bug report or stack trace directly into the queue without overwriting existing items.
- **Paste screenshots (`Ctrl+V`)**: Paste reference screenshots directly in the Edit or Text Import modal. If the active subagent/model does not support vision input, the prompt instructs it to ignore images and proceed with the text description—never halting the run. Images are cleaned up on integration, clear, or removal during replacement. Failed cleanup can be retried.
- **Full queue control**: Supports **Replace** and **Append** imports, inline **Edit description**, **Delete** / **Mark fixed** while idle, **Stop** a single active fix, **Withdraw & re-fix**, **Discard**, and **Clear list**.

### 2. Safe Local Isolation via Git Worktrees
- **Isolated temporary worktrees**: Every defect runs in its own temporary Git worktree under `.dsh-git-bugfix/worktrees/` branched from your selected **base branch**—your current working directory and uncommitted changes are never touched.
- **Zero remote operations**: The plugin’s Git wrapper refuses `push`, `fetch`, and `pull`. Host and environment permissions govern network access for agents, scripts, and Git hooks.
- **Clean repository footprint**: Runtime artifacts under `.dsh-git-bugfix/` are excluded via `.git/info/exclude`, never modifying your project's `.gitignore`.

### 3. One Local `bugfix/*` Branch & AI Conflict Resolution
- **Templated local commits**: Finished fixes are committed using your commit template and cherry-picked onto one local `bugfix/<timestamp>` integration branch.
- **Conflict preview & AI resolution**: When a cherry-pick hits a conflict, integration pauses and highlights the conflicted files. Click any file to inspect `<<<<<<< / ======= / >>>>>>>` conflict markers in the right sidebar, click **Resolve with AI** to let a subagent resolve straightforward conflicts, or resolve manually and continue/abort. Resolving a conflict automatically drains remaining `pending` fixes.
- **Clean non-fast-forward merge**: Click **Merge bug-fix branch into base branch** to perform a `git merge --no-ff` back to your base branch and clean up per-defect temporary branches while keeping the integration history.

### 4. Diagnose-First Workflow, Incremental Memory & Inline Q&A
- **Diagnose-first with tiered resume budgets**:
  - **Ask early (`ask_first`, default)**: First-round localization stays lightweight (≤ 15 steps, hard cap 25; targeted `git log -n 5` / `git show` allowed). When conditions are missing, ambiguous, or resemble a prior fix, the subagent **stops immediately at `needs_input`** instead of guessing or writing UI fallbacks. After user clarification, subsequent rounds scale up step limits progressively (≤ 22 steps / hard cap 28 on round 2; ≤ 30 steps / hard cap 35 on round 3+) to avoid repeated premature interruptions.
  - **Thorough (`thorough`)**: Allows deeper verification (≤ 30 steps) before editing or asking.
- **Global concurrency enforcement**: Batch runs and manual **Continue** / **Fix** / **Retry** actions share the same global `Concurrency` cap; when all slots are busy, manual runs queue in `Preparing` and take priority over remaining queued batch items.
- **Auto-review resilience & fallback details**: Subagents are instructed never to retry blocked writes or ask to bypass review, and any trailing plain-text output on abnormal exits is preserved in card details so clues are never lost.
- **Inline Q&A with clue handoff**: Paused cards display **questions to confirm** alongside **already-located clues** (file paths, line numbers, findings). Reply in one sentence right inside the card (`Ctrl+V` screenshot paste supported) and click **Continue fixing** so the next run jumps straight to the located files without re-searching the repo.
- **Per-round project brief & incremental memory**: The first fix of a round caches a compact project brief (`repoBrief`) and forwards an uncommitted root `AGENTS.md` if missing from the worktree. Subsequent defects in the same round also receive a compact **incremental fix memory** (`<round_fixes>`: ID, cause, change, touched files) to spot duplicates or overlapping edits. All round memory is cleared automatically once the `bugfix/*` branch is merged, reset, or the list is cleared.
- **Full-row collapse, embedded live progress & cleanup feedback**: Every card status supports full-row click and leading `▸`/`▾` collapse/expand; expanded running cards embed live progress and touched-file polling directly (auto-cancelled on collapse or scope change); completed cards show **Cause / Change** in two lines. Merging or resetting `bugfix/*` removes all per-defect branches and resets unmerged items back to `idle`, and any locked directory triggers a warning banner with **Open folder** and **Retry cleanup**.
- **DSH 0.3.0 subagent compatibility**: Adapts to provider capabilities and `OUTPUT_SCHEMA` constraints, traces child subagent views back to the root conversation via `sessionQuery.traceSession` (including across restarts), and instructs subagents not to call `send_message` to the main conversation.

---

## Strongly Recommended: Target Repository AI Configuration

> [!IMPORTANT]
> `dsh-git-bugfix` is a generic orchestrator. **Fix accuracy, localization speed, token cost, and adherence to root-cause fixes depend heavily on the target repository's `AGENTS.md`, knowledge docs, and bug-fix `skill`.**

Without repository-level context, subagents spend far more steps exploring and are more likely to misinterpret business rules. Prepare these three pieces in your target repo for best results:
1. **`AGENTS.md` (architecture & guardrails)**: Place at the repo root (even if uncommitted, the plugin forwards it into isolated worktrees). Document module boundaries, forbidden workarounds/UI fallbacks, file encoding/EOL rules, and build/test commands.
2. **Knowledge base & design docs (`docs/`, `knowledge/`)**: Capture domain rules and configuration semantics so subagents can look up answers by defect keywords rather than guessing from code.
3. **Repository bug-fix `skill` (`.agents/skills/` or `.dsh/skills/`)**: Select it in plugin **Settings** to enforce project-specific localization order and verification commands (the plugin automatically skips external ledger/full-repo-read steps in favor of diagnose-first).

---

## Workflow Overview

```mermaid
flowchart TD
    A["Import defects (.xlsx / .csv / plain text / Ctrl+V screenshots)"] --> B["Create isolated temporary worktree from base branch"]
    B --> C["AI subagent investigates and fixes in isolated worktree"]
    C -->|"Needs info"| D["Pause at needs_input, resume with user guidance"]
    D --> C
    C -->|"Fixed"| E["Create local commit from template"]
    E --> F["cherry-pick onto bugfix/<timestamp>"]
    F -->|"Cleanly applied"| G["Clean up worktree and collapse card as applied"]
    F -->|"Conflict"| H["Preview markers / add guidance and click Resolve with AI"]
    H -->|"Resolved"| G
    G --> I["Review & merge back via git merge --no-ff, clean up temp branches"]
```

---

## Installation & Upgrade

### Requirements
- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) `>= 0.2.2-rc.5` (`< 0.4.0-0`)
- Node.js `>= 20`
- Git `>= 2.36`

### Install

Install from npm:

```bash
dsh plugin --profile desktop add dsh-git-bugfix@0.5.0
```

Install from local source:

```bash
git clone https://github.com/drypeek/dsh-git-bugfix.git
cd dsh-git-bugfix
npm ci
npm run build
dsh plugin --profile desktop add "link:/path/to/dsh-git-bugfix"
```

The source repository does not commit the generated `dist/` directory. Before adding a local link, and after changing TypeScript source files, run `npm ci` once for dependencies and then `npm run build`. Running `npm pack` builds both `dist/index.js` and `dist/client.js` automatically.

> [!TIP]
> If you previously installed the older `dsh-bugfix` package name, run `dsh plugin --profile desktop remove dsh-bugfix` first before adding `dsh-git-bugfix`.

After changing host-side TypeScript (`src/index.ts`, `src/lib/`), run `npm run build` and restart DSH. After changing browser-side TypeScript (`src/client/`), run `npm run build` and refresh the DSH page.

---

## Quick Start

1. **Open the workbench**: Open any Git repository session in DSH (send one message in a new session if needed to initialize context) and click **Auto Bug Fix** at the right end of the conversation tab bar.
2. **Configure base branch & import**: Open **Settings**, confirm the **Base branch** (defaults to your current branch), save, and import an `.xlsx` / `.csv` file or add a text issue.
3. **Fix & merge locally**: Click **Fix** on a single item or **Fix all** to batch-process; once all fixes are on `bugfix/*`, click **Merge bug-fix branch into base branch**.

---

## Configuration & Statuses

Import requests accept up to 32 MiB. XLSX decompression is limited to 16 MiB per entry and 64 MiB cumulatively.

Merge or abandon the active integration branch before replacing the list. Appending remains available. With verification enabled, only an explicit pass permits automatic commit. Stopping AI conflict resolution leaves edits in place for manual review.

Each fix attempt uses a unique branch and worktree name. Creating a branch that already exists reports an error and preserves its worktree. Withdrawing an empty cherry-pick resets the defect state.

### Settings
| Option | Default | Description |
| --- | --- | --- |
| Base branch | Current branch | Target branch for creating worktrees and final `merge --no-ff` |
| Commit template | `fix(bug-{id}): {title}` | Supports `{id}`, `{title}`, `{summary}`, `{severity}`, `{state}`, `{link}`, `{date}` |
| Auto-apply to local branch | Enabled | Automatically cherry-picks finished fixes onto `bugfix/*`; disable to inspect diffs first |
| Build check | Disabled | Runs project build checks defined in `.agents/skills` or `.dsh/skills` before committing |
| Investigation mode | Ask early | "Ask early" pauses within ~15 steps on round 1 (scaling to 22/30 steps after clarifications); "Thorough" checks up to 30 steps first |
| Execution engine | DSH built-in (`spawn`) | Switch to `Codex CLI (codex)` to run via `@deepseek-ai/dsh-subagent-codex`; in `codex` mode, permissions follow that plugin's `permissionMode` instead of this chat's auto-review |
| Concurrency | `1` (`1–8`) | Global limit shared across batch and manual **Continue** runs; keep `1` on large repos to avoid checking out multiple full worktrees simultaneously |

### Defect Statuses
- `idle`: Ready to start, edit description, paste screenshots, or launch a fix.
- `preparing` / `running`: Queued or executing in an isolated worktree; expand the card to inspect embedded live progress, send mid-run guidance, or stop.
- `question`: Paused waiting for user input or confirmation; reply inline to continue.
- `done` / `pending`: Committed on an isolated branch, waiting to be cherry-picked onto `bugfix/*`.
- `applied`: Applied to the current `bugfix/*` branch; supports **Withdraw** or **Feedback & re-fix**.
- `conflict`: Cherry-pick hit a conflict; preview markers in the right sidebar or click **Resolve with AI**.
- `merged`: Merged back into the base branch via `git merge --no-ff`.
- `resolved` / `failed` / `stopped` / `discarded`: Manually marked fixed, failed, stopped, or discarded.

---

## Project Layout & Tests

```text
dsh-git-bugfix/
├── src/index.ts          # DSH host plugin entry, HTTP API routes, subagent adapter
├── src/client/           # DSH workbench UI, screenshot paste, sidebar diff/conflict viewer
├── cordis.patch.yml      # Cordis plugin patch manifest
├── src/lib/              # Git, state, spreadsheet parsing, orchestration and safety modules
├── dist/                 # Generated runtime code from npm run build or npm pack
├── locale/               # English & Chinese UI strings
└── test/                 # Node native unit & flow tests
```

Run syntax checks and the full test suite:

```bash
npm run build
npm run check
npm test
npm run verify:package
```

---

## License

[MIT](https://github.com/drypeek/dsh-git-bugfix/blob/main/package.json)
