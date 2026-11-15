// Minimal Dockerfile reader for the repository checks: instructions with
// line continuations joined, comment lines dropped (also inside a
// continuation, as BuildKit does), heredoc bodies attached to their
// instruction, and the effective ENV/ARG values of every build stage.

export function instructions(text) {
  const lines = text.split(/\r?\n/)
  const result = []
  let i = 0
  while (i < lines.length) {
    let line = lines[i]
    const start = i + 1
    i++
    if (/^\s*#/.test(line) || line.trim() === '') continue
    let joined = ''
    while (true) {
      const continued = /\\\s*$/.test(line)
      joined += continued ? line.replace(/\\\s*$/, '') : line
      if (!continued) break
      // Skip comment and empty lines inside a continuation.
      while (i < lines.length && (/^\s*#/.test(lines[i]) || lines[i].trim() === '')) i++
      if (i >= lines.length) break
      line = lines[i]
      i++
    }
    const match = /^\s*([A-Za-z]+)\s*(.*)$/s.exec(joined)
    if (!match) continue
    const instruction = { keyword: match[1].toUpperCase(), args: match[2].trim(), line: start, heredocs: [] }
    // Heredocs: <<EOF, <<-EOF, <<'EOF', <<"EOF"
    const heredoc = /<<-?(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g
    let h
    while ((h = heredoc.exec(instruction.args)) !== null) {
      const body = []
      while (i < lines.length && lines[i].trim() !== h[2]) body.push(lines[i++])
      i++
      instruction.heredocs.push({ delimiter: h[2], body: body.join('\n') })
    }
    result.push(instruction)
  }
  return result
}

// Split ENV/ARG/LABEL arguments into [key, value] pairs. Supports
// `KEY=value KEY2="quoted value"` and the legacy `ENV KEY value` form.
export function pairs(args, { legacy = true } = {}) {
  const out = []
  const trimmed = args.trim()
  if (legacy && /^[A-Za-z_][A-Za-z0-9_.-]*\s+[^=]*$/.test(trimmed) && !/^[A-Za-z_][A-Za-z0-9_.-]*=/.test(trimmed)) {
    const [, key, value] = /^(\S+)\s+(.*)$/s.exec(trimmed)
    out.push([key, unquote(value.trim())])
    return out
  }
  const token = /([A-Za-z_][A-Za-z0-9_.-]*)(?:=("(?:[^"\\]|\\.)*"|'[^']*'|(?:[^\s\\]|\\.)*))?/gy
  let pos = 0
  while (pos < trimmed.length) {
    while (pos < trimmed.length && /\s/.test(trimmed[pos])) pos++
    if (pos >= trimmed.length) break
    token.lastIndex = pos
    const m = token.exec(trimmed)
    if (!m) throw new Error(`cannot parse "${trimmed}"`)
    out.push([m[1], m[2] === undefined ? undefined : unquote(m[2])])
    pos = token.lastIndex
  }
  return out
}

function unquote(value) {
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) return value.slice(1, -1).replace(/\\(.)/g, '$1')
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) return value.slice(1, -1)
  return value.replace(/\\(.)/g, '$1')
}

// ${VAR}, $VAR, ${VAR:-default}, ${VAR-default}, ${VAR:+alt}
export function substitute(value, vars) {
  if (value === undefined) return undefined
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-+])([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_m, name, op, word, bare) => {
    const key = name ?? bare
    const current = vars[key]
    if (op === ':-') return current === undefined || current === '' ? substitute(word, vars) : current
    if (op === '-') return current === undefined ? substitute(word, vars) : current
    if (op === ':+') return current === undefined || current === '' ? '' : substitute(word, vars)
    if (op === '+') return current === undefined ? '' : substitute(word, vars)
    return current ?? ''
  })
}

// Build stages: { name, from (raw), image (substituted), index, instructions }
export function stages(text) {
  const all = instructions(text)
  const globalArgs = {}
  const result = []
  for (const instruction of all) {
    if (instruction.keyword === 'FROM') {
      const parts = instruction.args.split(/\s+/).filter(part => !part.startsWith('--'))
      const raw = parts[0]
      const name = parts[1]?.toUpperCase() === 'AS' ? parts[2] : undefined
      result.push({ name, raw, image: substitute(raw, globalArgs), index: result.length, line: instruction.line, instructions: [] })
      continue
    }
    if (result.length === 0) {
      if (instruction.keyword === 'ARG') for (const [key, value] of pairs(instruction.args, { legacy: false })) globalArgs[key] = value
      continue
    }
    result.at(-1).instructions.push(instruction)
  }
  return { globalArgs, stages: result }
}

// Effective environment per stage: inherited ENV from a named earlier stage
// (or from baseEnvFor(stage) for an external image), then this stage's ARG
// defaults and ENV values in order; the last assignment wins. Values are
// substituted with the ARG/ENV values in scope.
export function stageEnvironments(text, baseEnvFor = () => ({})) {
  const { globalArgs, stages: list } = stages(text)
  const byName = new Map()
  const out = []
  for (const stage of list) {
    const parent = byName.get(stage.raw)
    const env = parent ? { ...parent.env } : { ...(baseEnvFor(stage) ?? {}) }
    const args = {}
    for (const instruction of stage.instructions) {
      if (instruction.keyword === 'ARG') {
        for (const [key, value] of pairs(instruction.args, { legacy: false })) {
          args[key] = value !== undefined ? substitute(value, { ...globalArgs, ...args, ...env }) : globalArgs[key]
        }
      } else if (instruction.keyword === 'ENV') {
        for (const [key, value] of pairs(instruction.args)) env[key] = substitute(value, { ...args, ...env })
      }
    }
    const entry = { ...stage, env, args }
    out.push(entry)
    if (stage.name) byName.set(stage.name, entry)
  }
  return out
}
