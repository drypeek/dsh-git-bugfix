# dsh-git-bugfix

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/drypeek/dsh-git-bugfix/blob/main/package.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js&logoColor=white)](package.json)
[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5-111827)](https://github.com/deepseek-ai/deepseek-harness)
[![npm downloads](https://img.shields.io/npm/dt/dsh-git-bugfix?logo=npm&label=npm%20downloads)](https://www.npmjs.com/package/dsh-git-bugfix)
[![GitHub last commit](https://img.shields.io/github/last-commit/drypeek/dsh-git-bugfix)](https://github.com/drypeek/dsh-git-bugfix/commits)
[![GitHub stars](https://img.shields.io/github/stars/drypeek/dsh-git-bugfix?style=social)](https://github.com/drypeek/dsh-git-bugfix)

English · [简体中文](README.md)

A local Git-worktree bug-fix workbench that runs either as a [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugin or as a standalone local Web tool backed by your installed **OpenCode / Codex / Antigravity / Claude** CLI.

Import an Excel/CSV defect sheet, or paste a short description and screenshots. Each bug is investigated and fixed in its own temporary Git worktree, committed onto a shared local `bugfix/*` branch, and merged back into your base branch with a single `git merge --no-ff` once you have reviewed the diffs.

---

## When This Helps

Most projects do not live entirely inside GitHub Issues and cloud PRs:

- Bug lists arrive as **Excel/CSV exports, screenshots, or pasted logs**;
- Fixing 10+ issues in a single chat mixes unrelated diffs together and makes reverting a single change messy;
- Local or intranet projects do not want to run cloud bots or push branches automatically.

`dsh-git-bugfix` keeps everything local: one isolated worktree per defect, one integration branch per round, no remote push.

---

## What It Does

- **Flexible import & screenshot paste**: Reads `.xlsx` (including row-anchored embedded images and `attachmentDir`), `.csv` (UTF-8 / GB18030), and plain text. Supports `Ctrl+V` screenshot paste inside Edit, Text Import, and `question` reply boxes.
- **Worktree isolation & local-only Git**: Each fix runs inside `.dsh-git-bugfix/worktrees/` branched from your chosen base branch, leaving your active checkout untouched. The plugin's Git wrapper blocks `push`, `fetch`, and `pull`, and runtime files are only added to `.git/info/exclude`.
- **Integration branch & conflict handling**: Finished fixes are committed from your template and cherry-picked onto `bugfix/<timestamp>`. Conflicts can be previewed in the right pane or handled with **Resolve with AI**, and individual fixes can be withdrawn or discarded.
- **Diagnose-first & incremental memory**: The default `ask_first` mode pauses early (≤ 15 steps) when requirements are unclear, showing questions and located clues inline. Subsequent rounds expand the budget (22 / 30 steps). A per-round project brief and compact summary of fixed items help avoid redundant searches.
- **Embedded live progress & concurrency limits**: Expanded running cards poll live progress and touched files directly. Batch and manual runs share a single concurrency cap (`1–8`; `1` is recommended for large repos).
- **Multi-AI CLI support (standalone Web mode)**: Detects installed **OpenCode**, **Codex**, **Antigravity (`agy`)**, and **Claude Code** CLIs in `PATH`, switchable right from the sidebar.

---

## Two Ways to Run

### Option 1: DeepSeek Harness (DSH) Plugin

Requires DSH `>= 0.2.2-rc.5` (`< 0.4.0-0`), Node.js `>= 20`, and Git `>= 2.36`.

- **Plugin Marketplace (recommended)**: open **Plugin Marketplace** in the DSH sidebar, search for `dsh-git-bugfix`, and install it.
- **CLI install**:

```bash
dsh plugin --profile desktop add dsh-git-bugfix@0.6.0
```

Open any Git repo session in DSH (send one message first in a new session) and click **Auto Bug Fix** in the conversation tab bar. You can also click **Create Standalone Desktop Shortcut** inside **Settings** to open the same repo data in the standalone Web window (just avoid running active fixes in both UIs on the same repo at the exact same time).

From local source:

```bash
git clone https://github.com/drypeek/dsh-git-bugfix.git
cd dsh-git-bugfix
npm ci
npm run build
dsh plugin --profile desktop add "link:/path/to/dsh-git-bugfix"
```

The source repo does not track `dist/`; `npm run build` generates `dist/index.js`, `dist/client.js`, `dist/cli.js`, and `dist/web.js`.

### Option 2: Standalone Local Web Workbench (no DSH required)

Requires Node.js `>= 20`, Git `>= 2.36`, and at least one of `opencode`, `codex`, `agy`, or `claude` in `PATH`.

```bash
# Try it directly without installing
npx dsh-git-bugfix

# Or install globally and run from any folder
npm install -g dsh-git-bugfix
git-bugfix
```

Useful flags:

- `git-bugfix --allow-auto-approve` opts into provider-specific automatic approval for trusted projects only.
- `git-bugfix --app`: opens in a standalone Edge/Chrome app window on Windows;
- `git-bugfix shortcut`: creates a Windows Desktop shortcut (opens in your default browser);
- `git-bugfix --cwd <repo>`: adds and selects that Git repo on startup;
- `git-bugfix --port <port>`: binds a specific port (default `3890`, falls back to a random port if busy);
- `git-bugfix --lang zh|en`: overrides CLI message language (defaults to system locale);
- `git-bugfix -f` / `--foreground`: keeps the server attached to your terminal.

By default, the CLI returns immediately so you can close the terminal. The server binds only to `127.0.0.1` with a per-launch token, stops automatically **15 seconds** after all workbench tabs close (waiting if a fix is still running), and also provides a **Quit Server** button in the sidebar. Saved repositories live in `~/.dsh-git-bugfix/workspaces.json`.

#### Permissions and project data

Web starts with restricted CLI arguments. Your CLI configuration still determines which files and commands the agent can access. The selected model service may receive defect descriptions, code or screenshots. Check those settings before using a repository. Git worktrees separate checkouts. They do not sandbox external processes or extend the plugin's Git restrictions to the CLI.

Normal fixes run in dedicated worktrees. Web skips automatic project briefs by default. A manual brief runs in the original repository, and AI conflict resolution runs in the merge directory. Wait for active operations to finish before restarting. Refresh after a concurrent edit conflict. Keep the login URL private.

#### Server Deployment Mode (Optional)

- **Personal remote dev machine (SSH tunnel, zero extra config)**:
  Run `git-bugfix --foreground --no-open --port 3890` on the remote host, forward the port with `ssh -L 3890:127.0.0.1:3890 user@your-server`, and open the printed URL locally.
- **Persistent team server (`--server` mode)**:
  ```bash
  BUGFIX_AUTH_TOKEN="replace-with-16plus-char-secret" git-bugfix --server \
    --host 0.0.0.0 --port 3890 \
    --allowed-roots /srv/repos \
    --public-origin https://bugfix.company.com
  ```
  - Unauthenticated requests to `/` serve a token login page; successful login sets an `HttpOnly; SameSite=Strict` cookie (`Secure` automatically over HTTPS / `X-Forwarded-Proto: https`).
  - Binding a non-loopback host requires a token of at least 16 characters.
  - `--allowed-roots` restricts browsing and adding repositories to whitelisted root directories (defaults to `--cwd` when omitted).
  - Disables local-only actions (`shutdown`, desktop shortcut, open local folder) and replaces **Quit Server** with **Sign Out**.
  - Behind Nginx, disable buffering for `/api/dsh-git-bugfix/events` (`proxy_buffering off;`).

---

## Workflow

```mermaid
flowchart TD
    A["Import defects (.xlsx / .csv / text / Ctrl+V screenshots)"] --> B["Create temporary worktree from base branch"]
    B --> C["AI investigates and edits in worktree"]
    C -->|"Needs info"| D["Pause at question, reply inline"]
    D --> C
    C -->|"Done"| E["Commit from template"]
    E --> F["cherry-pick onto bugfix/<timestamp>"]
    F -->|"Clean"| G["Remove temp worktree, mark applied"]
    F -->|"Conflict"| H["Preview markers / Resolve with AI"]
    H -->|"Resolved"| G
    G --> I["Merge back via git merge --no-ff"]
```

---

## Target Repo Tips

This tool only handles workflow orchestration and Git isolation—actual fix quality relies heavily on the target repository's own AI project setup and knowledge base. Preparing repo-level AI instruction files (such as `AGENTS.md` or `CLAUDE.md`), project documentation, and repo `skill`s (`.agents/skills/`, `.dsh/skills/`) significantly improves localization speed, fix accuracy, and overall efficiency while reducing guesswork.

---

## Settings & Statuses

| Option | Default | Description |
| --- | --- | --- |
| Base branch | Current branch | Target branch for fix worktrees and final `merge --no-ff` |
| Commit template | `fix(bug-{id}): {title}` | Supports `{id}`, `{title}`, `{summary}`, `{severity}`, `{state}`, `{link}`, `{date}` |
| Auto-apply | Enabled | Automatically cherry-picks finished fixes onto `bugfix/*` |
| Build check | Disabled | Runs repo verification checks; only explicit pass commits automatically |
| Investigation mode | Ask early | `ask_first` pauses within ~15 steps (22/30 after replies); `thorough` allows ~30 steps |
| Execution engine | Default / Auto-detect | Uses DSH built-in subagent in DSH; auto-detects `OpenCode / Codex / Antigravity / Claude` in standalone Web |
| Concurrency | `1` (`1–8`) | Shared global cap; keep `1` on large repos |

Defect statuses: `idle`, `preparing`, `running`, `question`, `done`, `pending`, `applied`, `conflict`, `merged`, `resolved`, `failed`, `stopped`, `discarded`.

Limits: import payload max 32 MiB; XLSX decompression max 16 MiB per entry and 64 MiB total. Merge or abandon an active integration branch before replacing the list (appending still works).

---

## Development & Tests

```bash
npm run build
npm run check
npm test
npm run test:web  # Requires Edge on Windows or Chrome on other systems
npm run verify:package
```

## License

[MIT](https://github.com/drypeek/dsh-git-bugfix/blob/main/package.json)
