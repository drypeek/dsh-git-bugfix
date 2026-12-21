![Import the defect list, fix each defect in its own local worktree, then review the comparison and apply it](preview.svg)

# Auto Bug Fix (`dsh-git-bugfix`)

A local Git-worktree bug-fix workbench that runs either as a **DeepSeek Harness (DSH)** plugin or as a standalone local Web app (`npx dsh-git-bugfix` / `git-bugfix`) using your installed **OpenCode / Codex / Antigravity / Claude** CLI.

## Highlights

- **Flexible import & screenshots**: Imports `.xlsx` (with row-anchored images and `attachmentDir`), `.csv` (UTF-8 / GB18030), and plain text in replace or append mode. Supports `Ctrl+V` screenshot paste in Import, Edit, and `question` reply boxes.
- **Worktree isolation**: Each defect runs inside `.dsh-git-bugfix/worktrees/` without modifying your active checkout. The plugin's Git wrapper blocks `push`, `fetch`, and `pull`, and runtime files stay in `.git/info/exclude`.
- **Diagnose-first & incremental memory**: Default `ask_first` pauses within ~15 steps when details are missing, surfacing questions and located clues inline; subsequent rounds expand to 22 / 30 steps. Caches a per-round project brief and compact summary of fixed items.
- **Single `bugfix/*` branch & conflict handling**: Commits from your template, cherry-picks onto `bugfix/<timestamp>`, previews conflicts in the right pane, supports **Resolve with AI**, withdraw/re-fix, and retryable cleanup.
- **Concurrency & embedded live progress**: Shares a global concurrency limit (`1–8`) across batch and manual runs. Expanded running cards display live progress and touched files directly.
- **Multi-AI CLI & standalone Web mode**: Switches between local **OpenCode**, **Codex**, **Antigravity (`agy`)**, and **Claude** CLIs with a multi-repo sidebar, returns the terminal immediately, and auto-exits 15s after all tabs close (or immediately via **Quit Server**).

## Quick Start

1. **In DSH**: Open a Git repo session, click **Auto Bug Fix**, confirm the base branch, and import a sheet or text issue.
2. **Standalone Web**: Run `npx dsh-git-bugfix` (or `git-bugfix --app` after global install), add a local Git repo in the sidebar, and pick an available CLI engine.

> Keeping an `AGENTS.md` and module docs at the repo root helps the agent locate the right files faster and follow project conventions.
