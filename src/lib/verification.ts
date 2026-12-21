import type { VerificationVerdict } from './types.js'

export function verificationVerdict(text: unknown, checks?: unknown): VerificationVerdict {
  const report = reportVerdict(text)
  if (report === 'fail' || checks === undefined) return report
  if (!Array.isArray(checks)) return 'unknown'
  if (checks.length === 0) return report
  let sawUnknown = false
  for (const check of checks) {
    if (!check || typeof check.command !== 'string' || !check.command.trim() || !Number.isSafeInteger(check.exitCode)) {
      sawUnknown = true
      continue
    }
    if (check.exitCode !== 0 || (typeof check.failed === 'number' && check.failed > 0)) return 'fail'
    const counts = [check.passed, check.failed, check.skipped].filter(n => n !== undefined)
    if (
      counts.some(n => !Number.isSafeInteger(n) || n < 0)
      || check.passed === 0
      || ((check.failed !== undefined || check.skipped !== undefined) && !(typeof check.passed === 'number' && check.passed > 0))
    ) {
      sawUnknown = true
      continue
    }
  }
  if (sawUnknown) return 'unknown'
  if (report === 'unknown') return 'pass'
  // Structured evidence can veto a success but cannot override a missing or negative report.
  return report
}

function reportVerdict(text: unknown): VerificationVerdict {
  const value = String(text ?? '').trim()
  if (value === '' || /^(未验证|无|not\s+run|not\s+tested|n\/a)$/i.test(value)) return 'none'

  const lower = value.toLowerCase()
  // Strip zero counters as complete tokens so "0 errors" never matches
  // "10 errors". A zero-pass report remains below and is treated as unknown.
  const report = lower
    .replace(/(?:没有|无|未发现|未检测到)\s*(?:任何)?\s*(?:错误|失败|报错)/g, '')
    .replace(/\b(?:no|without)\s+(?:errors?|failures?)\b/g, '')
    .replace(/(?<!\d)0\s*(?:[个条项]\s*)?(?:(?:tests?|cases?|cs|compile|编译|测试)\s*)?(?:errors?\b|fail(?:ed|ures?)?\b|错误|失败)/g, '')
    .replace(/\b(?:errors?|fail(?:ed|ures?)?)\s*(?:[:=：]\s*|\s+)0(?![\d.])/g, '')
    .replace(/(?:错误|失败)(?:数|数量|个数|条数)?\s*[:=：]?\s*0(?![\d.])/g, '')

  if (/(?:退出码|exit(?:\s+code)?)\s*[:=：]?\s*-?[1-9]\d*/.test(report)) return 'fail'
  if (/失败|未通过|没有通过|不通过|未能通过|未成功|没有成功|不成功|报错|错误|\b(?:fail(?:ed|ures?)?|errors?|unsuccessful|not\s+(?:ok|passed|successful))\b/.test(report)) return 'fail'
  if (/未验证|未执行|未运行|\bnot\s+(?:run|tested|verified)\b/.test(report)) return 'unknown'
  // "0 passed", "Tests passed: 0", and skip-only runs do not demonstrate a
  // successful verification, even though they contain the word "passed".
  if (/(?:\b0\s*(?:(?:tests?|cases?)\s*)?passed\b|\btests?\s+passed\s*[:=：]\s*0(?!\d)|\b(?:pass(?:ed)?|success(?:ful)?)\s*[:=：]\s*0(?!\d)|(?:通过|成功)\s*[:=：]?\s*0(?![\d.])|(?<!\d)0\s*(?:个\s*)?(?:通过|成功))/.test(report)) return 'unknown'
  if (/通过|成功|\b(?:passed|passing|successful|success|ok)\b|\bpass\s+[1-9]\d*\b/.test(report)) return 'pass'
  if (/(?:退出码|exit(?:\s+code)?)\s*[:=：]?\s*0(?!\d)/.test(report)) return 'pass'
  return 'unknown'
}
