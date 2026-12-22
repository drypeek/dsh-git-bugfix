# dsh-git-bugfix

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/drypeek/dsh-git-bugfix/blob/main/package.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js&logoColor=white)](package.json)
[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5-111827)](https://github.com/deepseek-ai/deepseek-harness)
[![npm downloads](https://img.shields.io/npm/dt/dsh-git-bugfix?logo=npm&label=npm%20downloads)](https://www.npmjs.com/package/dsh-git-bugfix)
[![GitHub last commit](https://img.shields.io/github/last-commit/drypeek/dsh-git-bugfix)](https://github.com/drypeek/dsh-git-bugfix/commits)
[![GitHub stars](https://img.shields.io/github/stars/drypeek/dsh-git-bugfix?style=social)](https://github.com/drypeek/dsh-git-bugfix)

[English](README.en.md) · 简体中文

一个基于本地 Git worktree 的多缺陷自动修复工作台，既可以作为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的第三方插件使用，也可以直接作为独立本地 Web 工具运行，搭配本机已安装的 **OpenCode / Codex / Antigravity / Claude** CLI 使用。

把 Excel / CSV 缺陷表导进来，或者粘贴文字描述和截图，每条缺陷都会在独立的临时 worktree 里修复并提交，汇总到一条本地 `bugfix/*` 分支。看过 Diff（或处理完冲突）之后，再一次 `git merge --no-ff` 合回目标分支。

---

## 适用场景

很多项目并不是走 GitHub Issue + 云端 PR 那套流程，日常遇到的大多是：

- 测试和验收同事发来的是 **Excel / CSV 表格、群里截图、或者几行报错日志**；
- 在一个聊天窗口里连着改十几个 Bug，工作区很快就会混在一起，回滚和看 Diff 都很麻烦；
- 内网或桌面项目不想搭 CI Runner，也不想把代码交给远端机器人去推分支。

`dsh-git-bugfix` 只做本地调度：每个 Bug 单独开一个 worktree，改完提交到汇总分支，不往远端推代码。

---

## 主要功能

- **表格、文字和截图导入**：支持 `.xlsx`（自动提取同行嵌入图片和 `附件目录` 路径）、`.csv`（UTF-8 / GB18030）以及纯文本；编辑框、文字导入和「待补充」回复框都支持 `Ctrl+V` 贴图。
- **worktree 隔离，纯本地 Git 操作**：每条缺陷在 `.dsh-git-bugfix/worktrees/` 里基于你选定的基线分支单独修改，不碰你当前正在写代码的工作目录。插件自己的 Git 封装会拦截 `push`、`fetch` 和 `pull`；运行时目录只写进 `.git/info/exclude`，不改项目里的 `.gitignore`。
- **汇总分支与冲突处理**：修完一条就按模板 commit 并 `cherry-pick` 到 `bugfix/<timestamp>`。如果冲突，可以在右侧栏直接看冲突块，也可以点「AI 解决冲突」尝试处理，或者撤回、丢弃某一条重修。
- **先诊断再改 + 增量记忆**：默认的「及时追问」模式会在前 15 步做轻量定位，缺少关键条件或有歧义就先停在「待补充」把问题和线索摆出来；你补充后再逐步放宽步数（22 / 30 步）。同轮还会缓存项目简报和已修缺陷摘要，减少重复翻目录。
- **内嵌实时进度与并行控制**：展开运行中的卡片就能看到实时进度和改动文件。批量修复和手动点击「修复 / 继续修复」共用同一个并行数上限（1–8），大型仓库建议保持 `1`。
- **多 AI CLI 支持（独立 Web 模式）**：自动检测本机 `PATH` 中已安装的 **OpenCode**、**Codex**、**Antigravity（`agy`）**、**Claude Code**，在左侧栏顶部点一下就能切换。

---

## 两种使用方式

### 方式一：作为 DeepSeek Harness（DSH）插件

环境要求：DSH `>= 0.2.2-rc.5`（`< 0.4.0-0`）、Node.js `>= 20`、Git `>= 2.36`。

- **插件市场安装（推荐）**：在 DSH 左侧栏打开 **「插件市场」**，搜索 `dsh-git-bugfix` 点击安装即可。
- **命令行安装**：

```bash
dsh plugin --profile desktop add dsh-git-bugfix@0.6.0
```

在 DSH 里打开任意 Git 仓库会话（新会话先发一条消息），点击顶部页签栏右侧的 **「Bug 自动修复」** 即可。如果想偶尔切换到独立 Web 窗口，在插件「设置」里点 **「创建独立工作台桌面快捷方式」** 就行（两边共用同一个 `<仓库>/.dsh-git-bugfix/state.json`，不过同一时间不要在两边同时点同一个仓库的修复）。

从本地源码安装/开发：

```bash
git clone https://github.com/drypeek/dsh-git-bugfix.git
cd dsh-git-bugfix
npm ci
npm run build
dsh plugin --profile desktop add "link:/path/to/dsh-git-bugfix"
```

源码仓库不提交 `dist/`，`npm run build` 会生成 `dist/index.js`、`dist/client.js`、`dist/cli.js` 和 `dist/web.js`。

### 方式二：独立本地 Web 工作台（不需要 DSH）

需要 Node.js `>= 20`、Git `>= 2.36`，以及本机至少安装了一个 `opencode` / `codex` / `agy` / `claude` CLI。

```bash
# 免安装直接试跑
npx dsh-git-bugfix

# 或者全局安装一次，之后任意目录都能运行
npm install -g dsh-git-bugfix
git-bugfix
```

常用参数：

- `git-bugfix --allow-auto-approve`：仅对可信仓库启用 CLI 的自动批准模式，具体范围取决于引擎；
- `git-bugfix --app`：在 Windows 上优先用 Edge / Chrome 独立应用窗口打开（无多余标签栏）；
- `git-bugfix shortcut`：在 Windows 桌面生成启动快捷方式，双击即可打开；
- `git-bugfix --cwd <仓库路径>`：启动时自动把指定仓库加入左侧列表并选中；
- `git-bugfix --port <端口>`：指定监听端口（默认 `3890`，被占用时自动换随机端口）；
- `git-bugfix --lang zh|en`：指定终端提示语言（默认跟随系统）；
- `git-bugfix -f` / `--foreground`：留在当前终端前台运行，方便看日志调试。

几点说明：
- 默认启动后终端会立刻返回，可以直接关掉终端窗口；
- 服务只监听 `127.0.0.1` 并带一次性 Token 校验；
- 关闭全部工作台页面 **15 秒** 后服务会自动退出（若还有修复在跑，会等任务结束再退），也可以随时点左侧栏底部的 **「退出服务」** 立即关闭；
- 添加过的仓库列表保存在 `~/.dsh-git-bugfix/workspaces.json`，下次打开还在。

#### 执行权限与项目数据

独立 Web 默认使用受限的 CLI 参数，不主动开启完整的自动批准。CLI 仍可根据本机配置读写文件、执行命令，并将缺陷描述、代码或截图发送给所选模型服务。请先确认仓库可信，并检查 CLI 的权限和数据处理设置。Git worktree 只隔离工作目录，不能限制外部程序的系统权限。插件自身的 Git 限制也不约束独立 CLI。

普通修复在独立 worktree 运行。Web 默认跳过自动生成简报，手动刷新简报会在原仓库运行，AI 冲突处理会在实际合并目录运行。退出时请等待任务收尾完成。多个窗口可以选择不同项目，同一仓库出现状态冲突时请刷新后重试。登录链接包含本次服务的访问凭证，请勿分享。

#### 服务器部署模式（可选）

- **个人远程开发机（推荐 SSH 端口转发，零额外配置）**：
  在服务器上运行 `git-bugfix --foreground --no-open --port 3890`，本机执行 `ssh -L 3890:127.0.0.1:3890 user@your-server`，再用本机浏览器打开终端打印的地址。
- **团队内网常驻服务（`--server` 模式）**：
  ```bash
  BUGFIX_AUTH_TOKEN="替换为至少16位随机密钥" git-bugfix --server \
    --host 0.0.0.0 --port 3890 \
    --allowed-roots /srv/repos \
    --public-origin https://bugfix.company.com
  ```
  - 未认证访问 `/` 时显示密钥登录页，登录态写入 `HttpOnly; SameSite=Strict` Cookie（HTTPS 反代下自动带 `Secure`）；
  - 绑定非本机地址时强制要求至少 16 位的访问密钥；
  - `--allowed-roots` 限制只能浏览和添加白名单目录内的 Git 仓库（未指定时默认锁定在 `--cwd`）；
  - 自动禁用「退出服务」、桌面快捷方式和打开本机目录等本机专属操作，左下角替换为「退出登录」；
  - 若前置 Nginx 反向代理，请对 `/api/dsh-git-bugfix/events` 设置 `proxy_buffering off;`。

---

## 简单流程

```mermaid
flowchart TD
    A["导入缺陷（.xlsx / .csv / 文字 / Ctrl+V 截图）"] --> B["基于基线分支创建临时 worktree"]
    B --> C["AI 在 worktree 中排查并修改"]
    C -->|"需要确认"| D["暂停在「待补充」，回复后继续"]
    D --> C
    C -->|"完成"| E["按模板 commit"]
    E --> F["cherry-pick 到 bugfix/<timestamp>"]
    F -->|"无冲突"| G["清理临时 worktree，卡片标为「已合入 bug-fix 分支」"]
    F -->|"有冲突"| H["右侧栏预览冲突 / AI 解决冲突"]
    H -->|"解决"| G
    G --> I["确认无误后 git merge --no-ff 合回基线分支"]
```

---

## 关于目标仓库的配合

本工具只负责多缺陷流程编排与 Git 隔离，实际修复效果很大程度上依赖目标仓库自身完善的 AI 项目配置与知识库配合。建议在目标仓库中提前准备好项目级 AI 规则文件（如 `AGENTS.md`、`CLAUDE.md`）、模块说明或知识库文档，以及仓库级 `skill`（`.agents/skills/`、`.dsh/skills/`）。这些上下文配置越完整，AI 定位问题越快、修复准确率越高，整体排查效率也会明显提升，同时能减少盲目搜索和改偏的情况。

---

## 常用设置与状态

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| 基线分支 | 当前分支 | 创建修复 worktree 和最终 `merge --no-ff` 的目标分支 |
| 提交注释模板 | `fix(bug-{id}): {title}` | 支持 `{id}`、`{title}`、`{summary}`、`{severity}`、`{state}`、`{link}`、`{date}` |
| 自动合入本地分支 | 开启 | 修完自动 `cherry-pick` 到 `bugfix/*`；关闭后可先逐条看 Diff 再手动合入 |
| 编译验证 | 关闭 | 开启后按仓库 skill 执行编译/测试检查，明确通过才自动提交 |
| 排查策略 | 及时追问 | `及时追问` 首轮 ≤15 步，补充后放宽至 22/30 步；`深度排查` 允许最多 30 步 |
| 执行引擎 | 默认 / 自动检测 | DSH 内默认用内置子代理；独立 Web 自动检测 `OpenCode / Codex / Antigravity / Claude` CLI |
| 并行数 | `1`（`1–8`） | 全局并发上限，大型仓库建议保持 `1` |

常见状态：`idle`（待修复）、`preparing` / `running`（准备中 / 修复中）、`question`（待补充）、`done` / `pending`（待合入分支）、`applied`（已合入 bug-fix 分支）、`conflict`（合并冲突）、`merged`（已合并到基线）、`resolved`（已标记修复）、`failed`（失败）、`stopped`（已停止）、`discarded`（已放弃）。

限制说明：导入请求最大 32 MiB；XLSX 单条目解压上限 16 MiB、累计 64 MiB。有活动汇总分支时，需先合并或放弃再覆盖导入（追加导入不受影响）。

---

## 开发与测试

```bash
npm run build
npm run check
npm test
npm run test:web  # 需要本机 Windows Edge 或其他系统上的 Chrome
npm run verify:package
```

## 开源协议

[MIT](https://github.com/drypeek/dsh-git-bugfix/blob/main/package.json)
