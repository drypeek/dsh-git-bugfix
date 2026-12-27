# Changelog

## 0.6.2

- **DSH 0.4.0 Compatibility**: Widen `engines.dsh` from `>=0.2.2-rc.5 <0.4.0-0` to `>=0.2.2-rc.5 <0.5.0-0` so DeepSeek Harness `0.4.0-rc.1` and `0.4.x` can install and load the plugin (verified against DSH 0.4.0 `connection`, `subagents`, `slots`, and `sidebarRight` APIs).

## 0.6.1

- 修复在 DSH 桌面端点击「创建独立工作台桌面快捷方式」时，快捷方式目标指向 DSH Electron 主程序而非独立 Web 服务的问题（优先解析本机 `node.exe`，无全局 Node 时通过 `ELECTRON_RUN_AS_NODE=1` 兜底，并设置独立 Web 图标）。
- 桌面快捷方式改为使用系统默认浏览器标签页打开，不再强制 `--app` 独立窗口模式。

## 0.6.0

- **独立本地 Web 工作台**：新增 `git-bugfix` / `dsh-git-bugfix` CLI 入口（支持 `npx dsh-git-bugfix`、`npm install -g dsh-git-bugfix`、`--app` 独立应用窗口和 `git-bugfix shortcut` 桌面快捷方式）。复用现有 `Fixer`、工作台和 Diff 视图，左侧提供多仓库列表与本地目录浏览（记录保存在 `~/.dsh-git-bugfix/workspaces.json`），支持中英文终端提示与界面切换；关闭全部页面 15 秒后自动退出（修复进行中会等待任务结束），侧边栏底部提供「退出服务」按钮。
- **统一 AI 引擎与模型选择**：按 `OpenCode`、`Codex`、`Antigravity（agy）`、`Claude Code` 顺序自动探测本机 CLI。左侧栏将引擎与模型合并为统一选择卡片，支持动态读取本机可用模型列表（`opencode models`、`agy models`、`~/.codex/models_cache.json` / `models.json`、Claude 官方别名与自定义输入），按引擎独立记忆上次选择的模型并自动透传 `-m` / `--model`。
- **CLI 兼容与执行安全**：默认使用受限参数，按需通过 `--allow-auto-approve` 开启自动批准；适配 Codex `0.179.0`（含 Windows 沙箱兼容）、Antigravity `stream-json` 与 `--mode accept-edits`、OpenCode 与 Claude 结构化错误提取；Windows 上通过 `where.exe` 解析命令并以 `shell: false` 调用（消除 `DEP0190` 警告与参数转义问题）。
- **团队服务器双模式（`--server`）**：默认保持本机单人模式不变；显式启用 `--server` 支持 `--host`、`--auth-token` / `BUGFIX_AUTH_TOKEN` 固定密钥登录页（HTTPS 反代下自动带 `Secure` Cookie）、`--public-origin` 反代放行、`--allowed-roots` 目录白名单防越权，并自动禁用「退出服务」等本机专属操作。
- **并发保护与 DSH 宿主兼容**：新增跨窗口/跨进程文件锁保护 `state.json` 与 `workspaces.json`，加固关闭服务时的在途任务排空与取消链路；修复 DSH 宿主访问未注入 Cordis `ctx` 属性导致的视图白屏，在 DSH 设置面板新增「创建独立工作台桌面快捷方式」按钮，并补充了 DSH 插件市场安装说明。
- **文档与发布**：调整 README 顺序将 DSH 插件使用放在前面，新增 npm 下载量徽章，优化目标仓库 AI 配置与知识库配合说明，并支持 GitHub Release 自动打包上传 `.tgz` 产物。

## 0.5.0

