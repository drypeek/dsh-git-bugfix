// Windows Excel exports Chinese CSVs in GB18030; fall back from UTF-8 on replacement chars.
export function decodeCsvText(buffer: Buffer): string {
  let text = buffer.toString('utf8')
  if (text.includes('\uFFFD')) {
    try {
      text = new TextDecoder('gb18030').decode(buffer)
    } catch {
      // Keep UTF-8 text if gb18030 is unavailable.
    }
  }
  return text.replace(/^\uFEFF/, '')
}

export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]
    if (inQuotes) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          cell += '"'
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[index + 1] === '\n') index += 1
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}
