/**
 * dsh-git-bugfix — browser half.
 *
 * Registers the 「Bug 自动修复」 Conversation view beside 对话/轨迹 and one
 * right-sidebar tab type that renders a fixed defect's file comparison. All
 * data comes from the authenticated `/api/dsh-git-bugfix/*` routes the Host half
 * registers; this module keeps no application state of its own.
 *
 * While this view is selected the resident chat composer is hidden (the view
 * is a management page, not a chat surface) and switching back to any other
 * View restores it.
 */
window.__ModuleLoader__.load({
  id: 'dsh-git-bugfix',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    /** Locale namespace for this plugin's browser copy. */
    const NS = 'bugfix'
    /** Conversation View id (the tab key). */
    const VIEW_ID = 'bugfix'
    /** Right-sidebar tab type implementation id. */
    const DIFF_ID = 'dsh-git-bugfix/diff'
    /** Right-sidebar tab kind `ctx.sidebarRight.openTab()` opens. */
    const DIFF_KIND = 'bugfix-diff'
    /** Local keys where remembered tab parameters survive a page reload. */
    const TAB_PARAMS_KEY = 'dsh-git-bugfix:tab-params:v1'
    const TAB_PARAMS_LIMIT = 40
    /** How many changed files one defect block lists before truncating. */
    const FILE_DISPLAY_LIMIT = 60

    /** Authenticated Host routes. */
    const API = {
      state: '/api/dsh-git-bugfix/state',
      import: '/api/dsh-git-bugfix/import',
      importText: '/api/dsh-git-bugfix/import-text',
      edit: '/api/dsh-git-bugfix/edit',
      attachment: '/api/dsh-git-bugfix/attachment',
      appendDescription: '/api/dsh-git-bugfix/append-description',
      fix: '/api/dsh-git-bugfix/fix',
      continue: '/api/dsh-git-bugfix/continue',
      retry: '/api/dsh-git-bugfix/retry',
      batch: '/api/dsh-git-bugfix/batch',
      stop: '/api/dsh-git-bugfix/stop',
      merge: '/api/dsh-git-bugfix/merge',
      applyAll: '/api/dsh-git-bugfix/apply-all',
      mergeContinue: '/api/dsh-git-bugfix/merge/continue',
      mergeAbort: '/api/dsh-git-bugfix/merge/abort',
      mergeAiCancel: '/api/dsh-git-bugfix/merge/ai-cancel',
      mergeAiResolve: '/api/dsh-git-bugfix/merge/ai-resolve',
      integrate: '/api/dsh-git-bugfix/integrate',
      integrationReset: '/api/dsh-git-bugfix/integration/reset',
      discard: '/api/dsh-git-bugfix/discard',
      markFixed: '/api/dsh-git-bugfix/mark-fixed',
      delete: '/api/dsh-git-bugfix/delete',
      withdraw: '/api/dsh-git-bugfix/withdraw',
      cleanupRetry: '/api/dsh-git-bugfix/cleanup/retry',
      cleanupOpen: '/api/dsh-git-bugfix/cleanup/open',
      cleanupDismiss: '/api/dsh-git-bugfix/cleanup/dismiss',
      settings: '/api/dsh-git-bugfix/settings',
      rescan: '/api/dsh-git-bugfix/rescan',
      briefRefresh: '/api/dsh-git-bugfix/brief/refresh',
      clear: '/api/dsh-git-bugfix/clear',
      diff: '/api/dsh-git-bugfix/diff',
      conflictFile: '/api/dsh-git-bugfix/conflict-file',
      activity: '/api/dsh-git-bugfix/activity',
    }

    /** Simplified Chinese dictionary (key-set source of truth). */
    const zh = {
      'view.label': 'Bug 自动修复',
      'page.title': 'AI 缺陷自动修复台',
      'repo.label': '仓库',
      'repo.branch': '分支',
      'repo.detached': '游离 HEAD',
      'model.label': '模型',
      'toolbar.settings': '设置',
      'toolbar.hideSettings': '收起设置',
      'toolbar.import': '导入表格 (Excel/CSV)',
      'toolbar.importText': '文字导入',
      'toolbar.importTextHint': '直接输入或粘贴问题描述，追加到待修复列表（不影响已有缺陷）',
      'toolbar.rescan': '重新扫描仓库',
      'toolbar.refresh': '刷新',
      'toolbar.importHint': '选择 .xlsx 或 .csv 缺陷列表文件（只需包含描述/标题列即可）',
      'settings.title': '修复设置',
      'settings.required': '选择基线分支后即可开始修复。',
      'settings.save': '保存设置',
      'settings.saved': '设置已保存',
      'settings.dirty': '有未保存的修改',
      'settings.baseBranch': '基线分支 *',
      'settings.baseBranchHint': '修复从这个本地分支的最新提交开始；不涉及远端。选中的分支不必是当前检出的分支。',
      'settings.baseBranchPlaceholder': '请选择本地分支',
      'settings.branchCurrent': '（当前检出）',
      'settings.branchElsewhere': '（其它工作区检出）',
      'settings.noBranches': '没有读取到本地分支。请确认目录是 Git 仓库，或点「重新扫描仓库」后重试。',
      'settings.briefTitle': 'AI 项目上下文记忆（本轮缓存）',
      'settings.briefCached': '已缓存（{time}，供同轮 AI 修复复用，合并或放弃 bug-fix 分支后自动失效）',
      'settings.briefEmpty': '尚未生成（本轮首次修复时自动提取并注入给 AI，避免重复排查目录）',
      'settings.briefRefresh': '重新提取上下文',
      'settings.commitTemplate': '提交注释模板',
      'settings.commitTemplateHint': '修复提交按此模板生成；留空使用默认：{template}。占位符：{id} {title} {summary} {severity} {state} {link} {date}',
      'settings.commitPreview': '预览：',
      'settings.autoApply': '修复完成后自动合入本地 bug-fix 分支',
      'settings.autoApplyHint': '开启后，每个修复完成会提交并 cherry-pick 到本次修复的 bug-fix 分支（一个可整体审查/合并的本地分支）；基线分支保持干净。关闭时需手动点「合入 bug-fix 分支」。',
      'settings.verify': '修复后编译验证',
      'settings.verifyHint': '开启后每个缺陷修完会按仓库 skill 流程编译验证，速度明显变慢；默认关闭。遇到权限/沙箱拒绝会暂停为「待补充」。',
      'settings.diagnoseMode': '排查策略',
      'settings.diagnoseAskFirst': '及时追问（省 Token，推荐）',
      'settings.diagnoseThorough': '深度排查（尽量独立修完）',
      'settings.diagnoseModeHint': '「及时追问」会在 ≤15 步发现缺信息/有歧义时立刻暂停提问，大幅降低 Token 消耗；「深度排查」允许充分交叉验证后再决定是否提问。',
      'settings.subagentProvider': '执行引擎',
      'settings.subagentProviderSpawn': 'DSH 内置子智能体（默认）',
      'settings.subagentProviderCodex': 'Codex CLI 子智能体（codex）',
      'settings.subagentProviderHint': '选择 Codex 时将调用已安装的 @deepseek-ai/dsh-subagent-codex，权限由该插件自身的 permissionMode 控制（不继承当前对话自动审查）',
      'settings.parallel': '并行数',
      'settings.parallelHint': '同时修复的缺陷数量，1 表示逐一修复（最多 8）',
      'settings.skill': '缺陷修复 skill',
      'settings.skillHint': '自动从当前仓库的 .agents/skills、.dsh/skills 中读取',
      'settings.skillNone': '不使用 skill',
      'settings.invalidBranch': '请选择一个基线分支',
      'settings.invalidParallel': '并行数需为 1–8 的整数',
      'setup.title': '开始前先完成设置',
      'setup.detail': '选择修改缺陷所基于的本地分支。保存后开始修复时会自动从该分支创建本地 bug-fix 分支。',
      'integration.title': '本地 bug-fix 分支',
      'integration.branchMissing': '分支不存在',
      'integration.baseLabel': '基于',
      'integration.applied': '已合入 {count} 个修复',
      'integration.merge': '合并 bug-fix 分支到基线分支',
      'integration.merging': '正在合并…',
      'integration.mergeHint': '把整个 bug-fix 分支用 git merge --no-ff 合并到基线分支（仅本地，不推送）；冲突可继续/中止。',
      'integration.mergedAt': '已合并到 {branch}',
      'integration.mergeDone': '已把 bug-fix 分支合并到基线分支（本地提交，未推送）',
      'integration.reset': '放弃 bug-fix 分支',
      'integration.resetConfirm': '确认放弃',
      'integration.resetCancel': '取消',
      'integration.resetHint': '会删除本地 bug-fix 分支及其工作区，已合入的修复提交将丢失（缺陷回到「修复完成」，可重新合入）。',
      'integration.resetDone': '已放弃 bug-fix 分支',
      'integration.none': '开始修复时会自动从基线分支创建本地 bug-fix 分支；所有修复提交都进入这个分支，最后一次性合并。',
      'integration.mergeConflictTitle': 'bug-fix 分支合并冲突：需要人工解决',
      'integration.mergeConflictDetail': '把 bug-fix 分支合并到基线分支 {branch} 时产生冲突。请在下方目录解决冲突文件，然后点击「继续合并」；或中止本次合并。',
      'action.applyToBranch': '合入 bug-fix 分支',
      'action.applyToBranchHint': '把该缺陷的修复提交 cherry-pick 到当前 bug-fix 分支（仅本地）',
      'action.applyAll': '全部合入 bug-fix 分支 ({count})',
      'notice.applied': '已合入缺陷 {id} 到 bug-fix 分支',
      'notice.appliedAll': '已批量合入待应用修复',
      'action.startAll': '自动修复',
      'action.stop': '停止修复',
      'action.fix': '修复',
      'action.retry': '重新修复',
      'action.retryConfirm': '确认重新修复',
      'action.retryCancel': '取消',
      'action.retryHintChanges': '重新修复会删除当前修复工作区、分支和未合并的改动。',
      'action.merge': '应用到基线分支',
      'action.mergeHint': '把该缺陷的修复提交 cherry-pick 到基线分支（仅本地，不推送）',
      'action.discard': '丢弃修复',
      'action.markFixed': '标记已修复',
      'action.delete': '删除',
      'action.confirmDelete': '确认删除',
      'action.cancelDelete': '取消',
      'action.confirmDiscard': '确认丢弃',
      'action.cancelDiscard': '取消',
      'action.withdraw': '撤回重修',
      'action.withdrawConfirm': '确认撤回',
      'action.withdrawCancel': '取消',
      'action.withdrawHint': '从本地 bug-fix 分支撤回这条修复，退回「待修复」以便补充描述后重新修复',
      'action.clear': '清空列表',
      'action.clearConfirm': '确认清空',
      'action.clearCancel': '取消',
      'action.detail': '展开详情',
      'action.hideDetail': '收起详情',
      'action.appendDesc': '补充描述',
      'action.appendDescSave': '追加到描述',
      'action.editDesc': '编辑描述',
      'action.editDescSave': '保存修改',
      'action.expand': '展开',
      'action.collapse': '折叠',
      'action.liveView': '实时进度',
      'action.hideLiveView': '收起进度',
      'action.continue': '继续修复',
      'action.continueHint': '支持直接在输入框内 Ctrl+V 粘贴截图补充说明',
      'action.feedback': '补充意见并重修',
      'action.feedbackHint': '输入你的修改意见或问题，在当前进度基础上继续修复（支持 Ctrl+V 粘贴截图）',
      'action.feedbackAppliedHint': '撤回当前已合入的修复，并按你的新意见重新修复',
      'action.feedbackSubmit': '提交意见并继续修复',
      'action.feedbackAppliedSubmit': '撤回并按意见重修',
      'action.feedbackCancel': '取消',
      'bug.feedbackTitle': '你的意见 / 问题',
      'bug.feedbackPlaceholder': '写下哪里还有问题或需要调整的地方，支持 Ctrl+V 粘贴截图…',
      'status.idle': '待修复',
      'status.preparing': '准备中',
      'status.running': '修复中',
      'status.question': '待补充',
      'status.done': '修复完成',
      'status.applied': '已合入 bug-fix 分支',
      'status.merged': '已合并到基线',
      'status.resolved': '已修复(人工)',
      'status.conflict': '合并冲突',
      'status.pending': '待应用',
      'status.failed': '修复失败',
      'status.stopped': '已停止',
      'status.discarded': '已丢弃',
      'counts.done': '完成 {count}',
      'counts.applied': '已合入分支 {count}',
      'counts.question': '待补充 {count}',
      'counts.failed': '失败 {count}',
      'counts.idle': '待修复 {count}',
      'counts.merged': '已合并 {count}',
      'counts.resolved': '已标记修复 {count}',
      'counts.pending': '待应用 {count}',
      'counts.conflict': '冲突 {count}',
      'counts.running': '进行中 {count}',
      'counts.stopped': '已停止 {count}',
      'batch.running': '正在自动修复：{done}/{total} 个缺陷已处理（并行 {parallel}）',
      'batch.hint': '每个缺陷在独立的本地 Git worktree 中修复；失败或等待补充不会中断其它缺陷。',
      'batch.finished': '批量修复结束：完成 {done}、已合入分支 {applied}、已合并 {merged}、待补充 {question}、失败 {failed}、待合入 {pending}、已停止 {stopped}',
      'batch.none': '没有可自动修复的缺陷；自动修复只处理「待修复」状态的缺陷',
      'batch.scopeAll': '自动修复（全部待修复 {count}）',
      'batch.scopeFiltered': '自动修复（筛选后 {count}）',
      'batch.startHint': '按当前设置启动待修复缺陷；每个缺陷在独立 Git worktree 中修复，互不阻塞',
      'search.placeholder': '搜索缺陷编号 / 概述',
      'filter.status': '状态',
      'filter.all': '全部',
      'filter.pending': '待修复',
      'filter.running': '进行中',
      'filter.question': '待补充',
      'filter.done': '完成',
      'filter.applied': '已合入分支',
      'filter.failed': '失败',
      'filter.merged': '已合并',
      'filter.resolved': '已修复(人工)',
      'filter.pendingApply': '待应用',
      'filter.conflict': '合并冲突',
      'filter.stopped': '已停止',
      'empty.loading': '正在读取仓库…',
      'empty.notGitTitle': '当前目录不是 Git 仓库',
      'empty.notGitDetail': '缺陷自动修复要求当前会话的工作目录位于一个 Git 仓库中。请切换到目标仓库的会话后再打开这个页签。',
      'empty.noBugs': '还没有缺陷',
      'empty.noBugsDetail': '点击右上角「导入表格 (Excel/CSV)」或「文字导入」添加待修复缺陷（表格只需包含描述/标题列即可）。',
      'empty.noMatch': '没有匹配当前筛选条件的缺陷。',
      'empty.errorTitle': '读取失败',
      'empty.cwd': '当前目录',
      'empty.cwdUnknown': '无法读取当前会话的工作目录；请确认会话已经打开，然后刷新页面。',
      'bug.noId': '无编号',
      'bug.severity': '严重程度',
      'bug.state': '缺陷状态',
      'bug.creator': '创建人',
      'bug.registeredAt': '登记时间',
      'bug.requirement': '关联需求',
      'bug.note': '注释信息',
      'bug.link': '缺陷链接',
      'bug.attachmentDir': '附件目录',
      'bug.plan': '测试计划',
      'bug.files': '修改文件',
      'bug.cause': '原因',
      'bug.change': '修改',
      'bug.filesTruncated': '仅显示前 {shown} 个，共 {count} 个',
      'bug.verification': '验证结果',
      'bug.verificationPass': '编译通过',
      'bug.verificationFail': '编译失败',
      'bug.verificationNone': '未验证',
      'bug.summary': '修复摘要',
      'bug.detailTitle': '说明',
      'bug.errorTitle': '失败原因',
      'bug.branch': '修复分支',
      'bug.baseBranch': '基线分支',
      'bug.worktree': '隔离工作区',
      'bug.child': '修复子代理',
      'bug.base': '基于提交',
      'bug.commit': '修复提交',
      'bug.appliedBy': '应用方式',
      'bug.appliedAuto': '自动应用',
      'bug.appliedManual': '手动应用',
      'bug.attempt': '第 {count} 次尝试',
      'bug.elapsed': '已用时 {time}',
      'bug.filesCount': '{count} 个文件',
      'bug.diffHint': '点击文件在右侧栏查看差异',
      'bug.worktreeCleaned': '工作区已清理',
      'bug.analysis': '缺陷分析',
      'bug.guidanceTitle': '你的补充要求',
      'bug.questionTitle': 'AI 需要你确认',
      'bug.guidancePlaceholder': '写下你的想法或要求，AI 会在同一工作区继续修复…',
      'bug.guidanceEmpty': '请先填写你的想法或要求',
      'bug.appendDescPlaceholder': '补充复现步骤、报错日志或修改要求，会直接追加到该缺陷的描述中…',
      'bug.appendDescEmpty': '请先填写要补充的描述内容',
      'notice.descAppended': '已补充缺陷 {id} 的描述',
      'notice.edited': '已更新缺陷 {id} 的描述',
      'bug.editTitleLabel': '问题概述 *',
      'bug.editAnalysisLabel': '详细描述（支持 Ctrl+V 粘贴截图）',
      'bug.editTitleEmpty': '问题概述不能为空',
      'bug.imagesLabel': '附带截图（{count}/4，合并或丢弃后自动清理）',
      'bug.pasteImageHint': '支持在输入框内 Ctrl+V 粘贴截图（最多 4 张，单张 ≤4MB）',
      'bug.autoApplyOff': '自动合入已关闭，确认修改后点击「合入 bug-fix 分支」。',
      'bug.liveTitle': '只读进度（工作区实时改动）',
      'bug.liveNoChanges': 'AI 正在分析或读取代码，暂未产生文件改动…',
      'bug.livePhasePreparing': '正在准备隔离工作区与提示词…',
      'bug.livePhaseRunning': 'AI 正在排查与修改中…',
      'bug.liveSteerPlaceholder': '需要中途补充细节或纠正方向？写在这里并点击「补充并继续」，会保留已有改动在同一工作区继续…',
      'action.steer': '补充并继续',
      'merge.title': '合入 bug-fix 分支冲突：需要人工解决',
      'merge.detail': '缺陷 {id} 的修复合入本地 bug-fix 分支 {branch} 时产生冲突。请在下方目录解决冲突文件，然后点击「继续合并」；或中止本次合入。',
      'merge.dir': '处理目录',
      'merge.files': '冲突文件',
      'merge.filesCount': '冲突文件（{count} 个，点击右侧栏查看）',
      'merge.showAllFiles': '展开全部 {count} 个',
      'merge.hideExtraFiles': '收起文件列表',
      'merge.showMessage': '查看 Git 报错详情',
      'merge.hideMessage': '收起详情',
      'merge.aiResolve': 'AI 解决冲突',
      'merge.aiResolving': 'AI 正在解决…',
      'merge.aiCancel': '停止 AI 解决',
      'merge.aiCancelling': '正在停止…',
      'merge.aiGuidancePlaceholder': '可选：输入对 AI 解决冲突的指导意见（如保留双方逻辑 / 以某方为准）',
      'merge.continue': '继续合并',
      'merge.abort': '中止合并',
      'notice.imported': '导入完成：{name}',
      'notice.importedCounts': '新增 {added}、更新 {updated}、移除 {removed}（已存在的缺陷保留原修复状态）',
      'notice.textImported': '已追加待修复项 {id}',
      'import.mode': '导入方式',
      'import.replace': '覆盖导入',
      'import.append': '追加导入',
      'textImport.title': '文字导入',
      'textImport.summaryLabel': '问题概述（可选）',
      'textImport.summaryPlaceholder': '留空则自动截取正文第一行',
      'textImport.contentLabel': '问题描述 / 排查内容 *',
      'textImport.contentPlaceholder': '粘贴报错日志、问题现象、排查或修改要求…',
      'textImport.empty': '请先输入问题描述或概述',
      'textImport.submit': '添加到列表',
      'textImport.cancel': '取消',
      'notice.batchStarted': '已开始自动修复',
      'notice.stopped': '已请求停止所有修复',
      'notice.merged': '已把缺陷 {id} 的修复合入 bug-fix 分支（本地提交，未推送）',
      'notice.integrated': '已把 bug-fix 分支合并到基线分支（本地提交，未推送）',
      'notice.continued': '已继续合并',
      'notice.aborted': '已中止合并，可重试应用',
      'notice.aiCancelled': '已停止 AI 冲突处理，请检查并继续或中止合并',
      'notice.discarded': '已丢弃缺陷 {id} 的修复并重置为待修复',
      'notice.markedFixed': '已将 {id} 标记为已修复',
      'notice.deleted': '已删除 {id}',
      'notice.stoppedOne': '已请求停止 {id}',
      'notice.withdrawn': '已从 bug-fix 分支撤回缺陷 {id}，可补充描述后重新修复',
      'notice.cleared': '已清空缺陷列表',
      'cleanup.title': '部分临时目录或分支清理失败',
      'cleanup.hint': '以下 worktree 目录或分支可能被其他程序占用，可打开目录检查后点击「重试清理」：',
      'cleanup.open': '打开目录',
      'cleanup.retry': '重试清理',
      'cleanup.dismiss': '忽略提示',
      'notice.cleanupRetried': '已重新尝试清理',
      'notice.cleanupDismissed': '已忽略清理提示',
      'notice.started': '已开始修复',
      'notice.retried': '已重新开始修复',
      'notice.continuedFix': '已继续修复，AI 正在处理你的补充要求',
      'notice.settingsSaved': '设置已保存',
      'notice.rescanned': '已重新扫描仓库',
      'notice.briefRefreshed': '已重新提取本轮 AI 项目上下文',
      'error.title': '操作失败',
      'error.dismiss': '知道了',
      'error.staleTitle': '状态可能已过期',
      'error.staleAction': '重新读取',
      'hint.dirtyMerge': '合并前要求主工作区干净；请先提交或暂存自己的改动。',
      'diff.title': '缺陷改动',
      'diff.loading': '正在加载改动…',
      'diff.error': '加载改动失败：{message}',
      'diff.missing': '该文件没有可显示的差异。',
      'diff.binary': '二进制文件，无法显示文本对比。',
      'diff.noParams': '缺少页签参数，请从缺陷列表重新打开文件。',
      'diff.context': '缺陷 {id}',
      'diff.conflictContext': '合并冲突预览',
      'diff.truncated': '文件较大，仅预览前 256KB',
      'diff.added': '+{count}',
      'diff.deleted': '−{count}',
    }

    /** English dictionary, checked complete against the Chinese key set. */
    const en = {
      'view.label': 'Auto Bug Fix',
      'page.title': 'Automated Bug-Fix Workbench',
      'repo.label': 'Repository',
      'repo.branch': 'Branch',
      'repo.detached': 'detached HEAD',
      'model.label': 'Model',
      'toolbar.settings': 'Settings',
      'toolbar.hideSettings': 'Hide settings',
      'toolbar.import': 'Import Excel / CSV',
      'toolbar.importText': 'Add text issue',
      'toolbar.importTextHint': 'Type or paste an issue to append to the fix list without replacing existing defects',
      'toolbar.rescan': 'Rescan repository',
      'toolbar.refresh': 'Refresh',
      'toolbar.importHint': 'Pick a .xlsx or .csv defect list (only a title/description column is required)',
      'settings.title': 'Fix settings',
      'settings.required': 'Choose the base branch to start fixing.',
      'settings.save': 'Save settings',
      'settings.saved': 'Settings saved',
      'settings.dirty': 'Unsaved changes',
      'settings.baseBranch': 'Base branch *',
      'settings.baseBranchHint': 'Fixes start from this local branch’s latest commit. No remote is involved, and it does not need to be the checked-out branch.',
      'settings.baseBranchPlaceholder': 'Choose a local branch',
      'settings.branchCurrent': ' (checked out here)',
      'settings.branchElsewhere': ' (checked out elsewhere)',
      'settings.noBranches': 'No local branches were read. Make sure this directory is a Git repository, then click "Rescan repository" and try again.',
      'settings.briefTitle': 'AI project context cache (this round)',
      'settings.briefCached': 'Cached ({time}, reused by AI across this round; clears on merge or abandon)',
      'settings.briefEmpty': 'Not generated yet (auto-extracted for AI on first fix of this round)',
      'settings.briefRefresh': 'Regenerate context',
      'settings.commitTemplate': 'Commit message template',
      'settings.commitTemplateHint': 'Each fix commit is rendered from this template; leave it empty for the default: {template}. Placeholders: {id} {title} {summary} {severity} {state} {link} {date}',
      'settings.commitPreview': 'Preview: ',
      'settings.autoApply': 'Apply each fix to the local bug-fix branch automatically',
      'settings.autoApplyHint': 'When on, each finished fix is committed and cherry-picked onto the bug-fix branch created for this round (one local branch for review/merge); the base branch stays clean. When off, apply manually with "Apply to bug-fix branch".',
      'settings.verify': 'Build verification after each fix',
      'settings.verifyHint': 'When on, each fix follows the repository skill to build and verify. Slower; off by default. Permission/sandbox denials pause the defect as Needs input.',
      'settings.diagnoseMode': 'Investigation mode',
      'settings.diagnoseAskFirst': 'Ask early (save tokens, recommended)',
      'settings.diagnoseThorough': 'Thorough (try to finish autonomously)',
      'settings.diagnoseModeHint': '"Ask early" stops within ~15 steps as soon as info is missing or ambiguous; "Thorough" allows deeper cross-file checks before asking.',
      'settings.subagentProvider': 'Execution engine',
      'settings.subagentProviderSpawn': 'DSH built-in subagent (default)',
      'settings.subagentProviderCodex': 'Codex CLI subagent (codex)',
      'settings.subagentProviderHint': 'Uses installed @deepseek-ai/dsh-subagent-codex; permissions follow its own permissionMode instead of this chat auto-review',
      'settings.parallel': 'Parallel fixes',
      'settings.parallelHint': 'How many defects fix at once; 1 fixes them one by one (max 8)',
      'settings.skill': 'Bug-fix skill',
      'settings.skillHint': 'Discovered from .agents/skills and .dsh/skills in this repository',
      'settings.skillNone': 'No skill',
      'settings.invalidBranch': 'Choose a base branch',
      'settings.invalidParallel': 'Parallel fixes must be an integer between 1 and 8',
      'setup.title': 'Complete the settings first',
      'setup.detail': 'Choose the local branch fixes are based on. On the first fix a local bug-fix branch is created from it automatically.',
      'integration.title': 'Local bug-fix branch',
      'integration.branchMissing': 'Branch missing',
      'integration.baseLabel': 'Based on',
      'integration.applied': '{count} fixes applied',
      'integration.merge': 'Merge bug-fix branch into base branch',
      'integration.merging': 'Merging…',
      'integration.mergeHint': 'Merges the whole bug-fix branch into the base branch with git merge --no-ff (local only, nothing pushed); conflicts can be continued or aborted.',
      'integration.mergedAt': 'Merged into {branch}',
      'integration.mergeDone': 'Merged the bug-fix branch into the base branch (local commit, not pushed)',
      'integration.reset': 'Abandon bug-fix branch',
      'integration.resetConfirm': 'Confirm abandon',
      'integration.resetCancel': 'Cancel',
      'integration.resetHint': 'Deletes the local bug-fix branch and its worktree. Commits already applied to it are lost (defects return to Fixed so they can be applied again).',
      'integration.resetDone': 'Abandoned the bug-fix branch',
      'integration.none': 'On the first fix a local bug-fix branch is created from the base branch; every fix commit goes there and is merged once at the end.',
      'integration.mergeConflictTitle': 'Bug-fix branch merge conflict: manual resolution needed',
      'integration.mergeConflictDetail': 'Merging the bug-fix branch into base branch {branch} produced conflicts. Resolve the files in the directory below, then click "Continue merge"; or abort this merge.',
      'action.applyToBranch': 'Apply to bug-fix branch',
      'action.applyToBranchHint': 'Cherry-picks this fix commit onto the current bug-fix branch (local only)',
      'action.applyAll': 'Apply all ({count})',
      'notice.applied': 'Applied defect {id} to the bug-fix branch',
      'notice.appliedAll': 'Applied pending fixes to the bug-fix branch',
      'action.startAll': 'Fix all',
      'action.stop': 'Stop',
      'action.fix': 'Fix',
      'action.retry': 'Fix again',
      'action.retryConfirm': 'Confirm re-fix',
      'action.retryCancel': 'Cancel',
      'action.retryHintChanges': 'Re-fixing deletes the current worktree, branch, and unmerged changes.',
      'action.merge': 'Apply to base branch',
      'action.mergeHint': 'Cherry-picks the fix commit onto the base branch locally; nothing is pushed',
      'action.discard': 'Discard fix',
      'action.markFixed': 'Mark fixed',
      'action.delete': 'Delete',
      'action.confirmDelete': 'Confirm delete',
      'action.cancelDelete': 'Cancel',
      'action.confirmDiscard': 'Confirm discard',
      'action.cancelDiscard': 'Cancel',
      'action.withdraw': 'Withdraw',
      'action.withdrawConfirm': 'Confirm withdraw',
      'action.withdrawCancel': 'Cancel',
      'action.withdrawHint': 'Revert this fix from the local bug-fix branch and return it to Pending',
      'action.clear': 'Clear list',
      'action.clearConfirm': 'Confirm clear',
      'action.clearCancel': 'Cancel',
      'action.detail': 'Show details',
      'action.hideDetail': 'Hide details',
      'action.appendDesc': 'Add details',
      'action.appendDescSave': 'Append',
      'action.editDesc': 'Edit details',
      'action.editDescSave': 'Save',
      'action.expand': 'Expand',
      'action.collapse': 'Collapse',
      'action.liveView': 'Live progress',
      'action.hideLiveView': 'Hide progress',
      'action.continue': 'Continue fixing',
      'action.continueHint': 'Paste screenshots directly in the box with Ctrl+V',
      'action.feedback': 'Follow up & re-fix',
      'action.feedbackHint': 'Provide feedback or issues to continue fixing (supports Ctrl+V screenshots)',
      'action.feedbackAppliedHint': 'Withdraw the applied fix and re-run with your feedback',
      'action.feedbackSubmit': 'Submit & continue',
      'action.feedbackAppliedSubmit': 'Withdraw & re-fix',
      'action.feedbackCancel': 'Cancel',
      'bug.feedbackTitle': 'Your feedback / issue',
      'bug.feedbackPlaceholder': 'Describe what still looks wrong or needs adjustment (Ctrl+V to paste screenshots)…',
      'status.idle': 'Pending',
      'status.preparing': 'Preparing',
      'status.running': 'Fixing',
      'status.question': 'Needs input',
      'status.done': 'Fixed',
      'status.applied': 'Applied to bug-fix branch',
      'status.merged': 'Merged into base',
      'status.resolved': 'Marked fixed',
      'status.conflict': 'Merge conflict',
      'status.pending': 'To apply',
      'status.failed': 'Failed',
      'status.stopped': 'Stopped',
      'status.discarded': 'Discarded',
      'counts.done': '{count} fixed',
      'counts.applied': '{count} on branch',
      'counts.question': '{count} need input',
      'counts.failed': '{count} failed',
      'counts.idle': '{count} pending',
      'counts.merged': '{count} merged',
      'counts.resolved': '{count} marked fixed',
      'counts.pending': '{count} to apply',
      'counts.conflict': '{count} conflicts',
      'counts.running': '{count} running',
      'counts.stopped': '{count} stopped',
      'batch.running': 'Fixing automatically: {done}/{total} handled (parallel {parallel})',
      'batch.hint': 'Each defect runs in its own local Git worktree, so failures or questions never block the others.',
      'batch.finished': 'Batch finished: fixed {done}, on bug-fix branch {applied}, merged {merged}, needs input {question}, failed {failed}, to apply {pending}, stopped {stopped}',
      'batch.none': 'No defects can be fixed automatically; batch fixing only handles Pending defects',
      'batch.scopeAll': 'Fix all pending ({count})',
      'batch.scopeFiltered': 'Fix filtered pending ({count})',
      'batch.startHint': 'Start fixing pending defects per current settings; each runs in its own Git worktree',
      'search.placeholder': 'Search defect id / title',
      'filter.status': 'Status',
      'filter.all': 'All',
      'filter.pending': 'Pending',
      'filter.running': 'Running',
      'filter.question': 'Needs input',
      'filter.done': 'Fixed',
      'filter.applied': 'On bug-fix branch',
      'filter.failed': 'Failed',
      'filter.merged': 'Merged',
      'filter.resolved': 'Marked fixed',
      'filter.pendingApply': 'To apply',
      'filter.conflict': 'Merge conflict',
      'filter.stopped': 'Stopped',
      'empty.loading': 'Reading repository…',
      'empty.notGitTitle': 'This directory is not a Git repository',
      'empty.notGitDetail': 'Automatic defect fixing needs the Session working directory to be inside a Git repository. Switch to a Session in that repository and open this tab again.',
      'empty.noBugs': 'No defects yet',
      'empty.noBugsDetail': 'Click "Import Excel / CSV" or "Add text issue" at the top right to load defects.',
      'empty.noMatch': 'No defects match the current filters.',
      'empty.errorTitle': 'Read failed',
      'empty.cwd': 'Current directory',
      'empty.cwdUnknown': 'The Session working directory is unavailable. Open the Session and refresh the page.',
      'bug.noId': 'No id',
      'bug.severity': 'Severity',
      'bug.state': 'State',
      'bug.creator': 'Reporter',
      'bug.registeredAt': 'Logged',
      'bug.requirement': 'Requirement',
      'bug.note': 'Notes',
      'bug.link': 'Defect link',
      'bug.attachmentDir': 'Attachment dir',
      'bug.plan': 'Test plan',
      'bug.files': 'Changed files',
      'bug.cause': 'Cause',
      'bug.change': 'Change',
      'bug.filesTruncated': 'Showing the first {shown} of {count}',
      'bug.verification': 'Verification',
      'bug.verificationPass': 'Build passed',
      'bug.verificationFail': 'Build failed',
      'bug.verificationNone': 'Not verified',
      'bug.summary': 'Summary',
      'bug.detailTitle': 'Details',
      'bug.errorTitle': 'Failure reason',
      'bug.branch': 'Fix branch',
      'bug.baseBranch': 'Base branch',
      'bug.worktree': 'Isolated worktree',
      'bug.child': 'Fix subagent',
      'bug.base': 'Based on',
      'bug.commit': 'Fix commit',
      'bug.appliedBy': 'Applied by',
      'bug.appliedAuto': 'Automatic',
      'bug.appliedManual': 'Manual',
      'bug.attempt': 'Attempt {count}',
      'bug.elapsed': 'Elapsed {time}',
      'bug.filesCount': '{count} files',
      'bug.diffHint': 'Click a file to compare it in the right sidebar',
      'bug.worktreeCleaned': 'Worktree cleaned up',
      'bug.analysis': 'Analysis',
      'bug.guidanceTitle': 'Your instructions',
      'bug.questionTitle': 'The AI needs your input',
      'bug.guidancePlaceholder': 'Write your instruction; the AI continues in the same worktree…',
      'bug.guidanceEmpty': 'Write your instruction first',
      'bug.appendDescPlaceholder': 'Add reproduction steps, logs, or extra requirements to append to this defect…',
      'bug.appendDescEmpty': 'Enter details to append first',
      'notice.descAppended': 'Appended details to defect {id}',
      'notice.edited': 'Updated details for defect {id}',
      'bug.editTitleLabel': 'Title *',
      'bug.editAnalysisLabel': 'Details (supports Ctrl+V image paste)',
      'bug.editTitleEmpty': 'Title cannot be empty',
      'bug.imagesLabel': 'Screenshots ({count}/4, auto-cleaned on merge/discard)',
      'bug.pasteImageHint': 'Paste screenshots with Ctrl+V (max 4, ≤4MB each)',
      'bug.autoApplyOff': 'Automatic apply is off. After reviewing, click "Apply to bug-fix branch".',
      'bug.liveTitle': 'Read-only progress (live worktree changes)',
      'bug.liveNoChanges': 'AI is analyzing the codebase; no file changes yet…',
      'bug.livePhasePreparing': 'Preparing isolated worktree and prompt…',
      'bug.livePhaseRunning': 'AI is investigating and editing…',
      'bug.liveSteerPlaceholder': 'Need to add details or steer mid-run? Write here and click "Send & continue" to keep existing changes in the same worktree…',
      'action.steer': 'Send & continue',
      'merge.title': 'Bug-fix branch conflict: manual resolution needed',
      'merge.detail': 'Applying defect {id} onto the local bug-fix branch {branch} produced conflicts. Resolve the files in the directory below, then click "Continue merge"; or abort this apply.',
      'merge.dir': 'Resolve in',
      'merge.files': 'Conflicted files',
      'merge.filesCount': 'Conflicted files ({count}, click to inspect)',
      'merge.showAllFiles': 'Show all {count}',
      'merge.hideExtraFiles': 'Collapse list',
      'merge.showMessage': 'Show Git details',
      'merge.hideMessage': 'Hide details',
      'merge.aiResolve': 'Resolve with AI',
      'merge.aiResolving': 'AI resolving…',
      'merge.aiCancel': 'Stop AI resolution',
      'merge.aiCancelling': 'Stopping…',
      'merge.aiGuidancePlaceholder': 'Optional: guidance for AI conflict resolution (e.g. keep both / prefer X)',
      'merge.continue': 'Continue merge',
      'merge.abort': 'Abort merge',
      'notice.imported': 'Imported {name}',
      'notice.importedCounts': 'added {added}, updated {updated}, removed {removed} (existing fixes keep their state)',
      'notice.textImported': 'Added issue {id}',
      'import.mode': 'Import mode',
      'import.replace': 'Replace list',
      'import.append': 'Append to list',
      'textImport.title': 'Add issue from text',
      'textImport.summaryLabel': 'Summary (optional)',
      'textImport.summaryPlaceholder': 'Leave empty to use the first line of the description',
      'textImport.contentLabel': 'Problem description *',
      'textImport.contentPlaceholder': 'Paste error logs, symptoms, or fix requirements…',
      'textImport.empty': 'Enter a summary or description first',
      'textImport.submit': 'Add to list',
      'textImport.cancel': 'Cancel',
      'notice.batchStarted': 'Started automatic fixing',
      'notice.stopped': 'Requested stop for all fixes',
      'notice.merged': 'Applied defect {id} to the bug-fix branch (local commit, not pushed)',
      'notice.integrated': 'Merged the bug-fix branch into the base branch (local commit, not pushed)',
      'notice.continued': 'Merge continued',
      'notice.aborted': 'Merge aborted; you can apply again',
      'notice.aiCancelled': 'AI conflict resolution stopped; review the files, then continue or abort the merge',
      'notice.started': 'Started fixing',
      'notice.discarded': 'Discarded defect {id} fix and reset to pending',
      'notice.markedFixed': 'Marked {id} as fixed',
      'notice.deleted': 'Deleted {id}',
      'notice.stoppedOne': 'Requested stop for {id}',
      'notice.withdrawn': 'Withdrew defect {id} from the bug-fix branch',
      'notice.cleared': 'Cleared defect list',
      'cleanup.title': 'Some temporary worktrees or branches could not be removed',
      'cleanup.hint': 'These directories or branches may be locked by another process. Open the folder to inspect, then retry cleanup:',
      'cleanup.open': 'Open folder',
      'cleanup.retry': 'Retry cleanup',
      'cleanup.dismiss': 'Dismiss',
      'notice.cleanupRetried': 'Cleanup retried',
      'notice.cleanupDismissed': 'Cleanup warning dismissed',
      'notice.retried': 'Restarted the fix',
      'notice.continuedFix': 'Continued the fix with your instruction',
      'notice.settingsSaved': 'Settings saved',
      'notice.rescanned': 'Repository rescanned',
      'notice.briefRefreshed': 'Regenerated AI project context for this round',
      'error.title': 'Action failed',
      'error.dismiss': 'Dismiss',
      'error.staleTitle': 'The view may be out of date',
      'error.staleAction': 'Reload',
      'hint.dirtyMerge': 'Applying a fix requires a clean worktree for the branch that holds it. Commit or stash your changes first.',
      'diff.title': 'Defect change',
      'diff.loading': 'Loading comparison…',
      'diff.error': 'Failed to load comparison: {message}',
      'diff.missing': 'This file has no displayable diff.',
      'diff.binary': 'Binary file; text comparison is unavailable.',
      'diff.noParams': 'Tab parameters are missing. Reopen the file from the defect list.',
      'diff.context': 'Defect {id}',
      'diff.conflictContext': 'Merge conflict preview',
      'diff.truncated': 'Large file; showing first 256KB',
      'diff.added': '+{count}',
      'diff.deleted': '−{count}',
    }

    /**
     * Render a locale string, substituting `{name}` placeholders when given.
     * @param {(key: string) => string} t - bound translator.
     * @param {string} key - dictionary key.
     * @param {Record<string, unknown>} [values] - placeholder values.
     * @returns {string} rendered text.
     */
    function text(t, key, values) {
      let value = t(key)
      if (values === undefined) return value
      for (const name of Object.keys(values)) value = value.split(`{${name}}`).join(String(values[name]))
      return value
    }

    /**
     * Serialize query parameters.
     * @param {Record<string, string>} values - query values.
     * @returns {string} encoded query without the leading `?`.
     */
    function queryString(values) {
      const params = new URLSearchParams()
      for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== '') params.set(key, value)
      return params.toString()
    }

    /**
     * Format a duration in milliseconds for short status lines.
     * @param {number} ms - elapsed milliseconds.
     * @returns {string} `12s`, `3m 4s`, or `1h 2m`.
     */
    function duration(ms) {
      const seconds = Math.max(0, Math.floor(ms / 1000))
      if (seconds < 60) return `${seconds}s`
      const minutes = Math.floor(seconds / 60)
      if (minutes < 60) return `${minutes}m ${seconds % 60}s`
      return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
    }

    /**
     * Read remembered navigation parameters for one restored tab.
     * @param {string} contentId - persisted tab content id.
     * @returns {Record<string, string> | undefined} remembered parameters.
     */
    function recallTabParams(contentId) {
      if (contentId === '' || typeof localStorage === 'undefined') return undefined
      try {
        const raw = localStorage.getItem(TAB_PARAMS_KEY)
        if (raw === null) return undefined
        const parsed = JSON.parse(raw)
        return typeof parsed === 'object' && parsed !== null ? parsed[contentId] : undefined
      } catch {
        return undefined
      }
    }

    /**
     * Remember navigation parameters for one tab id.
     * @param {string} contentId - persisted tab content id.
     * @param {Record<string, string>} params - navigation parameters.
     */
    function rememberTabParams(contentId, params) {
      if (contentId === '' || typeof localStorage === 'undefined') return
      try {
        const raw = localStorage.getItem(TAB_PARAMS_KEY)
        const parsed = raw === null ? {} : JSON.parse(raw)
        const map = typeof parsed === 'object' && parsed !== null ? parsed : {}
        map[contentId] = params
        const keys = Object.keys(map)
        while (keys.length > TAB_PARAMS_LIMIT) {
          const oldest = keys.shift()
          if (oldest !== undefined) delete map[oldest]
        }
        localStorage.setItem(TAB_PARAMS_KEY, JSON.stringify(map))
      } catch {
        // storage unavailable: the tab still works until the page reloads
      }
    }

    /**
     * Read one right-sidebar tab's parameters, falling back to the remembered copy.
     * @param {object} tab - tab record from `useTabInfo()`.
     * @returns {Record<string, string>} navigation parameters.
     */
    function tabParams(tab) {
      const params = tab?.navigation?.params
      if (params !== null && typeof params === 'object' && Object.keys(params).length > 0) return params
      const contentId = typeof tab?.contentId === 'string' ? tab.contentId : ''
      return recallTabParams(contentId) ?? {}
    }

    /**
     * POST one JSON action and return its payload.
     * @param {string} sessionId - current Session id.
     * @param {string} cwd - Session working directory.
     * @param {string} path - route path.
     * @param {object} payload - extra JSON fields.
     * @returns {Promise<object>} the Host payload.
     */
    async function postJson(sessionId, cwd, path, payload) {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, cwd, ...payload }),
      })
      let data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }
      if (!response.ok || data === null || data.ok !== true) {
        throw new Error((data !== null && typeof data.error === 'string' ? data.error : '') || `请求失败（HTTP ${response.status}）`)
      }
      return data
    }

    /**
     * Build the fetcher/action state shared by the view and its blocks.
     * @param {string | undefined} sessionId - current Session id.
     * @param {string | undefined} cwd - Session working directory.
     * @param {(key: string) => string} t - bound translator.
     * @returns {object} snapshot state and actions.
     */
    function useBugfix(sessionId, cwd, t) {
      const [snap, setSnap] = useState({ status: 'loading', data: null, error: '' })
      const [version, setVersion] = useState(0)
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState('')
      const [actionError, setActionError] = useState('')
      const alive = useRef(true)
      const requestRef = useRef(undefined)

      useEffect(() => {
        alive.current = true
        return () => {
          alive.current = false
          if (requestRef.current !== undefined) requestRef.current.abort()
        }
      }, [])

      const load = useCallback(async () => {
        if (typeof sessionId !== 'string' || sessionId === '' || typeof cwd !== 'string' || cwd === '') return
        if (requestRef.current !== undefined) requestRef.current.abort()
        const controller = new AbortController()
        requestRef.current = controller
        try {
          const response = await fetch(`${API.state}?${queryString({ sessionId, cwd })}`, { signal: controller.signal })
          const data = await response.json()
          if (!response.ok || data.ok !== true) {
            throw new Error(typeof data.error === 'string' && data.error !== '' ? data.error : `HTTP ${response.status}`)
          }
          if (!alive.current || controller.signal.aborted) return
          setSnap({ status: 'ready', data: data.state, error: '' })
          setVersion(value => value + 1)
        } catch (error) {
          if (controller.signal.aborted || !alive.current) return
          const message = error instanceof Error ? error.message : String(error)
          setSnap(previous => previous.data !== null
            ? { ...previous, error: message }
            : { status: 'error', data: null, error: message })
        }
      }, [sessionId, cwd])

      useEffect(() => {
        setSnap({ status: 'loading', data: null, error: '' })
        void load()
      }, [load])

      const data = snap.data
      const active = data !== null && (
        data.batch?.running === true
        || (data.counts?.preparing ?? 0) + (data.counts?.running ?? 0) > 0
        || data.merge?.aiResolving === true
      )
      useEffect(() => {
        if (!active) return undefined
        const timer = setTimeout(() => { void load() }, 1200)
        return () => clearTimeout(timer)
      }, [active, version, load])

      useEffect(() => {
        if (notice === '') return undefined
        const timer = setTimeout(() => setNotice(''), 6000)
        return () => clearTimeout(timer)
      }, [notice, version])

      const applyState = useCallback(payload => {
        if (payload !== null && typeof payload === 'object' && payload.state !== undefined) {
          setSnap({ status: 'ready', data: payload.state, error: '' })
          setVersion(value => value + 1)
        }
        return payload
      }, [])

      const call = useCallback(async (path, payload, successText) => {
        if (typeof sessionId !== 'string' || sessionId === '' || typeof cwd !== 'string' || cwd === '') return undefined
        setBusy(true)
        setActionError('')
        try {
          const response = await postJson(sessionId, cwd, path, payload ?? {})
          applyState(response)
          if (typeof successText === 'string' && successText !== '') setNotice(successText)
          return response
        } catch (error) {
          setActionError(error instanceof Error ? error.message : String(error))
          return undefined
        } finally {
          setBusy(false)
        }
      }, [sessionId, cwd, applyState])

      const importFile = useCallback(async (file, mode = 'replace') => {
        if (typeof sessionId !== 'string' || sessionId === '' || typeof cwd !== 'string' || cwd === '' || file === null || file === undefined) return
        setBusy(true)
        setActionError('')
        try {
          const buffer = await file.arrayBuffer()
          const response = await fetch(`${API.import}?${queryString({ sessionId, cwd, mode, name: file.name })}`, {
            method: 'POST',
            headers: { 'content-type': 'application/octet-stream' },
            body: buffer,
          })
          let data = null
          try {
            data = await response.json()
          } catch {
            data = null
          }
          if (!response.ok || data === null || data.ok !== true) {
            throw new Error((data !== null && typeof data.error === 'string' ? data.error : '') || `导入失败（HTTP ${response.status}）`)
          }
          applyState(data)
          const counts = data.counts ?? { added: 0, updated: 0, removed: 0 }
          setNotice(`${text(t, 'notice.imported', { name: file.name })}：${text(t, 'notice.importedCounts', counts)}`)
        } catch (error) {
          setActionError(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy(false)
        }
      }, [sessionId, cwd, applyState, t])

      return { snap, busy, notice, actionError, call, importFile, load, setActionError, setNotice }
    }

    /**
     * Re-render once per second while a fix is active so elapsed time advances.
     * @param {boolean} active - whether the ticker should run.
     * @returns {number} current epoch time.
     */
    function useTick(active) {
      const [now, setNow] = useState(() => Date.now())
      useEffect(() => {
        if (!active) return undefined
        setNow(Date.now())
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [active])
      return now
    }

    /** Status metadata: dictionary key and CSS tone. */
    const STATUS_META = {
      idle: { key: 'status.idle', tone: 'idle', glyph: '○' },
      preparing: { key: 'status.preparing', tone: 'running', glyph: '◌' },
      running: { key: 'status.running', tone: 'running', glyph: '◌' },
      question: { key: 'status.question', tone: 'question', glyph: '?' },
      done: { key: 'status.done', tone: 'done', glyph: '✓' },
      applied: { key: 'status.applied', tone: 'applied', glyph: '✓' },
      merged: { key: 'status.merged', tone: 'merged', glyph: '✓✓' },
      resolved: { key: 'status.resolved', tone: 'merged', glyph: '✓' },
      conflict: { key: 'status.conflict', tone: 'conflict', glyph: '⚠' },
      pending: { key: 'status.pending', tone: 'pending', glyph: '⏳' },
      failed: { key: 'status.failed', tone: 'failed', glyph: '✕' },
      stopped: { key: 'status.stopped', tone: 'idle', glyph: '■' },
      discarded: { key: 'status.discarded', tone: 'idle', glyph: '—' },
    }

    /** Statuses whose actions need the setup gate. */
    const STARTABLE = new Set(['idle', 'discarded'])

    /**
     * One fix-status badge.
     * @param {{ status: string, t: Function }} props - status and translator.
     * @returns {object} element.
     */
    function StatusBadge({ status, t }) {
      const meta = STATUS_META[status] ?? STATUS_META.idle
      const running = meta.tone === 'running'
      return h('span', { className: `bf-badge bf-badge--${meta.tone}` },
        running
          ? h('span', { className: 'bf-spinner', 'aria-hidden': true })
          : h('span', { className: 'bf-badge-glyph', 'aria-hidden': true }, meta.glyph),
        h('span', null, t(meta.key)),
      )
    }

    /**
     * One small tag.
     * @param {{ children?: any, tone?: string, title?: string }} props - tag content.
     * @returns {object} element.
     */
    function Tag({ children, tone, title }) {
      return h('span', { className: `bf-tag${tone === undefined ? '' : ` bf-tag--${tone}`}`, title }, children)
    }

    /**
     * One toolbar/action button.
     * @param {object} props - button properties.
     * @returns {object} element.
     */
    function Button({ children, onClick, variant, disabled, title, busy, ariaLabel }) {
      const className = `bf-btn${variant === undefined ? '' : ` bf-btn--${variant}`}${disabled ? ' bf-btn--disabled' : ''}`
      return h('button', {
        type: 'button',
        className,
        onClick: disabled ? undefined : onClick,
        disabled: disabled === true,
        title,
        'aria-label': ariaLabel,
        'aria-busy': busy === true ? 'true' : undefined,
      }, children)
    }

    /**
     * The merge-conflict banner with compact file list, AI resolve, and continue/abort controls.
     * @param {{ merge: object, bug: object | undefined, t: Function, busy: boolean, resolvingAi: boolean, cancellingAi: boolean, onOpenConflictFile: Function, onAiResolve: Function, onCancelAi: Function, onContinue: Function, onAbort: Function }} props - banner facts.
     * @returns {object} element.
     */
    function MergeBanner({ merge, bug, t, busy, resolvingAi, cancellingAi, onOpenConflictFile, onAiResolve, onCancelAi, onContinue, onAbort }) {
      const [showAllFiles, setShowAllFiles] = useState(false)
      const [showMessage, setShowMessage] = useState(false)
      const [guidance, setGuidance] = useState('')
      const integrationMerge = merge.kind === 'integration-merge'
      const id = bug !== undefined && bug.id !== '' ? `#${bug.id}` : merge.key
      const files = Array.isArray(merge.files) ? merge.files : []
      const previewLimit = 6
      const visibleFiles = showAllFiles ? files : files.slice(0, previewLimit)
      return h('div', { className: 'bf-banner bf-banner--warn', role: 'alert' },
        h('div', { className: 'bf-row bf-row--between' },
          h('div', { className: 'bf-banner-title' }, t(integrationMerge ? 'integration.mergeConflictTitle' : 'merge.title')),
          merge.message !== '' && h('button', {
            type: 'button',
            className: 'bf-detail-toggle',
            onClick: () => setShowMessage(value => !value),
          }, t(showMessage ? 'merge.hideMessage' : 'merge.showMessage')),
        ),
        h('div', { className: 'bf-banner-text' }, integrationMerge
          ? text(t, 'integration.mergeConflictDetail', { branch: merge.branch })
          : text(t, 'merge.detail', { id, branch: merge.branch })),
        h('div', { className: 'bf-banner-line' },
          h('span', { className: 'bf-muted' }, `${t('merge.dir')}：`),
          h('code', { className: 'bf-code bf-break' }, merge.dir),
        ),
        files.length > 0 && h('div', { className: 'bf-banner-files-wrap' },
          h('div', { className: 'bf-row bf-row--tight' },
            h('span', { className: 'bf-muted' }, text(t, 'merge.filesCount', { count: files.length })),
            files.length > previewLimit && h('button', {
              type: 'button',
              className: 'bf-detail-toggle',
              onClick: () => setShowAllFiles(value => !value),
            }, showAllFiles ? t('merge.hideExtraFiles') : text(t, 'merge.showAllFiles', { count: files.length })),
          ),
          h('div', { className: `bf-banner-files${showAllFiles ? ' bf-banner-files--scroll' : ''}` },
            visibleFiles.map(file => h('button', {
              key: file,
              type: 'button',
              className: 'bf-file-chip',
              title: file,
              onClick: () => onOpenConflictFile(file),
            }, file)),
          ),
        ),
        showMessage && merge.message !== '' && h('pre', { className: 'bf-banner-pre' }, merge.message),
        h('textarea', {
          className: 'bf-textarea',
          rows: 2,
          placeholder: t('merge.aiGuidancePlaceholder'),
          value: guidance,
          disabled: busy || resolvingAi,
          onChange: event => setGuidance(event.target.value),
        }),
        h('div', { className: 'bf-row' },
          resolvingAi
            ? h('button', { type: 'button', className: 'bf-btn bf-btn--danger', disabled: cancellingAi, onClick: onCancelAi },
                cancellingAi ? t('merge.aiCancelling') : t('merge.aiCancel'))
            : h('button', { type: 'button', className: 'bf-btn bf-btn--primary', disabled: busy, onClick: () => onAiResolve(guidance) }, t('merge.aiResolve')),
          h('button', { type: 'button', className: 'bf-btn', disabled: busy || resolvingAi, onClick: onContinue }, t('merge.continue')),
          h('button', { type: 'button', className: 'bf-btn bf-btn--danger', disabled: busy || resolvingAi, onClick: onAbort }, t('merge.abort')),
        ),
      )
    }

    /**
     * Render the settings form from a local draft.
     * @param {object} props - form facts.
     * @returns {object} element.
     */
    function SettingsPanel({ t, state, busy, onSave, onCancel, onRescan, onRefreshBrief, incomplete }) {
      const settings = state.settings ?? {}
      const defaultTemplate = state.defaultCommitTemplate ?? 'fix(bug-{id}): {title}'
      const branches = useMemo(
        () => (state.branches ?? []).slice().sort((left, right) => (right.current === true) - (left.current === true) || left.name.localeCompare(right.name, 'en')),
        [state.branches],
      )
      const currentBranchName = useMemo(
        () => branches.find(branch => branch.current === true)?.name ?? '',
        [branches],
      )
      const resolvedBaseBranch = (settings.baseBranch ?? '') !== '' ? settings.baseBranch : currentBranchName
      const [draft, setDraft] = useState(() => ({
        baseBranch: resolvedBaseBranch,
        commitTemplate: settings.commitTemplate ?? '',
        autoApply: settings.autoApply !== false,
        verify: settings.verify === true,
        diagnoseMode: settings.diagnoseMode === 'thorough' ? 'thorough' : 'ask_first',
        subagentProvider: settings.subagentProvider === 'codex' ? 'codex' : 'spawn',
        parallel: String(settings.parallel ?? 1),
        skillPath: settings.skillPath ?? '',
      }))
      const [localError, setLocalError] = useState('')
      useEffect(() => {
        setDraft({
          baseBranch: resolvedBaseBranch,
          commitTemplate: settings.commitTemplate ?? '',
          autoApply: settings.autoApply !== false,
          verify: settings.verify === true,
          diagnoseMode: settings.diagnoseMode === 'thorough' ? 'thorough' : 'ask_first',
          subagentProvider: settings.subagentProvider === 'codex' ? 'codex' : 'spawn',
          parallel: String(settings.parallel ?? 1),
          skillPath: settings.skillPath ?? '',
        })
        setLocalError('')
      }, [state.repo?.root, resolvedBaseBranch, settings.commitTemplate, settings.autoApply, settings.verify, settings.diagnoseMode, settings.subagentProvider, settings.parallel, settings.skillPath])
      const sampleBug = (state.bugs ?? [])[0]
      const preview = useMemo(() => {
        const values = {
          id: sampleBug !== undefined && sampleBug.id !== '' ? sampleBug.id : '123',
          title: sampleBug !== undefined && sampleBug.title !== '' ? sampleBug.title : '修改某某问题',
          summary: '修复摘要',
          severity: sampleBug?.severity ?? '',
          state: sampleBug?.state ?? '',
          link: sampleBug?.url ?? '',
          date: new Date().toISOString().slice(0, 10),
        }
        const template = draft.commitTemplate.trim() === '' ? defaultTemplate : draft.commitTemplate
        let message = template
        for (const key of Object.keys(values)) message = message.split(`{${key}}`).join(String(values[key]))
        const trimmed = message.trim()
        return trimmed === '' ? '（空）' : trimmed.replace(/\n/g, ' ⏎ ')
      }, [draft.commitTemplate, defaultTemplate, sampleBug])
      const update = (key, value) => setDraft(current => ({ ...current, [key]: value }))
      const save = () => {
        if (draft.baseBranch === '') {
          setLocalError(t('settings.invalidBranch'))
          return
        }
        const parallel = Number(draft.parallel)
        if (!Number.isFinite(parallel) || parallel < 1 || parallel > 8 || Math.floor(parallel) !== parallel) {
          setLocalError(t('settings.invalidParallel'))
          return
        }
        setLocalError('')
        onSave({
          baseBranch: draft.baseBranch,
          commitTemplate: draft.commitTemplate,
          autoApply: draft.autoApply,
          verify: draft.verify,
          diagnoseMode: draft.diagnoseMode,
          subagentProvider: draft.subagentProvider,
          parallel,
          skillPath: draft.skillPath,
        })
      }
      return h('section', { className: `bf-settings-panel${incomplete ? ' bf-settings-panel--required' : ''}`, 'aria-label': t('settings.title') },
        h('div', { className: 'bf-settings-head' },
          h('span', { className: 'bf-settings-title' }, t('settings.title')),
          incomplete && h('span', { className: 'bf-settings-required' }, t('settings.required')),
        ),
        h('div', { className: 'bf-settings-grid' },
          h('label', { className: 'bf-field' },
            h('span', { className: 'bf-field-label' }, t('settings.baseBranch')),
            h('select', {
              className: 'bf-select',
              value: draft.baseBranch,
              disabled: busy,
              onChange: event => update('baseBranch', event.target.value),
            },
            h('option', { value: '' }, t('settings.baseBranchPlaceholder')),
            branches.map(branch => h('option', { key: branch.name, value: branch.name },
              `${branch.name}${branch.current ? t('settings.branchCurrent') : ''}${branch.checkedOut === 'elsewhere' ? t('settings.branchElsewhere') : ''}`,
            )),
            ),
            h('span', { className: 'bf-field-hint' }, t('settings.baseBranchHint')),
            branches.length === 0 && h('div', { className: 'bf-field-error' },
              h('span', null, t('settings.noBranches')),
              onRescan !== undefined && h('button', {
                type: 'button',
                className: 'bf-btn',
                style: { marginTop: '6px' },
                disabled: busy,
                onClick: onRescan,
              }, t('toolbar.rescan')),
            ),
          ),
          h('label', { className: 'bf-field bf-field--wide' },
            h('span', { className: 'bf-field-label' }, t('settings.commitTemplate')),
            h('textarea', {
              className: 'bf-textarea',
              rows: 2,
              value: draft.commitTemplate,
              disabled: busy,
              placeholder: defaultTemplate,
              onChange: event => update('commitTemplate', event.target.value),
            }),
            h('span', { className: 'bf-field-hint' }, text(t, 'settings.commitTemplateHint', { template: defaultTemplate })),
            h('span', { className: 'bf-field-preview' }, `${t('settings.commitPreview')}${preview}`),
          ),
          h('div', { className: 'bf-field' },
            h('label', { className: 'bf-check' },
              h('input', { type: 'checkbox', checked: draft.autoApply, disabled: busy, onChange: event => update('autoApply', event.target.checked) }),
              h('span', null, t('settings.autoApply')),
            ),
            h('span', { className: 'bf-field-hint' }, t('settings.autoApplyHint')),
          ),
          h('div', { className: 'bf-field' },
            h('label', { className: 'bf-check' },
              h('input', { type: 'checkbox', checked: draft.verify, disabled: busy, onChange: event => update('verify', event.target.checked) }),
              h('span', null, t('settings.verify')),
            ),
            h('span', { className: 'bf-field-hint' }, t('settings.verifyHint')),
          ),
          h('label', { className: 'bf-field' },
            h('span', { className: 'bf-field-label' }, t('settings.diagnoseMode')),
            h('select', {
              className: 'bf-select',
              value: draft.diagnoseMode,
              disabled: busy,
              onChange: event => update('diagnoseMode', event.target.value),
            },
            h('option', { value: 'ask_first' }, t('settings.diagnoseAskFirst')),
            h('option', { value: 'thorough' }, t('settings.diagnoseThorough')),
            ),
            h('span', { className: 'bf-field-hint' }, t('settings.diagnoseModeHint')),
          ),
          h('label', { className: 'bf-field' },
            h('span', { className: 'bf-field-label' }, t('settings.subagentProvider')),
            h('select', {
              className: 'bf-select',
              value: draft.subagentProvider,
              disabled: busy,
              onChange: event => update('subagentProvider', event.target.value),
            },
            h('option', { value: 'spawn' }, t('settings.subagentProviderSpawn')),
            h('option', { value: 'codex' }, t('settings.subagentProviderCodex')),
            ),
            h('span', { className: 'bf-field-hint' }, t('settings.subagentProviderHint')),
          ),
          h('div', { className: 'bf-field bf-field--inline' },
            h('span', { className: 'bf-field-label' }, t('settings.parallel')),
            h('input', {
              className: 'bf-number',
              type: 'number',
              min: 1,
              max: 8,
              step: 1,
              value: draft.parallel,
              disabled: busy,
              'aria-label': t('settings.parallel'),
              onChange: event => update('parallel', event.target.value),
            }),
            h('span', { className: 'bf-field-hint' }, t('settings.parallelHint')),
          ),
          h('label', { className: 'bf-field' },
            h('span', { className: 'bf-field-label' }, t('settings.skill')),
            h('select', {
              className: 'bf-select',
              value: draft.skillPath,
              disabled: busy,
              onChange: event => update('skillPath', event.target.value),
            },
            h('option', { value: '' }, t('settings.skillNone')),
            (state.skills ?? []).map(skill => h('option', { key: skill.path, value: skill.path }, skill.name)),
            ),
            h('span', { className: 'bf-field-hint' }, t('settings.skillHint')),
          ),
          h('div', { className: 'bf-field bf-field--wide' },
            h('span', { className: 'bf-field-label' }, t('settings.briefTitle')),
            h('div', { className: 'bf-row bf-row--tight' },
              h('span', { className: 'bf-field-hint' }, state.repoBrief?.text
                ? text(t, 'settings.briefCached', {
                    time: Number.isFinite(state.repoBrief.generatedAt) && state.repoBrief.generatedAt > 0
                      ? new Date(state.repoBrief.generatedAt).toLocaleString()
                      : '刚刚',
                  })
                : t('settings.briefEmpty')),
              onRefreshBrief !== undefined && h('button', {
                type: 'button',
                className: 'bf-btn',
                disabled: busy,
                onClick: onRefreshBrief,
              }, t('settings.briefRefresh')),
            ),
          ),
        ),
        localError !== '' && h('div', { className: 'bf-field-error', role: 'alert' }, localError),
        h('div', { className: 'bf-settings-actions' },
          h('button', { type: 'button', className: 'bf-btn bf-btn--primary', disabled: busy, onClick: save }, t('settings.save')),
          onCancel !== undefined && h('button', { type: 'button', className: 'bf-btn', disabled: busy, onClick: onCancel }, t('action.hideDetail')),
        ),
      )
    }

    /**
     * Read pasted image files from a clipboard event as base64 payloads.
     * @param {ClipboardEvent} event - paste event.
     * @param {number} currentCount - already attached image count.
     * @returns {Promise<Array<{ name: string, mime: string, dataBase64: string, previewUrl: string }>>} parsed images.
     */
    async function readClipboardImages(event, currentCount) {
      const items = event?.clipboardData?.items
      if (!items || currentCount >= 4) return []
      const allowed = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
      const files = []
      for (const item of items) {
        if (item.kind === 'file' && allowed.has(item.type)) {
          const file = item.getAsFile()
          if (file && file.size <= 4 * 1024 * 1024) files.push(file)
        }
      }
      if (files.length === 0) return []
      event.preventDefault()
      const slots = Math.max(0, 4 - currentCount)
      const picked = files.slice(0, slots)
      return Promise.all(picked.map(file => new Promise(resolve => {
        const reader = new FileReader()
        reader.onload = () => {
          const dataUrl = typeof reader.result === 'string' ? reader.result : ''
          resolve({
            name: file.name || `screenshot-${Date.now()}.png`,
            mime: file.type || 'image/png',
            dataBase64: dataUrl,
            previewUrl: dataUrl,
          })
        }
        reader.onerror = () => resolve(null)
        reader.readAsDataURL(file)
      }))).then(list => list.filter(Boolean))
    }

    /**
     * Render the ad-hoc text import form.
     * @param {object} props - form facts.
     * @returns {object} element.
     */
    function TextImportPanel({ t, busy, onSubmit, onCancel }) {
      const [title, setTitle] = useState('')
      const [content, setContent] = useState('')
      const [images, setImages] = useState([])
      const [mode, setMode] = useState('append')
      const [localError, setLocalError] = useState('')
      const onPaste = async event => {
        const added = await readClipboardImages(event, images.length)
        if (added.length > 0) setImages(prev => [...prev, ...added].slice(0, 4))
      }
      const submit = async () => {
        if (title.trim() === '' && content.trim() === '') {
          setLocalError(t('textImport.empty'))
          return
        }
        setLocalError('')
        const ok = await onSubmit({
          title,
          content,
          mode,
          images: images.map(img => ({ name: img.name, mime: img.mime, dataBase64: img.dataBase64 })),
        })
        if (ok) {
          setTitle('')
          setContent('')
          setImages([])
        }
      }
      return h('section', { className: 'bf-settings-panel', 'aria-label': t('textImport.title') },
        h('div', { className: 'bf-settings-head' },
          h('span', { className: 'bf-settings-title' }, t('textImport.title')),
          h('span', { className: 'bf-muted' }, t('toolbar.importTextHint')),
        ),
        h('div', { className: 'bf-settings-grid' },
          h('label', { className: 'bf-field bf-field--wide' },
            h('span', { className: 'bf-field-label' }, t('textImport.summaryLabel')),
            h('input', {
              className: 'bf-search',
              style: { width: '100%', boxSizing: 'border-box' },
              type: 'text',
              value: title,
              disabled: busy,
              placeholder: t('textImport.summaryPlaceholder'),
              onChange: event => {
                setTitle(event.target.value)
                setLocalError('')
              },
            }),
          ),
          h('label', { className: 'bf-field bf-field--wide' },
            h('span', { className: 'bf-field-label' }, t('textImport.contentLabel')),
            h('textarea', {
              className: 'bf-textarea',
              rows: 4,
              value: content,
              disabled: busy,
              placeholder: t('textImport.contentPlaceholder'),
              onPaste,
              onChange: event => {
                setContent(event.target.value)
                setLocalError('')
              },
            }),
            h('span', { className: 'bf-field-hint' }, t('bug.pasteImageHint')),
          ),
          images.length > 0 && h('div', { className: 'bf-field bf-field--wide' },
            h('span', { className: 'bf-muted' }, text(t, 'bug.imagesLabel', { count: images.length })),
            h('div', { className: 'bf-thumbs' }, images.map((img, idx) => h('div', { key: idx, className: 'bf-thumb' },
              h('img', { className: 'bf-thumb-img', src: img.previewUrl, alt: img.name }),
              h('button', {
                type: 'button',
                className: 'bf-thumb-remove',
                onClick: () => setImages(prev => prev.filter((_, i) => i !== idx)),
                'aria-label': 'Remove image',
              }, '×'),
            ))),
          ),
        ),
        localError !== '' && h('div', { className: 'bf-field-error', role: 'alert' }, localError),
        h('div', { className: 'bf-settings-actions bf-row' },
          h('select', {
            className: 'bf-select',
            value: mode,
            disabled: busy,
            'aria-label': t('import.mode'),
            onChange: event => setMode(event.target.value === 'replace' ? 'replace' : 'append'),
          },
          h('option', { value: 'append' }, t('import.append')),
          h('option', { value: 'replace' }, t('import.replace')),
          ),
          h('button', { type: 'button', className: 'bf-btn bf-btn--primary', disabled: busy, onClick: submit }, t('textImport.submit')),
          h('button', { type: 'button', className: 'bf-btn', disabled: busy, onClick: onCancel }, t('textImport.cancel')),
        ),
      )
    }

    /**
     * One defect block: status, actions, summary, changed files, details.
     * @param {object} props - block facts.
     * @returns {object} element.
     */
    function BugBlock({ bug, t, busy, ready, settings, integrationActive, sessionId, cwd, onFix, onStopOne, onRetry, onMerge, onDiscard, onMarkFixed, onDelete, onWithdraw, onOpenDiff, onContinue, onEditDefect }) {
      const fix = bug.fix
      const status = fix.status
      const isHandled = status === 'applied' || status === 'merged' || status === 'discarded' || status === 'resolved'
      const [collapsed, setCollapsed] = useState(() => isHandled)
      const previousStatus = useRef(status)
      useEffect(() => {
        const wasHandled = previousStatus.current === 'applied' || previousStatus.current === 'merged' || previousStatus.current === 'discarded' || previousStatus.current === 'resolved'
        if (!wasHandled && isHandled) setCollapsed(true)
        else if (wasHandled && !isHandled) setCollapsed(false)
        previousStatus.current = status
      }, [status, isHandled])
      const [expanded, setExpanded] = useState(false)
      const [editOpen, setEditOpen] = useState(false)
      const [editTitle, setEditTitle] = useState(bug.title)
      const [editAnalysis, setEditAnalysis] = useState(bug.analysis)
      const [editAddImages, setEditAddImages] = useState([])
      const [editRemoveImages, setEditRemoveImages] = useState([])
      const [editError, setEditError] = useState('')
      const [liveOpen, setLiveOpen] = useState(false)
      const [liveData, setLiveData] = useState(null)
      const [confirmDiscard, setConfirmDiscard] = useState(false)
      const [confirmDelete, setConfirmDelete] = useState(false)
      const [confirmRetry, setConfirmRetry] = useState(false)
      const [confirmWithdraw, setConfirmWithdraw] = useState(false)
      const [guidance, setGuidance] = useState('')
      const [guidanceImages, setGuidanceImages] = useState([])
      const [guidanceError, setGuidanceError] = useState('')
      const [feedbackOpen, setFeedbackOpen] = useState(false)
      const running = status === 'preparing' || status === 'running'
      const now = useTick(running)
      useEffect(() => {
        if (!liveOpen || !running || typeof sessionId !== 'string' || sessionId === '' || typeof cwd !== 'string' || cwd === '') {
          return undefined
        }
        let cancelled = false
        const fetchActivity = async () => {
          try {
            const response = await fetch(`${API.activity}?${queryString({ sessionId, cwd, key: bug.key })}`)
            const payload = await response.json()
            if (!cancelled && response.ok && payload?.ok === true) setLiveData(payload)
          } catch {
            // best-effort live polling
          }
        }
        void fetchActivity()
        const timer = setInterval(() => { void fetchActivity() }, 2000)
        return () => {
          cancelled = true
          clearInterval(timer)
        }
      }, [liveOpen, running, sessionId, cwd, bug.key])
      const meta = STATUS_META[status] ?? STATUS_META.idle
      const id = bug.id !== '' ? `#${bug.id}` : t('bug.noId')
      const hasChanges = (Array.isArray(fix.files) && fix.files.length > 0) || fix.commitSha !== ''
      const canStart = STARTABLE.has(status) && !busy
      const canEditDefect = (status === 'idle' || status === 'stopped' || status === 'failed') && !busy
      const canApply = (status === 'done' || status === 'pending') && fix.commitSha !== '' && !busy
      const canRetry = (status === 'question' || status === 'failed' || status === 'stopped'
        || (status === 'merged' && integrationActive !== true)) && !busy
      const canDiscard = (status === 'done' || status === 'question' || status === 'failed' || status === 'stopped' || status === 'pending') && !busy
      const canMarkFixed = (status === 'idle' || status === 'stopped' || status === 'failed' || status === 'question') && !busy
      const canDelete = !running && status !== 'applied' && status !== 'conflict' && !busy
      const canWithdraw = status === 'applied' && integrationActive === true && !busy
      const canFeedback = (status === 'done' || status === 'pending' || status === 'failed' || status === 'stopped' || (status === 'applied' && integrationActive === true)) && !busy
      const files = Array.isArray(fix.files) ? fix.files : []
      const shownFiles = files.slice(0, FILE_DISPLAY_LIMIT)
      const diffAvailable = fix.baseSha !== '' && (fix.commitSha !== '' || fix.worktree !== '')
      const headingId = `bf-bug-${bug.key}-title`
      const verifyOn = settings.verify === true && (fix.verificationVerdict === 'pass' || fix.verificationVerdict === 'fail' || fix.verification !== '')
      const showApplyHint = status === 'done' && settings.autoApply === false
      const guidanceHistory = Array.isArray(fix.guidance) ? fix.guidance : []
      if (collapsed) {
        return h('article', { className: `bf-bug bf-bug--${meta.tone} bf-bug--compact`, 'data-bug-key': bug.key, 'aria-labelledby': headingId },
          h('div', {
            className: 'bf-row bf-row--between bf-bug-compact-row bf-bug-toggle',
            role: 'button',
            tabIndex: 0,
            'aria-expanded': 'false',
            title: t('action.expand'),
            onClick: () => setCollapsed(false),
            onKeyDown: event => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                setCollapsed(false)
              }
            },
          },
          h('div', { className: 'bf-bug-compact-main' },
            h('span', { className: 'bf-collapse-icon', 'aria-hidden': 'true' }, '▸'),
            h('span', { className: 'bf-bug-id', title: bug.key }, id),
            h(StatusBadge, { status, t }),
            h('span', { id: headingId, className: 'bf-bug-title--compact', title: bug.title }, bug.title),
          ),
          h('div', { className: 'bf-row bf-row--tight bf-bug-actions', onClick: event => event.stopPropagation() },
            files.length > 0 && h('span', { className: 'bf-muted' }, text(t, 'bug.filesCount', { count: files.length })),
            h('span', { className: 'bf-muted bf-collapse-hint' }, t('action.expand')),
          ),
          ),
        )
      }
      return h('article', { className: `bf-bug bf-bug--${meta.tone}`, 'data-bug-key': bug.key, 'aria-labelledby': headingId },
        h('header', {
          className: 'bf-bug-head bf-bug-toggle',
          role: 'button',
          tabIndex: 0,
          'aria-expanded': 'true',
          title: t('action.collapse'),
          onClick: () => setCollapsed(true),
          onKeyDown: event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              setCollapsed(true)
            }
          },
        },
        h('div', { className: 'bf-bug-titleline' },
          h('span', { className: 'bf-collapse-icon', 'aria-hidden': 'true' }, '▾'),
          h('span', { className: 'bf-bug-id', title: bug.key }, id),
          h(StatusBadge, { status, t }),
          verifyOn && h(Tag, {
            tone: fix.verificationVerdict === 'fail' ? 'danger' : (fix.verificationVerdict === 'pass' ? 'success' : 'muted'),
          }, t(fix.verificationVerdict === 'pass' ? 'bug.verificationPass' : (fix.verificationVerdict === 'fail' ? 'bug.verificationFail' : 'bug.verificationNone'))),
          running && h('span', { className: 'bf-muted bf-inline-note' }, text(t, 'bug.elapsed', { time: duration(now - (fix.startedAt || now)) })),
          fix.attempt > 1 && h('span', { className: 'bf-muted bf-inline-note' }, text(t, 'bug.attempt', { count: fix.attempt })),
        ),
        h('div', { className: 'bf-row bf-bug-actions', onClick: event => event.stopPropagation() },
            running && h(Button, {
              variant: liveOpen ? 'primary' : undefined,
              onClick: () => setLiveOpen(value => !value),
              ariaLabel: `${liveOpen ? t('action.hideLiveView') : t('action.liveView')} ${id}`,
            }, liveOpen ? t('action.hideLiveView') : t('action.liveView')),
            running && h(Button, {
              variant: 'danger',
              disabled: busy,
              onClick: () => onStopOne(bug),
              ariaLabel: `${t('action.stop')} ${id}`,
            }, t('action.stop')),
            canStart && h(Button, {
              variant: 'soft',
              disabled: !ready || busy,
              onClick: () => onFix(bug),
              ariaLabel: `${t('action.fix')} ${id}`,
              title: ready ? t('action.fix') : t('setup.title'),
            }, t('action.fix')),
            canEditDefect && h(Button, {
              variant: editOpen ? 'primary' : 'ghost',
              disabled: busy,
              onClick: () => {
                if (!editOpen) {
                  setEditTitle(bug.title)
                  setEditAnalysis(bug.analysis)
                  setEditAddImages([])
                  setEditRemoveImages([])
                }
                setEditOpen(value => !value)
                setEditError('')
              },
              ariaLabel: `${t('action.editDesc')} ${id}`,
            }, t('action.editDesc')),
            canApply && h(Button, {
              onClick: () => onMerge(bug),
              title: t('action.applyToBranchHint'),
              ariaLabel: `${t('action.applyToBranch')} ${id}`,
            }, t('action.applyToBranch')),
            canFeedback && h(Button, {
              variant: feedbackOpen ? 'primary' : 'ghost',
              onClick: () => {
                setFeedbackOpen(value => !value)
                setGuidanceError('')
              },
              title: t(status === 'applied' ? 'action.feedbackAppliedHint' : 'action.feedbackHint'),
              ariaLabel: `${t('action.feedback')} ${id}`,
            }, t('action.feedback')),
            canRetry && !confirmRetry && h(Button, {
              variant: 'ghost',
              onClick: () => setConfirmRetry(true),
              ariaLabel: `${t('action.retry')} ${id}`,
            }, t('action.retry')),
            canRetry && confirmRetry && h(Button, {
              variant: 'danger',
              onClick: () => {
                setConfirmRetry(false)
                onRetry(bug)
              },
              title: hasChanges ? t('action.retryHintChanges') : undefined,
            }, t('action.retryConfirm')),
            canRetry && confirmRetry && h(Button, { variant: 'ghost', onClick: () => setConfirmRetry(false) }, t('action.retryCancel')),
            canDiscard && !confirmDiscard && h(Button, {
              variant: 'ghost',
              onClick: () => setConfirmDiscard(true),
              ariaLabel: `${t('action.discard')} ${id}`,
            }, t('action.discard')),
            canDiscard && confirmDiscard && h(Button, {
              variant: 'danger',
              onClick: () => {
                setConfirmDiscard(false)
                onDiscard(bug)
              },
            }, t('action.confirmDiscard')),
            canDiscard && confirmDiscard && h(Button, { variant: 'ghost', onClick: () => setConfirmDiscard(false) }, t('action.cancelDiscard')),
            canMarkFixed && h(Button, {
              variant: 'ghost',
              onClick: () => onMarkFixed(bug),
              ariaLabel: `${t('action.markFixed')} ${id}`,
            }, t('action.markFixed')),
            canDelete && !confirmDelete && h(Button, {
              variant: 'ghost',
              onClick: () => setConfirmDelete(true),
              ariaLabel: `${t('action.delete')} ${id}`,
            }, t('action.delete')),
            canDelete && confirmDelete && h(Button, {
              variant: 'danger',
              onClick: () => {
                setConfirmDelete(false)
                onDelete(bug)
              },
            }, t('action.confirmDelete')),
            canDelete && confirmDelete && h(Button, { variant: 'ghost', onClick: () => setConfirmDelete(false) }, t('action.cancelDelete')),
            canWithdraw && !confirmWithdraw && h(Button, {
              variant: 'ghost',
              title: t('action.withdrawHint'),
              onClick: () => setConfirmWithdraw(true),
              ariaLabel: `${t('action.withdraw')} ${id}`,
            }, t('action.withdraw')),
            canWithdraw && confirmWithdraw && h(Button, {
              variant: 'danger',
              onClick: () => {
                setConfirmWithdraw(false)
                onWithdraw(bug)
              },
            }, t('action.withdrawConfirm')),
            canWithdraw && confirmWithdraw && h(Button, { variant: 'ghost', onClick: () => setConfirmWithdraw(false) }, t('action.withdrawCancel')),
          ),
        ),
        h('h3', { id: headingId, className: 'bf-bug-title', title: bug.title }, bug.title),
        (bug.registeredAt !== '' || fix.baseBranch !== '') && h('div', { className: 'bf-bug-meta' },
          bug.registeredAt !== '' && h('span', null, `${t('bug.registeredAt')} ${bug.registeredAt}`),
          fix.baseBranch !== '' && h('span', null, `${t('bug.baseBranch')} ${fix.baseBranch}`),
        ),
        (fix.cause || fix.change || fix.summary !== '') && h('div', { className: 'bf-bug-summary' },
          (fix.cause || fix.change)
            ? h('div', { className: 'bf-bug-brief' },
                fix.cause && h('div', { className: 'bf-brief-row' }, h('strong', null, `${t('bug.cause')}：`), h('span', null, fix.cause)),
                (fix.change || fix.summary) && h('div', { className: 'bf-brief-row' }, h('strong', null, `${t('bug.change')}：`), h('span', null, fix.change || fix.summary)),
              )
            : fix.summary,
        ),
        Array.isArray(fix.attachments) && fix.attachments.length > 0 && !editOpen && h('div', { className: 'bf-thumbs' },
          fix.attachments.map((att, idx) => h('div', { key: att.path || idx, className: 'bf-thumb' },
            h('img', {
              className: 'bf-thumb-img',
              src: `${API.attachment}?${queryString({ sessionId, cwd, path: att.path })}`,
              alt: att.name,
              title: att.name,
            }),
          )),
        ),
        canEditDefect && editOpen && h('div', { className: 'bf-detail', role: 'group', 'aria-label': t('action.editDesc') },
          h('label', { className: 'bf-field' },
            h('span', { className: 'bf-field-label' }, t('bug.editTitleLabel')),
            h('input', {
              className: 'bf-search',
              style: { width: '100%', boxSizing: 'border-box' },
              type: 'text',
              value: editTitle,
              disabled: busy,
              onChange: event => {
                setEditTitle(event.target.value)
                setEditError('')
              },
            }),
          ),
          h('label', { className: 'bf-field' },
            h('span', { className: 'bf-field-label' }, t('bug.editAnalysisLabel')),
            h('textarea', {
              className: 'bf-textarea',
              rows: 3,
              value: editAnalysis,
              placeholder: t('bug.appendDescPlaceholder'),
              disabled: busy,
              onPaste: async event => {
                const keptCount = (Array.isArray(fix.attachments) ? fix.attachments.filter(a => !editRemoveImages.includes(a.path)).length : 0) + editAddImages.length
                const added = await readClipboardImages(event, keptCount)
                if (added.length > 0) setEditAddImages(prev => [...prev, ...added])
              },
              onChange: event => {
                setEditAnalysis(event.target.value)
                setEditError('')
              },
            }),
          ),
          ((Array.isArray(fix.attachments) && fix.attachments.some(a => !editRemoveImages.includes(a.path))) || editAddImages.length > 0) && h('div', { className: 'bf-thumbs' },
            (fix.attachments ?? []).filter(a => !editRemoveImages.includes(a.path)).map(att => h('div', { key: att.path, className: 'bf-thumb' },
              h('img', { className: 'bf-thumb-img', src: `${API.attachment}?${queryString({ sessionId, cwd, path: att.path })}`, alt: att.name }),
              h('button', {
                type: 'button',
                className: 'bf-thumb-remove',
                onClick: () => setEditRemoveImages(prev => [...prev, att.path]),
              }, '×'),
            )),
            editAddImages.map((img, idx) => h('div', { key: `new-${idx}`, className: 'bf-thumb' },
              h('img', { className: 'bf-thumb-img', src: img.previewUrl, alt: img.name }),
              h('button', {
                type: 'button',
                className: 'bf-thumb-remove',
                onClick: () => setEditAddImages(prev => prev.filter((_, i) => i !== idx)),
              }, '×'),
            )),
          ),
          editError !== '' && h('div', { className: 'bf-field-error', role: 'alert' }, editError),
          h('div', { className: 'bf-row' },
            h(Button, {
              variant: 'primary',
              disabled: busy,
              onClick: () => onEditDefect(bug, {
                title: editTitle,
                analysis: editAnalysis,
                addImages: editAddImages.map(img => ({ name: img.name, mime: img.mime, dataBase64: img.dataBase64 })),
                removeImages: editRemoveImages,
              }, setEditError, () => {
                setEditAddImages([])
                setEditRemoveImages([])
                setEditOpen(false)
              }),
            }, t('action.editDescSave')),
            h(Button, {
              variant: 'ghost',
              disabled: busy,
              onClick: () => {
                setEditOpen(false)
                setEditError('')
              },
            }, t('action.cancelDiscard')),
          ),
        ),
        running && liveOpen && h('div', { className: 'bf-detail', role: 'region', 'aria-label': t('bug.liveTitle') },
          h('div', { className: 'bf-row bf-row--between' },
            h('span', { className: 'bf-settings-title' }, t('bug.liveTitle')),
            (liveData?.childSessionId || fix.childSessionId) !== '' && h('code', { className: 'bf-code' }, liveData?.childSessionId || fix.childSessionId),
          ),
          h('div', { className: 'bf-muted' }, status === 'preparing' ? t('bug.livePhasePreparing') : t('bug.livePhaseRunning')),
          (Array.isArray(liveData?.files) && liveData.files.length > 0)
            ? h('div', { className: 'bf-file-list' }, liveData.files.slice(0, FILE_DISPLAY_LIMIT).map(file => h('button', {
              key: file.path,
              type: 'button',
              className: 'bf-file',
              title: file.path,
              onClick: () => onOpenDiff(bug, file.path),
            },
            h('span', { className: 'bf-file-path' }, file.display),
            h('span', { className: 'bf-file-add' }, `+${file.added}`),
            h('span', { className: 'bf-file-del' }, `-${file.deleted}`),
            )))
            : h('div', { className: 'bf-muted' }, t('bug.liveNoChanges')),
          h('div', { className: 'bf-guidance', style: { marginTop: '6px' } },
            h('textarea', {
              className: 'bf-textarea',
              rows: 2,
              value: guidance,
              placeholder: t('bug.liveSteerPlaceholder'),
              disabled: busy,
              'aria-label': t('bug.guidanceTitle'),
              onChange: event => {
                setGuidance(event.target.value)
                setGuidanceError('')
              },
            }),
            guidanceError !== '' && h('div', { className: 'bf-field-error', role: 'alert' }, guidanceError),
            h('div', { className: 'bf-row' },
              h(Button, {
                variant: 'primary',
                disabled: busy,
                onClick: () => onContinue(bug, guidance, setGuidanceError, () => setGuidance('')),
              }, t('action.steer')),
            ),
          ),
        ),
        (status === 'question' || (canFeedback && feedbackOpen)) && h('div', {
          className: 'bf-question',
          role: 'group',
          'aria-label': t(status === 'question' ? 'bug.questionTitle' : 'bug.feedbackTitle'),
        },
          status === 'question' && h('div', { className: 'bf-question-title' }, t('bug.questionTitle')),
          status === 'question' && h('div', { className: 'bf-question-body bf-pre' }, fix.detail === '' ? '（AI 没有提供疑问说明）' : fix.detail),
          h('label', { className: 'bf-guidance' },
            h('span', { className: 'bf-field-label' }, t(status === 'question' ? 'bug.guidanceTitle' : 'bug.feedbackTitle')),
            h('textarea', {
              className: 'bf-textarea',
              rows: 3,
              value: guidance,
              placeholder: t(status === 'question' ? 'bug.guidancePlaceholder' : 'bug.feedbackPlaceholder'),
              disabled: busy,
              'aria-label': t(status === 'question' ? 'bug.guidanceTitle' : 'bug.feedbackTitle'),
              onPaste: async event => {
                const existingCount = Array.isArray(fix.attachments) ? fix.attachments.length : 0
                const added = await readClipboardImages(event, existingCount + guidanceImages.length)
                if (added.length > 0) {
                  setGuidanceImages(prev => [...prev, ...added])
                  setGuidanceError('')
                }
              },
              onChange: event => {
                setGuidance(event.target.value)
                setGuidanceError('')
              },
            }),
          ),
          guidanceImages.length > 0 && h('div', { className: 'bf-thumbs' },
            guidanceImages.map((img, idx) => h('div', { key: `g-${idx}`, className: 'bf-thumb' },
              h('img', { className: 'bf-thumb-img', src: img.previewUrl, alt: img.name }),
              h('button', {
                type: 'button',
                className: 'bf-thumb-remove',
                onClick: () => setGuidanceImages(prev => prev.filter((_, i) => i !== idx)),
              }, '×'),
            )),
          ),
          guidanceError !== '' && h('div', { className: 'bf-field-error', role: 'alert' }, guidanceError),
          h('div', { className: 'bf-row bf-row--between' },
            h('div', { className: 'bf-muted' }, t('action.continueHint')),
            h('div', { className: 'bf-row' },
              status !== 'question' && h(Button, {
                variant: 'ghost',
                disabled: busy,
                onClick: () => {
                  setFeedbackOpen(false)
                  setGuidanceError('')
                },
              }, t('action.feedbackCancel')),
              h(Button, {
                variant: 'primary',
                disabled: busy,
                onClick: () => onContinue(
                  bug,
                  guidance,
                  guidanceImages.map(img => ({ name: img.name, mime: img.mime, dataBase64: img.dataBase64 })),
                  setGuidanceError,
                  () => {
                    setGuidance('')
                    setGuidanceImages([])
                    setFeedbackOpen(false)
                  },
                ),
              }, t(status === 'question' ? 'action.continue' : (status === 'applied' ? 'action.feedbackAppliedSubmit' : 'action.feedbackSubmit'))),
            ),
          ),
        ),
        (status === 'failed' || status === 'stopped' || status === 'pending' || status === 'conflict') && (fix.error !== '' || fix.detail !== '') && h('div', {
          className: `bf-bug-note bf-bug-note--${meta.tone}`,
        }, fix.error !== '' ? fix.error : fix.detail),
        status === 'conflict' && h('div', { className: 'bf-muted' }, t('merge.title')),        showApplyHint && h('div', { className: 'bf-muted' }, t('bug.autoApplyOff')),
        files.length > 0 && h('div', { className: 'bf-files' },
          h('div', { className: 'bf-files-head' },
            h('span', { className: 'bf-muted' }, `${t('bug.files')} · ${text(t, 'bug.filesCount', { count: files.length })}`),
            files.length > FILE_DISPLAY_LIMIT && h('span', { className: 'bf-muted' }, text(t, 'bug.filesTruncated', { shown: FILE_DISPLAY_LIMIT, count: files.length })),
            diffAvailable && h('span', { className: 'bf-muted' }, t('bug.diffHint')),
          ),
          h('div', { className: 'bf-file-list' }, shownFiles.map(file => h('button', {
            key: file.path,
            type: 'button',
            className: 'bf-file',
            title: diffAvailable ? file.path : t('diff.missing'),
            disabled: !diffAvailable,
            onClick: () => onOpenDiff(bug, file.path),
          },
          h('span', { className: 'bf-file-path' }, file.display),
          h('span', { className: 'bf-file-add' }, `+${file.added}`),
          h('span', { className: 'bf-file-del' }, `-${file.deleted}`),
          ))),
        ),
        h('button', {
          type: 'button',
          className: 'bf-detail-toggle',
          onClick: () => setExpanded(value => !value),
          'aria-expanded': expanded ? 'true' : 'false',
          'aria-controls': `bf-bug-${bug.key}-detail`,
        }, expanded ? t('action.hideDetail') : t('action.detail')),
        expanded && h('div', { className: 'bf-detail', id: `bf-bug-${bug.key}-detail` },
          fix.detail !== '' && status !== 'question' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.detailTitle')), h('div', { className: 'bf-detail-value bf-pre' }, fix.detail)),
          status === 'failed' && fix.error !== '' && fix.error !== fix.detail && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.errorTitle')), h('div', { className: 'bf-detail-value bf-pre' }, fix.error)),
          fix.verification !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.verification')), h('div', { className: 'bf-detail-value bf-pre' }, fix.verification)),
          bug.note !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.note')), h('div', { className: 'bf-detail-value bf-pre' }, bug.note)),
          guidanceHistory.length > 0 && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.guidanceTitle')), h('div', { className: 'bf-detail-value' },
            guidanceHistory.map((item, index) => h('div', { key: index, className: 'bf-pre' }, `• ${item.text}`)),
          )),
          fix.branch !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.branch')), h('code', { className: 'bf-code' }, fix.branch)),
          fix.baseBranch !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.baseBranch')), h('code', { className: 'bf-code' }, fix.baseBranch)),
          fix.baseSha !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.base')), h('code', { className: 'bf-code' }, fix.baseSha.slice(0, 12))),
          fix.commitSha !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.commit')), h('code', { className: 'bf-code' }, fix.commitSha.slice(0, 12))),
          fix.appliedBy !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.appliedBy')), h('div', null, t(fix.appliedBy === 'auto' ? 'bug.appliedAuto' : 'bug.appliedManual'))),
          (fix.worktree !== '' || fix.startedAt > 0 || fix.attempt > 0) && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.worktree')),
            fix.worktree === ''
              ? h('span', { className: 'bf-muted' }, t('bug.worktreeCleaned'))
              : h('code', { className: 'bf-code bf-break' }, fix.worktree)),
          fix.childSessionId !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.child')), h('code', { className: 'bf-code' }, fix.childSessionId)),
          /^https?:\/\//i.test(bug.url) && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.link')), h('a', { className: 'bf-link', href: bug.url, target: '_blank', rel: 'noreferrer' }, bug.url)),
          (bug.attachmentDir ?? '') !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.attachmentDir')), h('span', { className: 'bf-detail-value bf-mono' }, bug.attachmentDir)),
          bug.analysis !== '' && h('div', { className: 'bf-detail-row' }, h('span', { className: 'bf-detail-label' }, t('bug.analysis')), h('div', { className: 'bf-detail-value' }, bug.analysis)),
        ),
      )
    }

    /**
     * The empty/loading state for the view body.
     * @param {{ title: string, detail?: string, cwd?: string, t: Function }} props - state facts.
     * @returns {object} element.
     */
    function EmptyState({ title, detail, cwd, t }) {
      return h('div', { className: 'bf-empty' },
        h('div', { className: 'bf-empty-title' }, title),
        detail !== undefined && detail !== '' && h('div', { className: 'bf-empty-detail' }, detail),
        cwd !== undefined && cwd !== '' && h('div', { className: 'bf-empty-path' }, h('span', { className: 'bf-muted' }, `${t('empty.cwd')}：`), h('code', { className: 'bf-code' }, cwd)),
      )
    }

    /**
     * Build the conversation View component.
     * @param {(key: string) => string} t - bound translator.
     * @param {object} ctx - plugin context (slots, sidebarRight).
     * @returns {Function} the React component.
     */
    function createView(t, ctx) {
      /**
       * The 「bug修改」 automated fix surface.
       * @param {object} props - slot props.
       * @returns {object} element.
       */
      return function BugFixView({ sessionId, useSessions }) {
        const cwd = useSessions(sessions => sessions.byId[sessionId]?.cwd)
        const { snap, busy, notice, actionError, call, importFile, load, setActionError, setNotice } = useBugfix(sessionId, cwd, t)
        const [statusFilter, setStatusFilter] = useState('all')
        const [query, setQuery] = useState('')
        const [settingsOpen, setSettingsOpen] = useState(false)
        const [textImportOpen, setTextImportOpen] = useState(false)
        const [importMode, setImportMode] = useState('replace')
        const [clearConfirm, setClearConfirm] = useState(false)
        const [resolvingAi, setResolvingAi] = useState(false)
        const [cancellingAi, setCancellingAi] = useState(false)
        const [resetIntegrationConfirm, setResetIntegrationConfirm] = useState(false)
        const fileInputRef = useRef(null)
        const previousBatchRunning = useRef(null)

        const data = snap.data
        const settings = data?.settings ?? { parallel: 1, verify: false, autoApply: true, baseBranch: '', commitTemplate: '' }
        const ready = data?.settingsComplete === true

        const bugs = data?.bugs ?? []
        const filtered = useMemo(() => {
          const needle = query.trim().toLowerCase()
          return bugs.filter(bug => {
            if (statusFilter !== 'all') {
              const fixStatus = bug.fix.status
              if (statusFilter === 'running' && fixStatus !== 'preparing' && fixStatus !== 'running') return false
              if (statusFilter !== 'running' && fixStatus !== statusFilter) return false
            }
            if (needle !== '') {
              const haystack = `${bug.id}\n${bug.title}\n${bug.analysis}\n${bug.note}`.toLowerCase()
              if (!haystack.includes(needle)) return false
            }
            return true
          })
        }, [bugs, statusFilter, query])

        const counts = data?.counts ?? {}
        const batch = data?.batch ?? { running: false }
        const merge = data?.merge ?? null
        const integration = data?.integration ?? null
        const integrationActive = integration !== null && integration.status === 'active'
        const appliedOnBranch = integration?.appliedCount ?? 0
        const canIntegrate = integrationActive && appliedOnBranch > 0 && merge === null && batch.running !== true
          && (counts.preparing ?? 0) + (counts.running ?? 0) === 0
        const repo = data?.repo
        const model = data?.model
        const mergeBug = merge === null ? undefined : bugs.find(bug => bug.key === merge.key)
        const filtersActive = query.trim() !== '' || statusFilter !== 'all'
        const idleVisible = filtered.filter(bug => bug.fix.status === 'idle')
        const idleAll = bugs.filter(bug => bug.fix.status === 'idle')
        const applyableCount = bugs.filter(bug => (bug.fix.status === 'done' || bug.fix.status === 'pending') && bug.fix.commitSha !== '').length

        // One batch-finished summary when the Host flips the flag.
        useEffect(() => {
          if (data === null) return
          const running = data.batch?.running === true
          if (previousBatchRunning.current === true && running === false) {
            setNotice(text(t, 'batch.finished', {
              done: counts.done ?? 0,
              applied: counts.applied ?? 0,
              merged: counts.merged ?? 0,
              question: counts.question ?? 0,
              failed: counts.failed ?? 0,
              pending: counts.pending ?? 0,
              stopped: counts.stopped ?? 0,
            }))
          }
          previousBatchRunning.current = running
        }, [data?.batch?.running, data?.batch?.finishedAt, t, setNotice])

        const settingsVisible = ready === false || settingsOpen
        const openSettings = () => { setSettingsOpen(value => !value) }
        const saveSettings = useCallback(async next => {
          const response = await call(API.settings, next, t('notice.settingsSaved'))
          if (response !== undefined) setSettingsOpen(false)
        }, [call, t])

        const onStartBatch = useCallback(() => {
          if (!data || !ready) return
          const keys = filtersActive ? idleVisible.map(bug => bug.key) : idleAll.map(bug => bug.key)
          if (keys.length === 0) {
            setActionError(t('batch.none'))
            return
          }
          void call(API.batch, { keys, parallel: settings.parallel }, t('notice.batchStarted'))
        }, [call, data, ready, filtersActive, idleVisible, idleAll, settings.parallel, setActionError, t])

        const onStop = useCallback(() => { void call(API.stop, {}, t('notice.stopped')) }, [call, t])

        const onFix = useCallback(bug => {
          void call(API.fix, { key: bug.key }, t('notice.started'))
        }, [call, t])

        const onRetry = useCallback(bug => {
          void call(API.retry, { key: bug.key }, t('notice.retried'))
        }, [call, t])

        const onContinue = useCallback(async (bug, guidance, imagesOrSetError, maybeSetError, maybeOnSuccess) => {
          const hasImagesArg = Array.isArray(imagesOrSetError)
          const images = hasImagesArg ? imagesOrSetError : []
          const setGuidanceError = hasImagesArg ? maybeSetError : imagesOrSetError
          const onSuccess = hasImagesArg ? maybeOnSuccess : maybeSetError
          if (guidance.trim() === '' && images.length === 0) {
            setGuidanceError(t('bug.guidanceEmpty'))
            return
          }
          const response = await call(API.continue, { key: bug.key, guidance, images }, t('notice.continuedFix'))
          if (response !== undefined) onSuccess?.()
        }, [call, t])

        const onEditDefect = useCallback(async (bug, payload, setEditError, onSuccess) => {
          if (String(payload.title ?? '').trim() === '') {
            setEditError(t('bug.editTitleEmpty'))
            return
          }
          const id = bug.id !== '' ? `#${bug.id}` : bug.key
          const response = await call(API.edit, { key: bug.key, ...payload }, text(t, 'notice.edited', { id }))
          if (response !== undefined) onSuccess?.()
        }, [call, t])

        const onMerge = useCallback(async bug => {
          const id = bug.id !== '' ? `#${bug.id}` : bug.key
          const response = await call(API.merge, { key: bug.key })
          if (response !== undefined && response.merge === null) setNotice(text(t, 'notice.merged', { id }))
        }, [call, setNotice, t])

        const onDiscard = useCallback(async bug => {
          const id = bug.id !== '' ? `#${bug.id}` : bug.key
          const response = await call(API.discard, { key: bug.key })
          if (response !== undefined) setNotice(text(t, 'notice.discarded', { id }))
        }, [call, setNotice, t])

        const onMarkFixed = useCallback(async bug => {
          const id = bug.id !== '' ? `#${bug.id}` : bug.key
          const response = await call(API.markFixed, { key: bug.key })
          if (response !== undefined) setNotice(text(t, 'notice.markedFixed', { id }))
        }, [call, setNotice, t])

        const onDelete = useCallback(async bug => {
          const id = bug.id !== '' ? `#${bug.id}` : bug.key
          const response = await call(API.delete, { key: bug.key })
          if (response !== undefined) setNotice(text(t, 'notice.deleted', { id }))
        }, [call, setNotice, t])

        const onStopOne = useCallback(async bug => {
          const id = bug.id !== '' ? `#${bug.id}` : bug.key
          const response = await call(API.stop, { key: bug.key })
          if (response !== undefined) setNotice(text(t, 'notice.stoppedOne', { id }))
        }, [call, setNotice, t])

        const onWithdraw = useCallback(async bug => {
          const id = bug.id !== '' ? `#${bug.id}` : bug.key
          const response = await call(API.withdraw, { key: bug.key })
          if (response !== undefined) setNotice(text(t, 'notice.withdrawn', { id }))
        }, [call, setNotice, t])

        const onRetryCleanup = useCallback(async () => {
          await call(API.cleanupRetry, {}, t('notice.cleanupRetried'))
        }, [call, t])

        const onOpenCleanup = useCallback(async targetPath => {
          await call(API.cleanupOpen, { path: targetPath })
        }, [call])

        const onDismissCleanup = useCallback(async () => {
          await call(API.cleanupDismiss, {}, t('notice.cleanupDismissed'))
        }, [call, t])

        const onOpenDiff = useCallback((bug, file) => {
          if (typeof ctx.sidebarRight?.openTab !== 'function') {
            setActionError('右侧栏不可用')
            return
          }
          try {
            ctx.sidebarRight.openTab(DIFF_KIND, {
              params: {
                sessionId,
                cwd,
                key: bug.key,
                file,
                bugId: bug.id,
                bugTitle: bug.title,
              },
            })
          } catch (error) {
            setActionError(error instanceof Error ? error.message : String(error))
          }
        }, [ctx, cwd, sessionId, setActionError])

        const onImportClick = useCallback(() => {
          if (fileInputRef.current !== null) fileInputRef.current.click()
        }, [])

        const onFileChange = useCallback(event => {
          const file = event.target.files !== null && event.target.files.length > 0 ? event.target.files[0] : undefined
          event.target.value = ''
          if (file !== undefined) void importFile(file, importMode)
        }, [importFile, importMode])

        const onImportText = useCallback(async payload => {
          const response = await call(API.importText, payload)
          if (response === undefined) return false
          const id = response.bug?.id !== '' && response.bug?.id !== undefined ? `#${response.bug.id}` : (response.bug?.key ?? '')
          setNotice(text(t, 'notice.textImported', { id }))
          setTextImportOpen(false)
          return true
        }, [call, setNotice, t])

        const onContinueMerge = useCallback(async () => {
          const response = await call(API.mergeContinue, {})
          if (response !== undefined) {
            setNotice(t('notice.continued'))
            void load()
          }
        }, [call, load, setNotice, t])

        const onAbortMerge = useCallback(async () => {
          const response = await call(API.mergeAbort, {})
          if (response !== undefined) {
            setNotice(t('notice.aborted'))
            void load()
          }
        }, [call, load, setNotice, t])

        const onAiResolveMerge = useCallback(async (guidance = '') => {
          setResolvingAi(true)
          try {
            const response = await call(API.mergeAiResolve, { guidance })
            if (response !== undefined) {
              if (response.resolved === true) setNotice(response.message || t('notice.continued'))
              else if (typeof response.message === 'string' && response.message !== '') setActionError(response.message)
              await load()
            }
          } finally {
            setResolvingAi(false)
          }
        }, [call, load, setActionError, setNotice, t])

        const onCancelAiResolve = useCallback(async () => {
          setCancellingAi(true)
          try {
            const response = await call(API.mergeAiCancel, {})
            if (response !== undefined) {
              setNotice(t('notice.aiCancelled'))
              await load()
            }
          } finally {
            setCancellingAi(false)
            setResolvingAi(false)
          }
        }, [call, load, setCancellingAi, setNotice, setResolvingAi, t])

        const onApplyAll = useCallback(async () => {
          const response = await call(API.applyAll, {})
          if (response !== undefined && response.merge === null) {
            setNotice(t('notice.appliedAll'))
          }
        }, [call, setNotice, t])

        const onOpenConflictFile = useCallback(file => {
          if (typeof ctx.sidebarRight?.openTab !== 'function') {
            setActionError('右侧栏不可用')
            return
          }
          try {
            ctx.sidebarRight.openTab(DIFF_KIND, {
              params: {
                sessionId,
                cwd,
                conflict: '1',
                file,
              },
            })
          } catch (error) {
            setActionError(error instanceof Error ? error.message : String(error))
          }
        }, [ctx, cwd, sessionId, setActionError])

        const onIntegrate = useCallback(async () => {
          const response = await call(API.integrate, {})
          if (response !== undefined) {
            setResetIntegrationConfirm(false)
            if (response.merge === null) setNotice(t('integration.mergeDone'))
          }
        }, [call, setNotice, t])

        const onResetIntegration = useCallback(async () => {
          const response = await call(API.integrationReset, {}, t('integration.resetDone'))
          if (response !== undefined) setResetIntegrationConfirm(false)
        }, [call, t])

        const onClear = useCallback(async () => {
          const response = await call(API.clear, {}, t('notice.cleared'))
          if (response !== undefined) setClearConfirm(false)
        }, [call, t])

        if (typeof cwd !== 'string' || cwd === '') {
          return h('div', { className: 'bf-root', 'data-bugfix-view': 'true' },
            h('div', { className: 'bf-scroll' }, h(EmptyState, { title: t('empty.loading'), detail: t('empty.cwdUnknown'), t })))
        }

        const header = h('header', { className: 'bf-head' },
          h('div', { className: 'bf-row bf-row--between' },
            h('div', { className: 'bf-row bf-row--tight' },
              h('span', { className: 'bf-title' }, t('page.title')),
              repo !== undefined && h('code', { className: 'bf-code', title: repo.root }, repo.detached ? t('repo.detached') : `${repo.branch} @ ${repo.headShort}`),
              settings?.subagentProvider === 'codex'
                ? h('span', { className: 'bf-muted' },
                    ` · ${t('settings.subagentProvider')} `,
                    h('code', { className: 'bf-code', title: t('settings.subagentProviderHint') }, 'codex'),
                  )
                : (model !== null && model !== undefined && h('span', { className: 'bf-muted' },
                    ` · ${t('model.label')} `,
                    h('code', { className: 'bf-code', title: `${model.provider}/${model.model}` }, model.model),
                  )),
            ),
            h('div', { className: 'bf-row bf-row--tight' },
              ready && h('button', {
                type: 'button',
                className: `bf-btn${settingsOpen ? ' bf-btn--primary' : ''}`,
                disabled: busy,
                onClick: openSettings,
                'aria-expanded': settingsOpen ? 'true' : 'false',
              }, settingsOpen ? t('toolbar.hideSettings') : t('toolbar.settings')),
              h('input', {
                ref: fileInputRef,
                type: 'file',
                accept: '.xlsx,.csv',
                style: { display: 'none' },
                onChange: onFileChange,
                'aria-label': t('toolbar.import'),
              }),
              h('div', { className: 'bf-import-group' },
                h('select', {
                  className: 'bf-select bf-select--small',
                  value: importMode,
                  disabled: busy,
                  'aria-label': t('import.mode'),
                  title: t('import.mode'),
                  onChange: event => setImportMode(event.target.value === 'append' ? 'append' : 'replace'),
                },
                h('option', { value: 'replace' }, t('import.replace')),
                h('option', { value: 'append' }, t('import.append')),
                ),
                h(Button, { variant: 'soft', disabled: busy || (importMode === 'replace' && batch.running === true), onClick: onImportClick, title: t('toolbar.importHint') }, t('toolbar.import')),
                h(Button, {
                  variant: 'soft',
                  disabled: busy,
                  onClick: () => setTextImportOpen(value => !value),
                  title: t('toolbar.importTextHint'),
                }, t('toolbar.importText')),
              ),
              h(Button, { variant: 'ghost', disabled: busy, onClick: () => { void call(API.rescan, {}, t('notice.rescanned')) }, title: t('toolbar.rescan') }, t('toolbar.refresh')),
            ),
          ),
          notice !== '' && h('div', { className: 'bf-toast', role: 'status', 'aria-live': 'polite' }, notice),
          actionError !== '' && h('div', { className: 'bf-banner bf-banner--error', role: 'alert' },
            h('span', { className: 'bf-banner-text' }, `${t('error.title')}：${actionError}`),
            h('button', { type: 'button', className: 'bf-banner-close', onClick: () => setActionError('') }, t('error.dismiss')),
          ),
          snap.error !== '' && data !== null && h('div', { className: 'bf-banner bf-banner--stale' },
            h('span', null, `${t('error.staleTitle')}：${snap.error}`),
            h('button', { type: 'button', className: 'bf-banner-close', onClick: () => { void load() } }, t('error.staleAction')),
          ),
          merge !== null && h(MergeBanner, {
            merge,
            bug: mergeBug,
            t,
            busy,
            resolvingAi: resolvingAi || merge?.aiResolving === true,
            cancellingAi: cancellingAi || merge?.aiCancelling === true,
            onOpenConflictFile,
            onAiResolve: onAiResolveMerge,
            onCancelAi: onCancelAiResolve,
            onContinue: onContinueMerge,
            onAbort: onAbortMerge,
          }),
          settingsVisible && data !== null && h(SettingsPanel, {
            t,
            state: data,
            busy,
            onSave: saveSettings,
            onCancel: ready ? () => setSettingsOpen(false) : undefined,
            onRescan: () => { void call(API.rescan, {}, t('notice.rescanned')) },
            onRefreshBrief: () => { void call(API.briefRefresh, {}, t('notice.briefRefreshed')) },
            incomplete: ready === false,
          }),
          textImportOpen && data !== null && h(TextImportPanel, {
            t,
            busy,
            onSubmit: onImportText,
            onCancel: () => setTextImportOpen(false),
          }),
          integration !== null
            ? h('div', { className: `bf-integration${integrationActive ? ' bf-integration--active' : ''}` },
              h('div', { className: 'bf-row bf-row--between' },
                h('div', { className: 'bf-row bf-row--tight' },
                  h('span', { className: 'bf-integration-title' }, t('integration.title')),
                  h('code', { className: 'bf-code' }, integration.branch),
                  h('span', { className: 'bf-muted' }, `${t('integration.baseLabel')} ${integration.baseBranch}`),
                  h('span', { className: 'bf-muted' }, text(t, 'integration.applied', { count: appliedOnBranch })),
                  integrationActive && integration.activeBranchExists === false && h('span', { className: 'bf-tag bf-tag--danger' }, t('integration.branchMissing')),
                  integration.status === 'merged' && h('span', { className: 'bf-tag bf-tag--success' }, text(t, 'integration.mergedAt', { branch: integration.baseBranch })),
                ),
                h('div', { className: 'bf-row bf-row--tight' },
                  canIntegrate && h(Button, {
                    variant: 'soft',
                    disabled: busy,
                    onClick: onIntegrate,
                    title: t('integration.mergeHint'),
                  }, t('integration.merge')),
                  integrationActive && !resetIntegrationConfirm && h(Button, {
                    variant: 'ghost',
                    disabled: busy,
                    onClick: () => setResetIntegrationConfirm(true),
                  }, t('integration.reset')),
                  integrationActive && resetIntegrationConfirm && h(Button, {
                    variant: 'danger',
                    disabled: busy,
                    onClick: onResetIntegration,
                  }, t('integration.resetConfirm')),
                  integrationActive && resetIntegrationConfirm && h(Button, {
                    variant: 'ghost',
                    onClick: () => setResetIntegrationConfirm(false),
                  }, t('integration.resetCancel')),
                ),
              ),
              integrationActive && resetIntegrationConfirm && h('div', { className: 'bf-muted bf-integration-hint' }, t('integration.resetHint')),
            )
            : h('div', { className: 'bf-muted bf-integration-hint' }, t('integration.none')),
          Array.isArray(data?.cleanupWarnings) && data.cleanupWarnings.length > 0 && h('div', { className: 'bf-banner bf-banner--warn', role: 'alert', style: { flexDirection: 'column', alignItems: 'stretch', gap: '6px' } },
            h('div', { className: 'bf-row bf-row--between' },
              h('strong', null, t('cleanup.title')),
              h('div', { className: 'bf-row bf-row--tight' },
                h(Button, { variant: 'primary', disabled: busy, onClick: onRetryCleanup }, t('cleanup.retry')),
                h(Button, { variant: 'ghost', disabled: busy, onClick: onDismissCleanup }, t('cleanup.dismiss')),
              ),
            ),
            h('div', { className: 'bf-muted' }, t('cleanup.hint')),
            data.cleanupWarnings.map((item, idx) => h('div', { key: item.path || item.branch || idx, className: 'bf-row bf-row--between', style: { gap: '8px', flexWrap: 'wrap' } },
              h('div', { className: 'bf-row bf-row--tight', style: { minWidth: 0, flex: '1 1 auto' } },
                item.path !== '' && h('code', { className: 'bf-code bf-break' }, item.path),
                item.branch !== '' && h('code', { className: 'bf-code' }, item.branch),
                item.reason !== '' && h('span', { className: 'bf-muted' }, item.reason),
              ),
              item.path !== '' && h(Button, { variant: 'ghost', disabled: busy, onClick: () => onOpenCleanup(item.path) }, t('cleanup.open')),
            )),
          ),
          h('div', { className: 'bf-row bf-row--between bf-filters' },
            h('div', { className: 'bf-row bf-row--tight' },
              h('button', {
                type: 'button',
                className: 'bf-btn bf-btn--primary',
                disabled: busy || !ready || batch.running === true || idleVisible.length === 0,
                title: !ready ? t('setup.title') : (idleVisible.length === 0 ? t('batch.none') : (batch.running === true ? t('batch.hint') : t('batch.startHint'))),
                onClick: onStartBatch,
              }, text(t, filtersActive ? 'batch.scopeFiltered' : 'batch.scopeAll', { count: idleVisible.length })),
              ((counts.preparing ?? 0) + (counts.running ?? 0) > 0 || batch.running === true) && h(Button, { variant: 'danger-solid', onClick: onStop }, t('action.stop')),
              applyableCount > 0 && merge === null && batch.running !== true && (counts.preparing ?? 0) + (counts.running ?? 0) === 0 && h(Button, {
                disabled: busy || !ready,
                onClick: onApplyAll,
                title: t('action.applyToBranchHint'),
              }, text(t, 'action.applyAll', { count: applyableCount })),
              bugs.length > 0 && !clearConfirm && h(Button, {
                variant: 'ghost',
                disabled: busy || batch.running === true || (counts.preparing ?? 0) + (counts.running ?? 0) > 0 || merge !== null,
                onClick: () => setClearConfirm(true),
              }, t('action.clear')),
              bugs.length > 0 && clearConfirm && h(Button, {
                variant: 'danger',
                disabled: busy,
                onClick: onClear,
              }, t('action.clearConfirm')),
              bugs.length > 0 && clearConfirm && h(Button, {
                variant: 'ghost',
                onClick: () => setClearConfirm(false),
              }, t('action.clearCancel')),
              (counts.done ?? 0) > 0 && !ready && h('span', { className: 'bf-muted' }, t('setup.title')),
            ),
            h('div', { className: 'bf-row bf-row--tight' },
              h('input', {
                className: 'bf-search',
                type: 'search',
                value: query,
                placeholder: t('search.placeholder'),
                'aria-label': t('search.placeholder'),
                onChange: event => setQuery(event.target.value),
              }),
              h('select', {
                className: 'bf-select bf-select--small',
                value: statusFilter,
                onChange: event => setStatusFilter(event.target.value),
                'aria-label': t('filter.status'),
              },
              h('option', { value: 'all' }, t('filter.all')),
              h('option', { value: 'idle' }, t('filter.pending')),
              h('option', { value: 'running' }, t('filter.running')),
              h('option', { value: 'question' }, t('filter.question')),
              h('option', { value: 'done' }, t('filter.done')),
              h('option', { value: 'applied' }, t('filter.applied')),
              h('option', { value: 'merged' }, t('filter.merged')),
              h('option', { value: 'resolved' }, t('filter.resolved')),
              h('option', { value: 'pending' }, t('filter.pendingApply')),
              h('option', { value: 'conflict' }, t('filter.conflict')),
              h('option', { value: 'failed' }, t('filter.failed')),
              h('option', { value: 'stopped' }, t('filter.stopped')),
              ),
            ),
          ),
          h('div', { className: 'bf-row bf-row--tight bf-counts' },
            ['idle', 'running', 'question', 'done', 'applied', 'merged', 'resolved', 'pending', 'conflict', 'failed', 'stopped'].map(status => {
              const count = status === 'running' ? (counts.running ?? 0) + (counts.preparing ?? 0) : (counts[status] ?? 0)
              return count > 0
                ? h('button', {
                  key: status,
                  type: 'button',
                  className: `bf-count bf-count--${status}`,
                  onClick: () => setStatusFilter(status === 'running' ? 'running' : status),
                  title: t(STATUS_META[status].key),
                }, text(t, `counts.${status}`, { count }))
                : null
            }),
            !ready && h('span', { className: 'bf-muted' }, t('settings.required')),
          ),
          batch.running === true && h('div', { className: 'bf-progress' },
            h('div', { className: 'bf-progress-text' }, text(t, 'batch.running', {
              done: batch.done ?? 0,
              total: batch.total ?? 0,
              parallel: settings.parallel ?? 1,
            })),
            h('div', { className: 'bf-progress-bar' }, h('div', {
              className: 'bf-progress-fill',
              style: { width: `${Math.min(100, Math.round(((batch.done ?? 0) / Math.max(1, batch.total ?? 0)) * 100))}%` },
            })),
            h('div', { className: 'bf-muted bf-progress-hint' }, t('batch.hint')),
          ),
        )

        let body
        if (snap.status === 'loading' && data === null) {
          body = h('div', { className: 'bf-scroll' }, h(EmptyState, { title: t('empty.loading'), t }))
        } else if (snap.status === 'error' && data === null) {
          const notGit = /不是 Git 仓库|not a git repository|not-git-repository/i.test(snap.error)
          body = h('div', { className: 'bf-scroll' }, h(EmptyState, {
            title: notGit ? t('empty.notGitTitle') : t('empty.errorTitle'),
            detail: notGit ? t('empty.notGitDetail') : snap.error,
            cwd,
            t,
          }))
        } else if (bugs.length === 0) {
          body = h('div', { className: 'bf-scroll' }, h(EmptyState, {
            title: t('empty.noBugs'),
            detail: t('empty.noBugsDetail'),
            cwd,
            t,
          }))
        } else if (filtered.length === 0) {
          body = h('div', { className: 'bf-scroll' }, h(EmptyState, { title: t('empty.noMatch'), cwd, t }))
        } else {
          body = h('div', { className: 'bf-scroll' }, h('div', { className: 'bf-list' },
            filtered.map(bug => h(BugBlock, {
              key: bug.key,
              bug,
              t,
              busy,
              ready,
              settings,
              integrationActive,
              sessionId,
              cwd,
              onFix,
              onStopOne,
              onRetry,
              onMerge,
              onDiscard,
              onMarkFixed,
              onDelete,
              onWithdraw,
              onOpenDiff,
              onContinue,
              onEditDefect,
            })),
          ))
        }

        return h('div', { className: 'bf-root', 'data-bugfix-view': 'true' }, header, body)
      }
    }

    /**
     * Build the right-sidebar diff definition.
     * @param {(key: string) => string} t - bound translator.
     * @returns {object} tab-type definition.
     */
    function diffDefinition(t) {
      return {
        id: DIFF_ID,
        kind: DIFF_KIND,
        priority: 'builtin',
        multiple: true,
        title: () => t('diff.title'),
      }
    }

    /**
     * Render one hunk's rows with old/new line numbers.
     * @param {object} hunk - parsed hunk.
     * @param {number} index - hunk index (for keys).
     * @returns {object} element.
     */
    function Hunk({ hunk, index }) {
      let oldLine = hunk.oldStart
      let newLine = hunk.newStart
      const rows = hunk.lines.map((line, lineIndex) => {
        const prefix = line.charAt(0)
        let before = ''
        let after = ''
        if (prefix === '+') {
          after = String(newLine)
          newLine += 1
        } else if (prefix === '-') {
          before = String(oldLine)
          oldLine += 1
        } else if (prefix === '\\') {
          // "\ No newline at end of file"
        } else {
          before = String(oldLine)
          after = String(newLine)
          oldLine += 1
          newLine += 1
        }
        const tone = prefix === '+' ? 'add' : (prefix === '-' ? 'del' : 'ctx')
        return h('div', { key: `${index}-${lineIndex}`, className: `bf-diff-line bf-diff-line--${tone}` },
          h('span', { className: 'bf-diff-no', 'aria-hidden': true }, before),
          h('span', { className: 'bf-diff-no', 'aria-hidden': true }, after),
          h('span', { className: 'bf-diff-code' }, line),
        )
      })
      return h('div', { className: 'bf-diff-hunk' },
        h('div', { className: 'bf-diff-hunk-head' }, `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`),
        rows,
      )
    }

    /**
     * Build the right-sidebar comparison body component.
     * @param {(key: string) => string} t - bound translator.
     * @returns {Function} React component.
     */
    function createDiffView(t) {
      /**
       * Compare one fixed defect file between its base commit and fix state.
       * @param {{ useTabInfo: Function }} props - slot props.
       * @returns {object} element.
       */
      return function BugFixDiffView({ useTabInfo }) {
        const { tab } = useTabInfo()
        const params = tabParams(tab)
        const contentId = typeof tab.contentId === 'string' ? tab.contentId : ''
        const sessionId = typeof params.sessionId === 'string' ? params.sessionId : ''
        const cwd = typeof params.cwd === 'string' ? params.cwd : ''
        const key = typeof params.key === 'string' ? params.key : ''
        const conflictMode = params.conflict === '1'
        const file = typeof params.file === 'string' ? params.file : ''
        const bugId = typeof params.bugId === 'string' ? params.bugId : ''
        const bugTitle = typeof params.bugTitle === 'string' ? params.bugTitle : ''
        const [state, setState] = useState({ status: 'loading' })
        useEffect(() => {
          if (contentId !== '' && file !== '') rememberTabParams(contentId, { sessionId, cwd, key, conflict: conflictMode ? '1' : '', file, bugId, bugTitle })
        }, [contentId, sessionId, cwd, key, conflictMode, file, bugId, bugTitle])
        useEffect(() => {
          if (sessionId === '' || cwd === '' || file === '' || (!conflictMode && key === '')) {
            setState({ status: 'error', message: t('diff.noParams') })
            return undefined
          }
          const controller = new AbortController()
          setState({ status: 'loading' })
          const url = conflictMode
            ? `${API.conflictFile}?${queryString({ sessionId, cwd, file })}`
            : `${API.diff}?${queryString({ sessionId, cwd, key, file })}`
          fetch(url, { signal: controller.signal })
            .then(async response => {
              let data = null
              try {
                data = await response.json()
              } catch {
                data = null
              }
              if (!response.ok || data === null || data.ok !== true) {
                throw new Error((data !== null && typeof data.error === 'string' ? data.error : '') || `HTTP ${response.status}`)
              }
              return data
            })
            .then(data => {
              if (!controller.signal.aborted) setState({ status: 'ready', data })
            })
            .catch(error => {
              if (controller.signal.aborted) return
              setState({ status: 'error', message: error instanceof Error ? error.message : String(error) })
            })
          return () => controller.abort()
        }, [sessionId, cwd, key, conflictMode, file, t])

        const comparison = state.status === 'ready' ? state.data.comparison : undefined
        const shownTitle = conflictMode
          ? t('diff.conflictContext')
          : (bugId !== '' ? text(t, 'diff.context', { id: `#${bugId}` }) : '')
        const head = h('div', { className: 'bf-diff-head' },
          h('div', { className: 'bf-diff-titleblock' },
            shownTitle !== '' && h('div', { className: 'bf-diff-context', title: bugTitle }, `${shownTitle}${bugTitle === '' ? '' : ` · ${bugTitle}`}`),
            h('div', { className: 'bf-diff-title', title: file }, file),
            state.status === 'ready' && state.data.truncated === true && h('div', { className: 'bf-muted' }, t('diff.truncated')),
          ),
          comparison !== undefined && comparison.kind === 'text' && h('span', { className: 'bf-diff-stat' },
            h('span', { className: 'bf-file-add' }, text(t, 'diff.added', { count: comparison.added })),
            ' ',
            h('span', { className: 'bf-file-del' }, text(t, 'diff.deleted', { count: comparison.deleted })),
          ),
        )
        let content
        if (state.status === 'loading') content = h('div', { className: 'bf-diff-status' }, t('diff.loading'))
        else if (state.status === 'error') content = h('div', { className: 'bf-diff-status bf-diff-status--error' }, text(t, 'diff.error', { message: state.message }))
        else if (comparison === undefined) content = h('div', { className: 'bf-diff-status' }, t('diff.missing'))
        else if (comparison.kind === 'binary') content = h('div', { className: 'bf-diff-status' }, t('diff.binary'))
        else if (comparison.kind === 'missing') content = h('div', { className: 'bf-diff-status' }, t('diff.missing'))
        else if (comparison.kind === 'conflict') {
          let section = 'ctx'
          content = h('div', { className: 'bf-diff-body' },
            comparison.lines.map((line, lineIndex) => {
              let tone = section
              if (/^<<<<<<<\s/.test(line)) {
                tone = 'marker'
                section = 'add'
              } else if (/^=======\s*$/.test(line)) {
                tone = 'marker'
                section = 'del'
              } else if (/^>>>>>>>\s/.test(line)) {
                tone = 'marker'
                section = 'ctx'
              }
              return h('div', { key: lineIndex, className: `bf-diff-line bf-diff-line--${tone}` },
                h('span', { className: 'bf-diff-no', 'aria-hidden': true }, String(lineIndex + 1)),
                h('span', { className: 'bf-diff-no', 'aria-hidden': true }, ''),
                h('span', { className: 'bf-diff-code' }, line),
              )
            }),
          )
        } else {
          content = h('div', { className: 'bf-diff-body' },
            comparison.hunks.map((hunk, index) => h(Hunk, { key: index, hunk, index })),
          )
        }
        return h('div', { className: 'bf-diff-root' },
          h('style', null, DIFF_STYLE),
          head,
          content,
        )
      }
    }

    /**
     * Build the right-sidebar tab-title component.
     * @param {(key: string) => string} t - bound translator.
     * @returns {Function} React component.
     */
    function createDiffTitle(t) {
      return function BugFixDiffTitle({ useTabInfo }) {
        const { tab } = useTabInfo()
        const params = tabParams(tab)
        const file = typeof params.file === 'string' ? params.file : ''
        const bugId = typeof params.bugId === 'string' ? params.bugId : ''
        const short = file.split(/[\\/]/).pop() ?? ''
        const conflictMode = params.conflict === '1'
        const label = short === '' ? t('diff.title') : (conflictMode ? `⚠ ${short}` : (bugId === '' ? short : `#${bugId} ${short}`))
        return h('span', { title: file === '' ? t('diff.title') : `${text(t, 'diff.context', { id: bugId === '' ? '' : `#${bugId}` })} ${file}` }, label)
      }
    }

    /** Styles for the conversation view; only host theme tokens carry color. */
    const STYLE = `
.bf-root { position: relative; z-index: 2; display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.5; }
.bf-head { position: sticky; top: 0; z-index: 3; display: flex; flex-direction: column; gap: 8px; padding: 10px 20px 10px 24px; background: var(--dsw-alias-bg-base); border-bottom: 1px solid var(--dsw-alias-border-l1); }
.bf-scroll { position: relative; z-index: 2; flex: 1 1 auto; min-height: 0; overflow: auto; padding: 12px 20px 28px 24px; }
.bf-list { display: flex; flex-direction: column; gap: 10px; width: 100%; }
.bf-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.bf-row--between { justify-content: space-between; }
.bf-row--tight { gap: 8px; }
.bf-import-group { display: inline-flex; align-items: center; gap: 6px; padding: 2px 4px; border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); }
.bf-title { font-size: 15px; font-weight: 600; }
.bf-muted { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.bf-inline-note { margin-left: 2px; }
.bf-code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; padding: 1px 6px; border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.bf-break { word-break: break-all; }
.bf-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 28px; padding: 0 12px; border-radius: var(--dsw-radius-sm, 8px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; }
.bf-btn:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
@media (hover: hover) {
  .bf-btn:hover:not(.bf-btn--disabled) { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
}
.bf-btn--primary { background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary)); border-color: transparent; color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base)); }
@media (hover: hover) {
  .bf-btn--primary:hover:not(.bf-btn--disabled) { background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary)); }
}
.bf-btn--soft { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 38%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); }
@media (hover: hover) {
  .bf-btn--soft:hover:not(.bf-btn--disabled) { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 20%, var(--dsw-alias-bg-layer-2)); }
}
.bf-btn--ghost { border-color: transparent; background: transparent; }
@media (hover: hover) {
  .bf-btn--ghost:hover:not(.bf-btn--disabled) { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
}
.bf-btn--danger { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); color: var(--dsw-alias-state-error-primary); }
@media (hover: hover) {
  .bf-btn--danger:hover:not(.bf-btn--disabled) { background: var(--dsw-alias-interactive-bg-hover-danger, color-mix(in srgb, var(--dsw-alias-state-error-primary) 18%, transparent)); }
}
.bf-btn--danger-solid { background: var(--dsw-alias-state-error-primary); border-color: transparent; color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base)); }
@media (hover: hover) {
  .bf-btn--danger-solid:hover:not(.bf-btn--disabled) { filter: brightness(0.92); }
}
.bf-btn--disabled, .bf-btn:disabled { opacity: .55; cursor: default; }
.bf-toast { align-self: flex-start; padding: 6px 12px; border-radius: var(--dsw-radius-sm, 8px); font-size: 12px; background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); color: var(--dsw-alias-label-primary); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 30%, transparent); }
.bf-banner { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: var(--dsw-radius-md, 10px); font-size: 12px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); }
.bf-banner--warn { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); }
.bf-banner--stale { flex-direction: row; align-items: center; justify-content: space-between; border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.bf-banner--error { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); flex-direction: row; align-items: flex-start; justify-content: space-between; gap: 12px; }
.bf-banner-title { font-weight: 600; }
.bf-banner-text { color: var(--dsw-alias-label-secondary); }
.bf-banner-line { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.bf-banner-files-wrap { display: flex; flex-direction: column; gap: 5px; }
.bf-banner-files { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.bf-banner-files--scroll { max-height: 140px; overflow: auto; padding-right: 4px; }
.bf-file-chip { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; padding: 2px 8px; border-radius: var(--dsw-radius-sm, 6px); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, transparent); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); cursor: pointer; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (hover: hover) { .bf-file-chip:hover { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-brand-primary); } }
.bf-banner-pre { margin: 0; padding: 6px 8px; border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-bg-layer-2); white-space: pre-wrap; word-break: break-word; font-size: 11px; max-height: 160px; overflow: auto; }
.bf-banner-close { border: 0; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 12px; white-space: nowrap; }
.bf-banner-close:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.bf-settings-panel { display: flex; flex-direction: column; gap: 10px; padding: 12px; border-radius: var(--dsw-radius-md, 10px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); max-height: 52vh; overflow: auto; }
.bf-settings-panel--required { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6%, transparent); }
.bf-settings-head { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
.bf-settings-title { font-size: 13px; font-weight: 600; }
.bf-settings-required { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.bf-settings-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 10px 16px; }
.bf-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; min-width: 0; }
.bf-field--wide { grid-column: 1 / -1; }
.bf-field--inline { flex-direction: row; align-items: center; flex-wrap: wrap; gap: 6px; }
.bf-field-label { font-weight: 500; color: var(--dsw-alias-label-primary); }
.bf-field-hint { color: var(--dsw-alias-label-secondary); font-size: 11px; }
.bf-field-preview { color: var(--dsw-alias-label-secondary); font-size: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; word-break: break-all; }
.bf-field-error { color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.bf-check { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dsw-alias-label-primary); cursor: pointer; }
.bf-check--small { color: var(--dsw-alias-label-secondary); }
.bf-number { width: 64px; height: 28px; padding: 0 6px; border-radius: var(--dsw-radius-sm, 8px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; }
.bf-select { height: 28px; padding: 0 8px; border-radius: var(--dsw-radius-sm, 8px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; }
.bf-select--small { max-width: 150px; }
.bf-textarea { width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: var(--dsw-radius-sm, 8px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; font-family: inherit; line-height: 1.5; resize: vertical; }
.bf-search { height: 28px; width: 210px; padding: 0 10px; border-radius: var(--dsw-radius-sm, 8px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; }
.bf-search:focus-visible, .bf-select:focus-visible, .bf-number:focus-visible, .bf-textarea:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.bf-settings-actions { display: flex; gap: 8px; }
.bf-filters { gap: 12px; }
.bf-counts { gap: 6px; }
.bf-count { padding: 2px 8px; border-radius: 999px; border: 1px solid transparent; font-size: 12px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); cursor: pointer; }
.bf-count:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.bf-count--done, .bf-count--merged { color: var(--dsw-alias-label-primary); }
.bf-count--question { color: var(--dsw-alias-label-primary); }
.bf-count--pending, .bf-count--conflict { color: var(--dsw-alias-label-primary); }
.bf-count--failed { color: var(--dsw-alias-label-primary); }
.bf-count--idle { color: var(--dsw-alias-label-primary); }
.bf-progress { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: var(--dsw-radius-md, 10px); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, transparent); border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 20%, transparent); }
.bf-progress-text { font-size: 12px; font-weight: 500; }
.bf-progress-bar { height: 4px; border-radius: 999px; overflow: hidden; background: var(--dsw-alias-bg-layer-2); }
.bf-progress-fill { height: 100%; border-radius: 999px; background: var(--dsw-alias-brand-primary); transition: width .3s ease; }
.bf-progress-hint { font-size: 11px; }
.bf-bug { display: flex; flex-direction: column; gap: 8px; padding: 12px; border-radius: var(--dsw-radius-md, 12px); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-left-width: 4px; }
.bf-bug--compact { padding: 7px 12px; gap: 0; }
.bf-bug-compact-row { flex-wrap: nowrap; gap: 10px; }
.bf-bug-toggle { cursor: pointer; user-select: none; }
.bf-bug-toggle:hover .bf-collapse-icon { color: var(--dsw-alias-label-primary); }
.bf-collapse-icon { font-size: 11px; line-height: 1; color: var(--dsw-alias-label-tertiary); width: 12px; text-align: center; flex: 0 0 auto; }
.bf-collapse-hint { font-size: 11px; }
.bf-bug-compact-main { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; }
.bf-bug-title--compact { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.bf-bug--idle { border-left-color: var(--dsw-alias-border-l2); }
.bf-bug--done { border-left-color: var(--dsw-alias-state-success-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 4%, var(--dsw-alias-bg-layer-1)); }
.bf-bug--applied, .bf-bug--merged { border-left-color: var(--dsw-alias-state-success-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 6%, var(--dsw-alias-bg-layer-1)); }
.bf-bug--question, .bf-bug--conflict, .bf-bug--pending { border-left-color: var(--dsw-alias-state-warn-primary); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 5%, var(--dsw-alias-bg-layer-1)); }
.bf-bug--failed { border-left-color: var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 5%, var(--dsw-alias-bg-layer-1)); }
.bf-bug--running { border-left-color: var(--dsw-alias-brand-primary); animation: bf-pulse 1.6s ease-in-out infinite; }
@keyframes bf-pulse {
  0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--dsw-alias-brand-primary) 0%, transparent); }
  50% { box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent); }
}
.bf-bug-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.bf-bug-titleline { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.bf-bug-id { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; font-weight: 600; padding: 1px 7px; border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-bg-layer-2); }
.bf-bug-actions { flex-shrink: 0; }
.bf-bug-title { margin: 0; font-size: 13px; line-height: 1.55; font-weight: 500; word-break: break-word; }
.bf-bug-meta { display: flex; flex-wrap: wrap; gap: 4px 14px; color: var(--dsw-alias-label-secondary); font-size: 11px; }
.bf-ellipsis { max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bf-bug-summary { font-size: 12px; color: var(--dsw-alias-label-primary); padding: 6px 10px; border-radius: var(--dsw-radius-sm, 8px); background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 65%, transparent); border-left: 3px solid var(--dsw-alias-border-l2); white-space: pre-wrap; word-break: break-word; }
.bf-bug-brief { display: flex; flex-direction: column; gap: 3px; }
.bf-brief-row { line-height: 1.45; }
.bf-question { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: var(--dsw-radius-sm, 8px); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6%, transparent); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 25%, transparent); }
.bf-question-title { font-weight: 600; font-size: 12px; }
.bf-question-body { font-size: 12px; max-height: 220px; overflow: auto; word-break: break-word; }
.bf-guidance { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.bf-thumbs { display: flex; flex-wrap: wrap; gap: 8px; }
.bf-thumb { position: relative; width: 72px; height: 72px; border-radius: var(--dsw-radius-sm, 6px); overflow: hidden; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); }
.bf-thumb-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.bf-thumb-remove { position: absolute; top: 2px; right: 2px; width: 18px; height: 18px; border-radius: 50%; border: 0; background: rgba(0,0,0,0.65); color: #fff; font-size: 12px; line-height: 1; cursor: pointer; display: flex; align-items: center; justify-content: center; }
.bf-bug-note { font-size: 12px; padding: 6px 10px; border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-bg-layer-2); white-space: pre-wrap; word-break: break-word; max-height: 180px; overflow: auto; }
.bf-bug-note--failed { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); }
.bf-bug-note--conflict, .bf-bug-note--pending { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); }
.bf-badge { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 9px; border-radius: 999px; font-size: 12px; font-weight: 600; white-space: nowrap; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); border: 1px solid transparent; }
.bf-badge--running { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent); }
.bf-badge--done { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, transparent); }
.bf-badge--applied, .bf-badge--merged { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 22%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 50%, transparent); }
.bf-badge--question, .bf-badge--conflict, .bf-badge--pending { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 20%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); }
.bf-badge--failed { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent); }
.bf-badge--done .bf-badge-glyph, .bf-badge--applied .bf-badge-glyph, .bf-badge--merged .bf-badge-glyph { color: var(--dsw-alias-state-success-primary); }
.bf-badge--question .bf-badge-glyph, .bf-badge--conflict .bf-badge-glyph, .bf-badge--pending .bf-badge-glyph { color: var(--dsw-alias-state-warn-primary); }
.bf-badge--failed .bf-badge-glyph { color: var(--dsw-alias-state-error-primary); }
.bf-badge--running .bf-badge-glyph { color: var(--dsw-alias-brand-primary); }
.bf-badge-glyph { font-size: 12px; line-height: 1; font-weight: 700; }
.bf-spinner { display: inline-block; width: 10px; height: 10px; border-radius: 50%; border: 1.5px solid currentColor; border-right-color: transparent; animation: bf-spin .9s linear infinite; color: var(--dsw-alias-brand-primary); }
@keyframes bf-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .bf-spinner { animation-duration: 2.4s; } .bf-progress-fill { transition: none; } }
.bf-tag { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: var(--dsw-radius-sm, 5px); font-size: 11px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.bf-tag--danger { color: var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
.bf-tag--success { color: var(--dsw-alias-label-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent); }
.bf-tag--muted { opacity: .65; }
.bf-files { display: flex; flex-direction: column; gap: 5px; }
.bf-files-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.bf-file-list { display: flex; flex-direction: column; gap: 2px; max-height: 240px; overflow: auto; padding: 4px; border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-bg-base); border: 1px solid var(--dsw-alias-border-l1); }
.bf-file { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 26px; padding: 2px 8px; border: 0; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--dsw-alias-label-primary); font-size: 12px; text-align: left; cursor: pointer; }
@media (hover: hover) { .bf-file:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); } }
.bf-file:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: -2px; }
.bf-file:disabled { cursor: default; }
.bf-file-path { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.bf-file-add { color: var(--dsw-alias-state-success-primary); font-size: 11px; font-variant-numeric: tabular-nums; }
.bf-file-del { color: var(--dsw-alias-state-error-primary); font-size: 11px; font-variant-numeric: tabular-nums; }
.bf-detail-toggle { align-self: flex-start; border: 0; background: transparent; color: var(--dsw-alias-brand-primary); font-size: 12px; cursor: pointer; padding: 2px 4px; margin-left: -4px; border-radius: var(--dsw-radius-sm, 4px); }
.bf-detail-toggle:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.bf-detail { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-bg-layer-2); font-size: 12px; }
.bf-detail-row { display: flex; gap: 10px; align-items: flex-start; }
.bf-detail-label { flex: 0 0 84px; color: var(--dsw-alias-label-secondary); }
.bf-detail-value { flex: 1 1 auto; min-width: 0; word-break: break-word; }
.bf-pre { white-space: pre-wrap; word-break: break-word; }
.bf-link { color: var(--dsw-alias-brand-primary); word-break: break-all; }
.bf-empty { display: flex; flex-direction: column; gap: 8px; align-items: center; justify-content: center; min-height: 240px; padding: 24px; text-align: center; }
.bf-empty-title { font-size: 14px; font-weight: 600; }
.bf-empty-detail { max-width: 520px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.bf-empty-path { display: flex; gap: 6px; align-items: center; font-size: 12px; }
.bf-integration { display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border-radius: var(--dsw-radius-md, 10px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); }
.bf-integration--active { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 5%, var(--dsw-alias-bg-layer-1)); }
.bf-integration-title { font-size: 12px; font-weight: 600; }
.bf-integration-hint { font-size: 11px; }
/* This view is a management page, not a chat surface: while it is on screen the
   resident composer seat is hidden and the whole scrollport is handed to the
   view. The markers are the Conversation shell's own stable attributes
   (data-conversation-content, data-conversation-scroll, data-composer-seat,
   data-slot); switching to another View unmounts this component and restores
   the composer. */
[data-conversation-content]:has([data-bugfix-view]) [data-composer-seat] { display: none !important; }
[data-conversation-content]:has([data-bugfix-view]) [data-conversation-scroll] { overflow: hidden; scrollbar-gutter: auto; }
[data-conversation-content]:has([data-bugfix-view]) [data-conversation-scroll] > [data-slot='conversation.session'] { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; overflow: hidden; }
[data-conversation-content]:has([data-bugfix-view]) [data-conversation-scroll] > [data-slot='conversation.session'] > * { display: flex; flex-direction: column; flex: 1 1 0%; min-height: 0; overflow: hidden; }
@media (max-width: 900px) {
  .bf-bug-head { flex-direction: column; align-items: stretch; }
  .bf-bug-actions { justify-content: flex-end; }
  .bf-search { width: 100%; }
}
`

    /** Styles for the right-sidebar comparison tab. */
    const DIFF_STYLE = `
.bf-diff-root { display: flex; flex-direction: column; height: 100%; min-height: 0; font-size: 12px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); }
.bf-diff-head { display: flex; align-items: flex-start; gap: 10px; padding: 8px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.bf-diff-titleblock { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1 1 auto; }
.bf-diff-context { font-size: 11px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bf-diff-title { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bf-diff-stat { margin-left: auto; white-space: nowrap; }
.bf-diff-status { padding: 16px; color: var(--dsw-alias-label-secondary); }
.bf-diff-status--error { color: var(--dsw-alias-state-error-primary); }
.bf-diff-body { flex: 1 1 auto; min-height: 0; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: var(--dsh-code-font-size, 12px); line-height: 1.55; }
.bf-diff-hunk { border-bottom: 1px solid var(--dsw-alias-border-l1); }
.bf-diff-hunk-head { padding: 3px 10px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); font-size: 11px; }
.bf-diff-line { display: grid; grid-template-columns: 44px 44px minmax(0, 1fr); align-items: stretch; }
.bf-diff-no { padding: 0 6px; text-align: right; color: var(--dsw-alias-label-secondary); opacity: .75; user-select: none; font-variant-numeric: tabular-nums; }
.bf-diff-code { padding: 0 10px; white-space: pre-wrap; word-break: break-word; }
.bf-diff-line--add { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); }
.bf-diff-line--del { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
.bf-diff-line--marker { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 18%, transparent); font-weight: 600; }
.bf-diff-line--ctx .bf-diff-code { color: var(--dsw-alias-label-secondary); }
`

    /**
     * Client plugin entry: register dictionaries, styles, the sidebar diff type,
     * and the conversation view. Each registration fails independently so one
     * optional surface cannot take the whole Web client down.
     * @param {object} ctx - plugin context.
     */
    function apply(ctx) {
      const t = ctx.locale.bind(NS)

      /**
       * Register one client capability inside its own effect.
       * @param {string} label - registration label for logs.
       * @param {() => ((() => void) | undefined)} start - registration body.
       */
      const register = (label, start) => {
        try {
          ctx.effect(() => {
            try {
              return start()
            } catch (error) {
              console.error(`[dsh-git-bugfix] ${label} failed`, error)
              return undefined
            }
          }, label)
        } catch (error) {
          console.error(`[dsh-git-bugfix] ${label} failed`, error)
        }
      }

      register('dsh-git-bugfix: dictionaries', () => ctx.locale.register(NS, { zh, en }))

      register('dsh-git-bugfix: styles', () => {
        if (typeof document === 'undefined' || typeof document.createElement !== 'function') return undefined
        if (document.head === null || document.head === undefined) return undefined
        const style = document.createElement('style')
        style.textContent = STYLE
        document.head.appendChild(style)
        return () => style.remove()
      })

      register('dsh-git-bugfix: diff type', () => ctx.sidebarRightTabs.register(diffDefinition(t)))

      register('dsh-git-bugfix: diff body', () =>
        ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab', key: DIFF_ID, locale: NS }, createDiffView(t)),
        ),
      )

      register('dsh-git-bugfix: diff title', () =>
        ctx.slots.inject('sidebar.right.pane.tab.title', () =>
          ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: DIFF_ID }, createDiffTitle(t)),
        ),
      )

      register('dsh-git-bugfix: view', () =>
        ctx.slots.inject('conversation.view', () =>
          ctx.slots.register({
            name: 'conversation.view',
            id: VIEW_ID,
            order: 1000,
            label: () => t('view.label'),
            locale: NS,
          }, createView(t, ctx)),
        ),
      )
    }

    return {
      inject: ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight'],
      apply,
    }
  },
})