- **Modular TypeScript Architecture**: Migrated host (`src/index.ts`, `src/lib/*`) and browser UI (`src/client/*`) to strict modular TypeScript compiled to `dist/index.js` and `dist/client.js`, with automated `npm run verify:package` tarball load verification in CI and release workflows.
- **DSH 0.3.0 Compatibility & Subagent Routing**: Removed unsupported `minimum` keyword from `OUTPUT_SCHEMA`, added `providerCapabilities` (`subagents.getProvider`), traced child subagent views back to the root conversation via `sessionQuery.traceSession` (`SessionRecord.header.id`) with cycle/depth guards and persisted `rootSessionId`, and instructed subagents never to call `send_message` to the main conversation.
- **Embedded Live Progress & UI Polish**: Embedded live progress polling directly inside expanded running bug cards (with `AbortController`, serialized timeout polling, and scope reset), kept polling active while `batch.activeKeys` is non-empty during `autoApply`, removed the redundant non-clickable `Expand` label on collapsed cards, fixed toast auto-dismiss during polling, and prevented `Enter`/`Space` on header buttons from collapsing cards.
- **Safety, Concurrency & Merge Hardening**: Added operation-level admission guards (`withOperation`), AI conflict resolution index/worktree snapshot validation (`indexGuard` / `originalConflicts`), explicit `confirmCleanup` confirmation before integration discards unapplied fixes, mid-run `continueDefectFix` guidance handling during commit/apply, per-caller abort when waiting on shared `briefPromise`, rollback worktree cleanup without leaking/locking `preservedBranch`, and external-merge cleanup in `reconcileMerge`.
- **Verification & Cleanup Hardening**: Fixed `verificationVerdict` for empty `checks: []`, decimal timings, `exitCode: 0`, compact Chinese/CS zero-error text (`错误0`, `错误数 0`, `0 个 CS 错误`), `node --test` `# fail 0`, and skip-only checks; added canonical `realpath` checks, Windows leftover empty-tree and partially removed owned worktree cleanup, temp `apply` worktree retry support, already-deleted owned branch handling, protection against deleting branches still owned by `applied` defects or merged integrations, atomic `RepoStore.save` retry/cleanup on Windows, and pre-0.4.1 `ownedBranches` recovery for `bugfix/row-*` branches.
- **Bug Fixes & Docs**: Fixed `extractStructuredFromText` fallback filtering, `readAttachmentFile` directory `EISDIR` check, `editDefectRecord` pre-mutation validation, `discardDefect` full field reset, `rebuildBrief` empty-list no-op guard, and refreshed plugin marketplace descriptions, READMEs, and detail docs.

## 0.4.2

- **Follow-up Re-fix Context & Branch Reuse**: Preserve the previous round's unified diff (`<previous_diff>`) and add a diff self-check instruction when continuing with user feedback; when following up on an `applied` fix, withdraw from the integration branch while preserving and re-attaching the original defect branch in a new worktree directory (falling back to a fresh branch if unavailable).
- **DSH 0.3 Compatibility**: Widen `engines.dsh` from `>=0.2.2-rc.5 <0.3.0-0` to `>=0.2.2-rc.5 <0.4.0-0` so DeepSeek Harness `0.3.0-rc1` and `0.3.x` can install the plugin.

## 0.4.1

- Check worktree identity and expected commits before modifying Git state. Cleanup no longer sweeps branches by name.
- Prevent duplicate starts, retries and applies. Skip empty picks safely and block replacement imports during an active integration.
- Require an explicit passing report when verification is enabled. Allow users to stop AI conflict resolution before commit.
- Share concurrent repository loads, protect unreadable state files and redirected paths, and support retrying attachment cleanup.
- Extract prompt construction, verification and branch lifecycle helpers from the scheduler.

## 0.4.0

- **Feedback Re-fix**: Allow follow-up feedback on completed and applied fixes, reserving the task during preparation to prevent duplicate withdrawal and duplicate fix launches.

- **Excel Embedded Image & Attachment Path Support**: Extract row-anchored drawing images (`oneCellAnchor` / `twoCellAnchor`) directly from `.xlsx` sheets into defect attachments (deduplicated on re-import), add generic header aliases for `attachmentDir` (`附件目录` / `附件路径`) and `创建日期` / `提交日期`, and pass `attachmentDir` in the fix prompt with relative/absolute path context.
- **Worktree Status Display Fix**: Hide the `隔离工作区` (`Worktree`) detail row for freshly imported `idle` defects that have not started yet, instead of misleadingly showing `工作区已清理`.

