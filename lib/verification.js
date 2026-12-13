/**
 * Classify the free-form verification report returned by a fix agent.
 *
 * A report is considered successful only when it contains a positive success
 * signal and no failure signal. Explicit failures take precedence over words
 * such as "passed" in the same report.
 *
 * @param {unknown} text - the child's verification text.
 * @returns {'pass' | 'fail' | 'none' | 'unknown'} the verdict.
 */
export function verificationVerdict(text) {
  const value = String(text ?? '').trim()
  if (value === '' || /^(未验证|无|not\s+run|not\s+tested|n\/a)$/i.test(value)) return 'none'

  // Strip zero counters as complete tokens. A zero must never match the tail of 10.
  const report = value.toLowerCase()
    .replace(/(?:没有|无|未发现|未检测到)\s*(?:任何)?\s*(?:错误|失败|报错)/g, '')
    .replace(/\b(?:no|without)\s+(?:errors?|failures?)\b/g, '')
    .replace(/(?<!\d)0\s*(?:个\s*)?(?:(?:tests?|cases?|测试)\s*)?(?:errors?\b|failed\b|failures?\b|错误|失败)/g, '')
    .replace(/(?:\berrors?|\bfailed|\bfailures?|错误|失败)\s*[:=：]\s*0(?!\d)/g, '')

  if (/失败|未通过|不通过|未能通过|未成功|不成功|报错|错误|\b(?:fail(?:ed|ures?)?|errors?|unsuccessful|not\s+(?:ok|passed|successful))\b/.test(report)) return 'fail'
  if (/未验证|未执行|未运行|\bnot\s+(?:run|tested|verified)\b/.test(report)) return 'unknown'
  if (/通过|成功|\b(?:passed|passing|successful|success|ok)\b/.test(report)) return 'pass'
  return 'unknown'
}
