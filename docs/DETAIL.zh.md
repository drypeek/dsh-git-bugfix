![导入缺陷列表，每个缺陷在独立的本地 worktree 中修复，审查差异后合并](preview.svg)

# Bug 自动修复（dsh-git-bugfix）

一个基于本地 Git worktree 的缺陷修复工作台，既能装进 **DeepSeek Harness（DSH）** 当插件用，也能脱离 DSH 直接启动独立本地 Web 页面（`npx dsh-git-bugfix` / `git-bugfix`），调用本机已安装的 **OpenCode / Codex / Antigravity / Claude** CLI。

## 主要功能

- **多种导入与截图粘贴**：支持 `.xlsx`（自动提取同行图片与 `附件目录`）、`.csv`（UTF-8 / GB18030）和文字导入，支持覆盖 / 追加；编辑、导入和「待补充」回复框均可 `Ctrl+V` 贴图，合并或清理后自动回收。
- **worktree 隔离，纯本地操作**：每条缺陷在 `.dsh-git-bugfix/worktrees/` 独立修改，不影响当前工作区；Git 封装禁止 `push` / `fetch` / `pull`，运行目录只写进 `.git/info/exclude`。
- **先诊断后改 + 分层步数**：默认「及时追问」首轮 ≤ 15 步，缺信息就先停在「待补充」列出问题和已定位线索；补充后按 22 / 30 步逐步放宽，并缓存同轮项目简报和已修摘要。
- **汇总分支与冲突处理**：按模板 commit 后 `cherry-pick` 到 `bugfix/<timestamp>`，冲突可在右侧栏预览或点击「AI 解决冲突」，支持撤回重修、丢弃和清理失败重试。
- **全局并发与内嵌进度**：批量与手动操作共享 `并行数（1–8）` 上限；展开运行中的卡片直接看实时进度和改动文件。
- **多 AI CLI 与独立窗口**：独立 Web 模式支持左侧多仓库切换、自动探测 `OpenCode / Codex / Antigravity / Claude` CLI，启动后可关闭终端，关掉全部页面 15 秒自动退出（也可点「退出服务」）；DSH 设置面板内提供「创建独立工作台桌面快捷方式」按钮。

## 快速上手

1. **DSH 插件**：打开任意 Git 仓库会话，点顶部页签栏右侧 **「Bug 自动修复」**，确认基线分支后导入表格或文字即可开始。
2. **独立 Web 工作台**：运行 `npx dsh-git-bugfix`（或全局安装后运行 `git-bugfix --app`），在左侧添加 Git 仓库并选择本机已安装的 CLI 引擎。

> 在目标仓库根目录放置 `AGENTS.md` 和模块文档，能明显提升定位速度和修改准确率。
