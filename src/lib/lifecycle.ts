import { branchHead, git, headSha, listWorktrees } from './git.js'
import type { RepoRecord } from './types.js'

const managedName = /^bugfix\/(?:[a-z0-9-]+-[0-9a-f]{6}|\d{8}-\d{6}(?:-\d+)?)$/

export function rememberTip(record: RepoRecord, branch: string, sha: string): void {
  if (!managedName.test(branch) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) {
    throw new Error('无法确认插件分支或提交')
  }
  record.ownedBranches ??= {}
  record.ownedBranches[branch] = sha
}

export async function checkTip(record: RepoRecord, branch: string, dir: string): Promise<string> {
  const head = await headSha(dir)
  // Pre-0.4.1 state only tracked integration tips via applied defects.
  if (!record.ownedBranches?.[branch] && branch === record.integration?.branch &&
      (head === record.integration.baseSha || record.bugs.some(b => b.fix.status === 'applied' && b.fix.appliedCommitSha === head))) {
    rememberTip(record, branch, head)
  }
  if (!head || head !== record.ownedBranches?.[branch]) throw new Error('工作区分支提交已变更，已保留现场，请检查 Git 状态')
  return head
}

export async function deleteOwnedBranch(record: RepoRecord, branch: string): Promise<{ ok: true }> {
  if (!managedName.test(branch)) throw new Error('无法确认分支归属，跳过删除')
  const head = await branchHead(record.root, branch)
  if (!head) {
    if (record.ownedBranches) delete record.ownedBranches[branch]
    return { ok: true }
  }
  const sha = record.ownedBranches?.[branch]
  if (!sha) throw new Error('无法确认分支归属，跳过删除')
  if ((await listWorktrees(record.root)).some(w => w.branch === branch)) throw new Error('分支仍在工作区中使用')
  if (head.sha !== sha) throw new Error('分支已被修改，跳过删除')
  // Compare-and-delete so a commit added between inspection and removal is preserved.
  const result = await git({ cwd: record.root, args: ['update-ref', '-d', 'refs/heads/' + branch, sha] })
  if (result.code !== 0) throw new Error(result.stderr || '删除分支失败')
  delete record.ownedBranches![branch]
  return { ok: true }
}
