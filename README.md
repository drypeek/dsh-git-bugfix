# dsh-git-bugfix

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/drypeek/dsh-git-bugfix/blob/main/package.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js&logoColor=white)](package.json)
[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5-111827)](https://github.com/deepseek-ai/deepseek-harness)
[![GitHub last commit](https://img.shields.io/github/last-commit/drypeek/dsh-git-bugfix)](https://github.com/drypeek/dsh-git-bugfix/commits)
[![GitHub repo size](https://img.shields.io/github/repo-size/drypeek/dsh-git-bugfix)](https://github.com/drypeek/dsh-git-bugfix)
[![GitHub stars](https://img.shields.io/github/stars/drypeek/dsh-git-bugfix?style=social)](https://github.com/drypeek/dsh-git-bugfix)

[English](README.en.md) · 简体中文

这是一个为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）打造的 **Git 隔离自动修 Bug 工作台插件**（第三方插件，非官方项目）。

你只需要把缺陷表格（Excel / CSV）导进来，或者随手粘一段问题描述与报错截图，AI 就会在**互不干扰的本地临时 Git worktree** 里自动排查并修改代码，最后把所有修复集中到一条本地 `bugfix/*` 分支上，由你审阅 Diff 或化解冲突后，一键非快进合并（`git merge --no-ff`）回基线分支。

---

## 为什么需要它？（适用场景与痛点）

市面上的 Git 自动修 Bug 机器人（如 GitHub Copilot Coding Agent、SWE-agent 等）大多绑定 **GitHub Issue + 云端 CI + PR 流程**，但实际开发中大量项目并不走这条路。本插件定位为**本地桌面端的多缺陷隔离清理工作台**，专门解决以下高频痛点：

- **缺陷来源不在 GitHub Issue 里**：测试验收、内网/政企或交付项目中，Bug 往往以 **Excel / CSV 导出表、聊天群截图、零散报错文本** 的形式出现，无需云端 Issue 或 Webhook 即可直接导入处理。
- **多个 Bug 同时在聊天框里改容易乱成一团**：在普通 AI 对话中连续修 5～20 个问题，很容易污染当前未提交的开发工作区，所有 Diff 混在一起、单条回滚困难。本插件为每条缺陷分配独立临时 Git worktree，修完自动按条提交并汇总到一条本地 `bugfix/*` 分支，支持单条 **撤回重修** 与逐条 Diff 审阅。
- **内网与零基础设施门槛**：无需部署服务端、CI Runner 或配置远端 Token；插件自身只执行本地 Git 操作。请根据项目需要配置宿主和外部子代理的权限。

---

## 核心特性

### 1. 怎么导入都行，支持编辑与截图粘贴
- **表格导入（`.xlsx` / `.csv`）**：不挑导出模板，只要表格里包含标题或描述列（例如 `缺陷概述`、`问题描述`、`标题`、`summary`、`title`、`description` 等）即可自动识别；支持提取 `.xlsx` 同行嵌入图片作为附带截图，识别 `附件目录`（相对/绝对路径）一并传给 AI，并兼容 UTF-8 与 Windows Excel 导出的中文 CSV（GB18030）。
- **文字导入**：临时想到一个需求、或复制了一段报错堆栈不想在聊天窗口里直接改？点「文字导入」粘贴进去即可加入队列自动修复。
- **支持粘贴图片（`Ctrl+V`）**：在「编辑描述 / 补充描述」或「文字导入」弹窗中可直接粘贴截图随缺陷一并下发给 AI；若当前子代理/模型不支持识图，提示词会引导其忽略图片并依据文字继续排查，**不会中断修复流程**。合并、清理或覆盖移除缺陷时会清理相应截图，失败后可重试。
- **灵活管理队列**：支持 **覆盖导入** / **追加导入**、直接修改原有缺陷描述（修正表格读取偏差）、未开始时单条 **「删除」** / **「标记已修复」**、修复中单条 **「停止」**、**「撤回重修」**、**「丢弃修复」** 以及 **「清空列表」**。

### 2. Git worktree 安全隔离，绝不触碰当前工作区
- **独立临时工作区**：每条缺陷都在 `.dsh-git-bugfix/worktrees/` 下的独立临时 Git worktree 中基于你指定的**基线分支**最新提交开展修改，完全不会污染你当前正在开发的工作目录和未提交改动。
- **零远端操作**：插件的 Git 封装拒绝 `push`、`fetch` 和 `pull`。子代理、仓库脚本和 Git 钩子的网络权限由宿主及运行环境控制。
- **防污染策略**：插件运行时目录 `.dsh-git-bugfix/` 仅写入本地仓库的 `.git/info/exclude`，绝不修改项目自身的 `.gitignore`。

### 3. 本地 `bugfix/*` 汇总分支与 AI 冲突化解
- **按模板自动提交与汇总**：每修完一条缺陷，自动按配置模板生成本地 commit，并 `cherry-pick` 到本轮汇总分支（如 `bugfix/20261204-090830`）。
- **冲突预览与 AI 一键解冲突**：若 `cherry-pick` 发生冲突，流程会暂停并高亮冲突文件。你可以在右侧栏直接预览 `<<<<<<< / ======= / >>>>>>>` 冲突块，也可以点击 **「AI 解决冲突」** 让子代理尝试自动化解，再继续或中止；解决后队列中等待合入的 `pending` 修复会自动接续合入。
- **整洁的非快进合并**：整批处理完成后，点击 **「合并 bug-fix 分支到基线分支」**，使用 `git merge --no-ff` 一次性合回基线分支，并自动清理单条缺陷临时分支，只保留清晰的汇总提交记录。

### 4. 先诊断后动手、增量记忆与卡片内问答
- **先诊断/澄清 + 分层步数控制**：
  - **及时追问（`ask_first`，默认）**：首轮以 ≤15 步（绝对上限 25 步）做轻量只读定位（允许按需执行少量 `git log -n 5` / `git show` 核对历史提交意图）；一旦遇到描述缺少关键条件、多方案歧义或疑似与前序修复重复，**立即停止探索并暂停在「待补充」**，禁止硬猜或写展示层兜底。用户回答补充后，插件按轮次分层放宽步数（第 1 次补充后建议 ≤22 步、上限 28 步；第 2 次及以上补充后建议 ≤30 步、上限 35 步），避免频繁二次打断。
  - **深度排查（`thorough`）**：允许最多 30 步充分核查相关源码、配置与文档后再决定修改或提问。
- **全局并发限制与插队排队**：批量修复与手动触发的「继续修复 / 修复 / 重新修复」共享同一个全局 `并行数` 上限；槽位已满时，人工触发的任务会先进入 `准备中` 状态排队，并在当前任务完成后**优先于批量队列中的剩余缺陷**执行，杜绝突破并发上限。
- **自动审查边界与异常输出保留**：若运行环境启用了只读目录或自动审查拦截，子代理会被约束不得重试受阻写入或请求“绕过审查”，避免连带拦截结构化汇报；即使异常退出未返回结构化结果，也会保留子代理最后输出的线索与阻塞说明到卡片详情中。
- **卡片内直接问答与线索交接**：暂停时卡片会列出 **【需要确认】** 的具体问题以及 **【已定位线索】**（文件路径、行号与结论）；你只需在卡片内写下一句话（支持 `Ctrl+V` 直接粘贴补充截图）并点击 **「继续修复」**，下一轮会直接基于已定位线索动手，大幅减少重复排查与 token 消耗。
- **每轮项目简报 + 增量记忆**：每轮首次修复自动生成一次项目结构速览（`repoBrief`）并透传主仓库根目录的 `AGENTS.md`；随着本轮缺陷陆续修完，后续缺陷还会收到极简的 **本轮已修复缺陷增量记忆**（编号、原因、改动、涉及文件），用于识别关联/重复缺陷及同文件冲突。汇总分支合并、放弃或清空列表后，本轮记忆自动完全清空。
- **整行折叠、内嵌实时进度与完整清理**：所有状态的卡片均支持整行点击与前方 `▸`/`▾` 图标折叠/展开；修复中展开卡片直接内嵌实时进度与文件改动预览（自动轮询并在收起/切换时取消）；修复完成后卡片以 **「原因 / 修改」** 极简两行展示；合并或放弃 `bugfix/*` 分支时同步清理所有单条分支（未合入缺陷自动重置回「待修复」），若遇目录占用删除失败则弹出告警横幅支持 **「打开目录」** 与 **「重试清理」**。
- **DSH 0.3.0 子代理兼容**：自动适配子代理 provider 能力与 `OUTPUT_SCHEMA`，在子代理视图中可通过 `sessionQuery.traceSession` 回溯主对话并支持重启后恢复，同时禁止子代理向主对话误发 `send_message`。

---

## 强烈建议：配合目标仓库的 AI 配置使用

> [!IMPORTANT]
> 本插件是通用的工作流调度器。**自动修复的命中率、定位速度、token 消耗以及是否能做到“修根因不兜底”，高度依赖目标仓库自身的 `AGENTS.md`、知识库文档和缺陷修复 `skill` 配置。**

如果目标仓库完全没有工程上下文，子代理在面对复杂业务时容易耗费大量步数摸索甚至猜错方向。建议在被修复的仓库中提前准备好以下三类配置：
1. **`AGENTS.md`（项目记忆与架构红线）**：放在仓库根目录（即使尚未 `git commit`，插件也会自动透传到临时 worktree）。建议写清：前后端/配置目录职责、禁止展示层兜底或禁止修改的公共模块、编码与换行约定（如 `UTF-8 BOM`/`CRLF`）、常用编译/测试命令。
2. **业务知识库与设计文档（如 `docs/`、`knowledge/`）**：沉淀模块业务口径、配置字段含义与常见排错路径，让子代理按缺陷关键词精准查阅，而不是盲目通读代码或翻找大量历史提交。
3. **缺陷修复 `skill`（`.agents/skills/` 或 `.dsh/skills/`）**：在插件「设置」中指定仓库自带的缺陷修复 skill，用于约束定位顺序、模式确认与编译验证方式（插件会自动跳过其中“写外部台账”和“通读全仓”的步骤，并与先诊断/澄清规则协同工作）。

---

## 工作流程一览

```mermaid
flowchart TD
    A["导入缺陷 (.xlsx / .csv / 纯文本 / Ctrl+V 截图)"] --> B["基于基线分支创建独立临时 worktree"]
    B --> C["AI 子代理在隔离 worktree 中排查并修改"]
    C -->|"需人工确认"| D["暂停在「待补充」，补充后继续"]
    D --> C
    C -->|"修复完成"| E["按模板生成本地 commit"]
    E --> F["cherry-pick 至本轮汇总分支 bugfix/<timestamp>"]
    F -->|"正常合入"| G["清理临时 worktree，卡片折叠为「已合入 bug-fix 分支」"]
    F -->|"发生冲突"| H["右侧栏预览冲突 / 填写指导意见点击「AI 解决冲突」"]
    H -->|"解决完成"| G
    G --> I["审阅无误后：git merge --no-ff 合回基线分支并清理单条临时分支"]
```

---

## 安装与更新

### 环境要求
- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）`>= 0.2.2-rc.5`（`< 0.4.0-0`）
- Node.js `>= 20`
- Git `>= 2.36`

### 安装步骤

从 npm 安装：

```bash
dsh plugin --profile desktop add dsh-git-bugfix@0.5.0
```

从本地源码安装：

```bash
git clone https://github.com/drypeek/dsh-git-bugfix.git
cd dsh-git-bugfix
npm ci
npm run build
dsh plugin --profile desktop add "link:/path/to/dsh-git-bugfix"
```

源码仓库不提交 `dist/` 生成目录。本地链接前以及修改 TypeScript 源码后，请运行 `npm ci`（首次安装）和 `npm run build`。执行 `npm pack` 时会自动构建服务端入口 `dist/index.js` 和浏览器入口 `dist/client.js`。

> [!TIP]
> 如果你之前安装过旧包名 `dsh-bugfix`，建议先执行 `dsh plugin --profile desktop remove dsh-bugfix` 移除旧链接，再安装 `dsh-git-bugfix`。

安装后默认启用：
- 修改过后端 TypeScript 文件（`src/index.ts`、`src/lib/`）后运行 `npm run build`，然后重启一次 DSH；
- 修改前端 TypeScript 文件（`src/client/`）后运行 `npm run build`，刷新 DSH 页面即可生效。

---

## 三步快速上手

1. **打开工作台**：在 DSH 中进入任意 Git 仓库会话（新会话需先发一条消息以激活会话上下文），在顶部页签栏右侧点击 **「Bug 自动修复」**。
2. **确认基线分支并导入**：首次使用打开 **「设置」**，确认目标 **基线分支**（默认已选中当前分支）并保存；随后通过 **「导入表格 (Excel/CSV)」** 或 **「文字导入」** 添加待修缺陷。
3. **自动修复与本地合并**：点击单条 **「修复」** 或顶部 **「自动修复」** 批量处理；所有修复合入 `bugfix/*` 分支后，点击 **「合并 bug-fix 分支到基线分支」** 完成本地合并。

---

## 配置与状态说明

导入请求最大为 32 MiB。XLSX 解压后的单个条目最大为 16 MiB，累计解压上限为 64 MiB。

存在活动汇总分支时，请先合并或放弃该分支，再覆盖导入。追加导入仍可使用。启用验证后，只有明确报告通过的修复才会自动提交。AI 解冲突期间可以停止 AI 并转为手动处理，已写入的内容会保留。

每次修复使用带唯一标识的分支和工作区名称。创建时发现已有分支会报错，保留已有工作区。空 cherry-pick 的撤回只重置该缺陷的状态。

### 常用设置项
| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| 基线分支 | 当前分支 | 每次创建修复 worktree 和最终 `merge --no-ff` 的目标分支 |
| 提交注释模板 | `fix(bug-{id}): {title}` | 支持 `{id}`、`{title}`、`{summary}`、`{severity}`、`{state}`、`{link}`、`{date}` |
| 自动合入本地分支 | 开启 | 修复完成后自动 `cherry-pick` 到当前 `bugfix/*` 分支；关闭后可先逐条验 Diff 再手动合入 |
| 编译验证 | 关闭 | 开启后会在修复结束前按仓库 `.agents/skills` 或 `.dsh/skills` 流程做编译检查 |
| 排查策略 | 及时追问 | 「及时追问」首轮 ≤15 步发现缺信息/有歧义时立刻暂停提问（省 Token），补充后分层放宽至 22/30 步；「深度排查」允许 ≤30 步充分验证后再决定是否提问 |
| 执行引擎 | DSH 内置子智能体（`spawn`） | 可切换为 `Codex CLI（codex）` 调用 `@deepseek-ai/dsh-subagent-codex`；切换为 `codex` 后权限由该插件自身的 `permissionMode` 控制，不再继承当前对话自动审查 |
| 并行数 | `1`（范围 `1–8`） | 全局并发上限（批量与「继续修复」共享）；大型仓库建议保持 `1`，避免同时检出多个完整 worktree 占用过多磁盘与内存 |

### 缺陷状态流转
- `待修复 (idle)`：等待修复，可直接编辑描述、粘贴截图或点击修复。
- `准备中 (preparing)` / `修复中 (running)`：正在排队或独立 worktree 中运行子代理，展开卡片即可查看内嵌实时进度，并支持「补充并继续」或「停止」。
- `待补充 (question)`：AI 需要额外信息或确认，补充后点击继续修复。
- `修复完成 (done)` / `待合入分支 (pending)`：已在独立分支完成提交，等待或正在合入 `bugfix/*` 汇总分支。
- `已合入 bug-fix 分支 (applied)`：已合入本轮 `bugfix/*` 分支，可随时「撤回重修」或「补充意见并重修」。
- `合并冲突 (conflict)`：cherry-pick 发生冲突，可在右侧栏预览冲突块或点击「AI 解决冲突」。
- `已合并到基线 (merged)`：已通过 `git merge --no-ff` 合并回基线分支。
- `已标记修复 (resolved)` / `修复失败 (failed)` / `已停止 (stopped)` / `已放弃 (discarded)`：手动标记已修复、执行异常或手动停止/放弃。

---

## 目录结构与开发测试

```text
dsh-git-bugfix/
├── src/index.ts          # DSH 后端插件入口、HTTP API 路由注册与子代理调用适配
├── src/client/           # DSH 前端工作台 UI、截图粘贴与右侧栏 Diff/冲突预览
├── cordis.patch.yml      # Cordis 插件挂载声明
├── src/lib/              # Git、状态、表格解析、修复调度与安全边界模块
├── dist/                 # npm pack 或 npm run build 生成的运行时代码
├── locale/               # 中英文 UI 文案
└── test/                 # Node 原生单元与流程测试
```

运行语法检查与完整测试套件：

```bash
npm run build
npm run check
npm test
npm run verify:package
```

---

## 开源协议

[MIT](https://github.com/drypeek/dsh-git-bugfix/blob/main/package.json)
