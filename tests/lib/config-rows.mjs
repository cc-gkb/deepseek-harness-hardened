// Minimal, dependency-free reader for DSH Cordis patch/config YAML rows.
//
// It understands exactly what the privacy checks need: list items that start
// with `- id: <id>` (at any indentation) and the scalar keys directly inside
// them (`disabled:`, `name:`), plus the plugin-manager `fallbackRegistries`
// value. It is not a general YAML parser; tests/telemetry-off-check.sh and
// scripts/smoke.sh only feed it files this repository controls or
// `dsh --dump-config` output.
export function rowsOf(text) {
  const lines = text.split(/\r?\n/)
  const rows = []
  for (let i = 0; i < lines.length; i++) {
    const match = /^(\s*)- id: ['"]?([^'"\s#]+)['"]?\s*$/.exec(lines[i])
    if (!match) continue
    const indent = match[1].length
    const body = []
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j]
      if (line.trim() === '' || /^\s*#/.test(line)) continue
      const lineIndent = line.length - line.trimStart().length
      if (lineIndent <= indent) break
      body.push(line)
    }
    const field = key => {
      const direct = body.find(line => line.length - line.trimStart().length === indent + 2 && line.trimStart().startsWith(`${key}:`))
      return direct === undefined ? undefined : direct.trimStart().slice(key.length + 1).trim()
    }
    rows.push({ id: match[2], disabled: field('disabled'), name: field('name'), body: body.join('\n') })
  }
  return rows
}

export function lastRow(rows, id) {
  const matching = rows.filter(row => row.id === id)
  return matching.length === 0 ? undefined : matching[matching.length - 1]
}
