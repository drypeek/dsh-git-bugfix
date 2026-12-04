/**
 * Local repository skill discovery for the defect fixer.
 *
 * Repositories may carry a bug-fix workflow skill under
 * `.agents/skills/<name>/SKILL.md` (the same roots the Harness skill provider
 * scans). The fixer lists what the repository offers, preselects the entry that
 * looks like a bug-fix workflow, and injects the chosen skill body into each
 * fix prompt so every fix agent follows the repository's own process.
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'

/** Root-relative directories scanned for local skills, in priority order. */
const SKILL_ROOTS = [
  { relative: path.join('.agents', 'skills'), source: 'project-agents' },
  { relative: path.join('.dsh', 'skills'), source: 'project-dsh' },
]

/** Words that identify a bug-fix workflow skill, strongest first. */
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

/**
 * Parse the YAML frontmatter keys this plugin cares about.
 * @param {string} text - skill file text.
 * @returns {{ name: string, description: string, whenToUse: string, body: string }} parsed fields.
 */
export function parseSkillDocument(text) {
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

/**
 * Score how likely a skill is the repository's bug-fix workflow.
 * @param {{ name: string, description: string, whenToUse: string }} skill - skill metadata.
 * @returns {number} score; 0 means no signal.
 */
function bugfixScore(skill) {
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

/**
 * Read one skill candidate from a directory bundle or a flat file.
 * @param {string} file - absolute `SKILL.md` or flat `.md` path.
 * @param {string} source - discovery root label.
 * @returns {Promise<null | { name: string, description: string, whenToUse: string, path: string, source: string, score: number }>}
 *   the skill metadata, or null when unreadable or unnamed.
 */
async function readSkill(file, source) {
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size > 512 * 1024) return null
    const text = await readFile(file, 'utf8')
    const parsed = parseSkillDocument(text)
    const fallbackName = path.basename(path.dirname(file)) === path.basename(file)
      ? ''
      : path.basename(path.dirname(file))
    const name = parsed.name !== '' ? parsed.name : (path.extname(file).toLowerCase() === '.md' ? path.basename(file, path.extname(file)) : fallbackName)
    if (name === '') return null
    const skill = {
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

/**
 * List the local skills a repository offers.
 * @param {string} root - repository root.
 * @returns {Promise<Array<{ name: string, description: string, whenToUse: string, path: string, source: string, score: number }>>}
 *   discovered skills ordered by fix relevance then name.
 */
export async function scanRepoSkills(root) {
  const found = []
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
  const seen = new Set()
  return found
    .filter(skill => skill !== null && skill !== undefined)
    .filter(skill => {
      if (seen.has(skill.name)) return false
      seen.add(skill.name)
      return true
    })
    .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name, 'en'))
}

/**
 * Read a selected skill's instruction body, bounded for prompt injection.
 * @param {string} root - repository root.
 * @param {string} file - absolute skill file path recorded by `scanRepoSkills`.
 * @param {number} [maxBytes] - byte cap for the injected body.
 * @returns {Promise<null | { name: string, description: string, path: string, body: string, truncated: boolean }>}
 *   the skill content, or null when the path is outside the repository or unreadable.
 */
export async function readSkillBody(root, file, maxBytes = 48 * 1024) {
  const relative = path.relative(path.resolve(root), path.resolve(file))
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null
  try {
    const text = await readFile(file, 'utf8')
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
