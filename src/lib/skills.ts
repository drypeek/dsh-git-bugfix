import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { RepoSkillInfo } from './types.js'

const SKILL_ROOTS = [
  { relative: path.join('.agents', 'skills'), source: 'project-agents' },
  { relative: path.join('.dsh', 'skills'), source: 'project-dsh' },
] as const

const BUGFIX_HINTS = [
  /bugfix/i,
  /bug[-_ ]?fix/i,
  /bug修复/i,
  /缺陷修复/,
  /defect/i,
  /bug/i,
  /修复/,
  /缺陷/,
  /fix/i,
]

export interface ParsedSkillDocument {
  name: string
  description: string
  whenToUse: string
  body: string
}

export interface SkillBodyResult {
  name: string
  description: string
  path: string
  body: string
  truncated: boolean
}

export function parseSkillDocument(text: string): ParsedSkillDocument {
  const normalized = text.replace(/^\uFEFF/, '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(normalized)
  const fields = { name: '', description: '', whenToUse: '' }
  let body = normalized
  if (match !== null) {
    body = normalized.slice(match[0].length)
    for (const line of match[1].split(/\r?\n/)) {
      const pair = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line)
      if (pair === null) continue
      const key = pair[1]
      let value = pair[2].trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1)
      }
      if (key === 'name') fields.name = value
      else if (key === 'description') fields.description = value
      else if (key === 'whenToUse' || key === 'when_to_use') fields.whenToUse = value
    }
  }
  return { ...fields, body: body.trim() }
}

function bugfixScore(skill: Pick<RepoSkillInfo, 'name' | 'description' | 'whenToUse'>): number {
  const haystack = `${skill.name}\n${skill.description}\n${skill.whenToUse}`
  let score = 0
  for (let index = 0; index < BUGFIX_HINTS.length; index += 1) {
    if (BUGFIX_HINTS[index].test(haystack)) {
      score += BUGFIX_HINTS.length - index
      break
    }
  }
  if (/workflow/i.test(haystack)) score += 1
  return score
}

async function readSkill(file: string, source: string): Promise<RepoSkillInfo | null> {
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size > 512 * 1024) return null
    const text = await readFile(file, 'utf8')
    const parsed = parseSkillDocument(text)
    const dirName = path.basename(path.dirname(file))
    const base = path.basename(file, path.extname(file))
    const fallbackName = base.toUpperCase() === 'SKILL' && dirName !== '' ? dirName : base
    const name = parsed.name !== '' ? parsed.name : fallbackName
    if (name === '') return null
    const skill: RepoSkillInfo = {
      name,
      description: parsed.description,
      whenToUse: parsed.whenToUse,
      path: file,
      source,
      score: 0,
    }
    skill.score = bugfixScore(skill)
    return skill
  } catch {
    return null
  }
}

export async function scanRepoSkills(root: string): Promise<RepoSkillInfo[]> {
  const found: Array<RepoSkillInfo | null> = []
  for (const rootDefinition of SKILL_ROOTS) {
    const directory = path.join(root, rootDefinition.relative)
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name, 'en'))) {
      if (entry.isDirectory()) {
        found.push(await readSkill(path.join(directory, entry.name, 'SKILL.md'), rootDefinition.source))
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        found.push(await readSkill(path.join(directory, entry.name), rootDefinition.source))
      }
    }
  }
  const seen = new Set<string>()
  return found
    .filter((skill): skill is RepoSkillInfo => skill !== null && skill !== undefined)
    .filter(skill => {
      if (seen.has(skill.name)) return false
      seen.add(skill.name)
      return true
    })
    .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name, 'en'))
}

export async function readSkillBody(root: string, file: string, maxBytes = 48 * 1024): Promise<SkillBodyResult | null> {
  const resolvedRoot = path.resolve(root)
  const resolvedFile = path.resolve(file)
  const relative = path.relative(resolvedRoot, resolvedFile)
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null
  try {
    const [canonicalRoot, canonicalFile] = await Promise.all([realpath(resolvedRoot), realpath(resolvedFile)])
    const canonicalRelative = path.relative(canonicalRoot, canonicalFile)
    if (canonicalRelative === '..' || canonicalRelative.startsWith('..' + path.sep) || path.isAbsolute(canonicalRelative)) return null
    const info = await stat(canonicalFile)
    if (!info.isFile() || info.size > 512 * 1024) return null
    const text = await readFile(canonicalFile, 'utf8')
    const parsed = parseSkillDocument(text)
    const bytes = Buffer.byteLength(parsed.body, 'utf8')
    const body = bytes > maxBytes ? `${parsed.body.slice(0, maxBytes)}\n\n（skill 内容过长，已截断）` : parsed.body
    return {
      name: parsed.name,
      description: parsed.description,
      path: file,
      body,
      truncated: bytes > maxBytes,
    }
  } catch {
    return null
  }
}