## 0.3.3

- **Codex Subagent Engine Support**: Added an **Execution engine** (`subagentProvider`: `spawn` | `codex`) setting to dispatch fixes, project context briefs, and AI conflict resolution through `@deepseek-ai/dsh-subagent-codex`, omitting `outputSchema`/`agentOptions` for `NO_START_CAPABILITIES` providers and parsing trailing fenced `json` result blocks in `interpretResult`.

## 0.3.2

- **Plugin Detail & Docs**: Expanded `docs/DETAIL.zh.md`, `docs/DETAIL.md`, `locale/*.json`, `README.md`, and `README.en.md` with full feature highlights, quick start, tiered resume budgets, and concurrency notes.
- **CI & Repo Hygiene**: Added `.github/workflows/ci.yml` (`npm run check` + `npm test` on Ubuntu & Windows) and ignored `*.tgz`, `.dsh-bugfix/`, and `.dsh-git-bugfix/` in `.gitignore`.

## 0.3.1

- **Concurrency & Resume Pacing**: Enforce `settings.parallel` globally across batch and manual runs (`continueFix` / `startSingle` / `retry` queue in `preparing` and take priority over queued batch items), and apply a tiered step budget (`≤ 22/28` after 1st guidance, `≤ 30/35` after 2nd+) for `ask_first` continuation rounds.
- **Auto-Review Resilience & UI Polish**: Instruct subagents not to retry blocked writes or request review bypasses in tool arguments, preserve trailing `outputText` details on abnormal exit, fix the batch-start button tooltip, and replace the duplicate `Needs input` hint with a `Ctrl+V` screenshot paste hint.

## 0.3.0

- **Full Lifecycle & Cleanup Feedback**: Merging or resetting `bugfix/*` now deletes all per-defect branches and resets unmerged cards back to `idle`, cleans up orphan worktrees/branches under verified `.dsh-git-bugfix` paths, and surfaces locked-directory failures in a warning banner with **Open folder**, **Retry cleanup**, and **Dismiss**.

## 0.2.0

- Add diagnosis modes, a diagnose-first workflow, per-round project briefs and incremental fix context.
- Add per-defect lifecycle controls, card-wide collapse, and screenshot paste when continuing a fix.

- Restrict worktree and attachment cleanup to verified plugin-owned paths, including symlink checks.
- Preserve unrelated defects when deletion requests run concurrently.
- Isolate screenshot directories by defect key and preserve other files in legacy shared directories.

## 0.1.0

Initial public release of `dsh-git-bugfix`:

- Preserve existing branches and worktrees, with unique names for each fix attempt.
- Safely withdraw empty cherry-picks, including after a restart.
- Report Git status and persistence failures, and allow subsequent persistence retries.
- Limit XLSX decompression to 16 MiB per entry and 64 MiB cumulatively.

- **Import & Editing**: Excel (`.xlsx`), CSV (`.csv`, UTF-8 & GB18030), and plain text import (`Replace` / `Append` modes), inline defect description editing (`editDefect`), and `Ctrl+V` screenshot paste with automatic temporary attachment cleanup (zero local accumulation) and graceful non-vision fallback.
- **Isolated Local Worktrees**: Every defect runs in an isolated temporary worktree under `.dsh-git-bugfix/worktrees/` branched from the selected base branch, with `.git/info/exclude` protection and runtime blocking of `git push` / `fetch` / `pull`.
- **Single Local `bugfix/*` Branch & AI Conflict Resolution**: Automatic templated commits, `cherry-pick` integration, conflict file preview (`<<<<<<< / ======= / >>>>>>>`), AI conflict resolution with optional user guidance, automatic queue drain, `git merge --no-ff` back to the base branch, and per-defect branch cleanup.
- **Queue & Progress Controls**: Withdraw & re-fix (`withdraw`), discard, clear list, live progress (`activity`) with mid-run steering (`continueFix`), pause for clarification (`needs_input`), and compact handled cards.
