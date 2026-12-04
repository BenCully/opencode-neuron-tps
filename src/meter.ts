// Live tokens per second, estimated from streamed text, plus the neuron frame.

export const KINDS = ["input", "cache", "think", "decode", "tool", "compact"] as const
export type Kind = (typeof KINDS)[number]

export const WIDTH = 27
export const WINDOW_MS = 2000
export const MIN_SPAN_MS = 400
export const HOT_MS = 800
export const EXACT_MIN_MS = 250
export const HISTORY_MS = 5 * 60 * 1000
export const SPAN_JOIN_MS = 1000
const LABEL_WIDTH = 7
const RATE_WIDTH = 5
const BAR_LABEL = LABEL_WIDTH + 1
export const BAR_WIDTH = WIDTH - BAR_LABEL - 1 - RATE_WIDTH

const encoder = new TextEncoder()

export type Sample = { t: number; kind: Kind; tokens: number }

export type Span = { kind: Kind; start: number; end: number; open?: boolean }

type Prefill = { start: number; end?: number; noted: boolean }

type CountRate = { at: number; rate: number }

export type Exact = {
  at: number
  rate: number
  output: number
  reasoning: number
}

export type Session = {
  samples: Sample[]
  spans: Span[]
  lastDeltaAt: number
  lastKindAt: Partial<Record<Kind, number>>
  stepStartedAt?: number
  stepFirstDeltaAt?: number
  prefill?: Prefill
  inputRate?: CountRate
  cacheRate?: CountRate
  exact?: Exact
}

export type Snapshot = {
  live: boolean
  rate: number
  byKind: Record<Kind, number>
  hot: Record<Kind, boolean>
  levels: Record<Kind, number[]>
  exact?: Exact
}

export type Role = Kind | "soma" | "idle" | "rate" | "label"
export type Run = { text: string; role: Role; title?: boolean; fg?: string }

const EMPTY_KIND = Object.fromEntries(KINDS.map((kind) => [kind, 0])) as Record<Kind, number>

export function createSession(): Session {
  return { samples: [], spans: [], lastDeltaAt: 0, lastKindAt: {} }
}

/** Streamed characters are not token ids. Four UTF-8 bytes stand in for one token. */
export function estimateTokens(text: string): number {
  if (!text) return 0
  return encoder.encode(text).length / 4
}

export function record(session: Session, kind: Kind, text: string, now: number): void {
  const tokens = estimateTokens(text)
  if (tokens <= 0) return
  // The first generated token ends the prompt read.
  closeInput(session, now)
  session.samples.push({ t: now, kind, tokens })
  session.lastDeltaAt = now
  session.lastKindAt[kind] = now
  if (session.stepFirstDeltaAt === undefined) session.stepFirstDeltaAt = now
  const cutoff = now - WINDOW_MS
  if (session.samples.length > 40 && session.samples[0].t < cutoff) {
    session.samples = session.samples.filter((sample) => sample.t >= cutoff)
  }
  touchSpan(session, kind, now)
}

export function beginStep(session: Session, started: number | undefined): void {
  const at = started ?? Date.now()
  closeInput(session, at)
  session.stepStartedAt = started
  session.stepFirstDeltaAt = undefined
  session.prefill = { start: at, noted: false }
  session.spans.push({ kind: "input", start: at, end: at, open: true })
  session.lastKindAt.input = at
}

export function endStep(
  session: Session,
  tokens: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } } | undefined,
  now: number,
): void {
  closeInput(session, now)
  noteCache(session, tokens, now)
  const output = numberOrZero(tokens?.output)
  const reasoning = numberOrZero(tokens?.reasoning)
  const total = output + reasoning
  const started = session.stepFirstDeltaAt ?? session.stepStartedAt
  session.stepStartedAt = undefined
  session.stepFirstDeltaAt = undefined
  if (!started || total <= 0) return
  const span = now - started
  if (span < EXACT_MIN_MS) return
  session.exact = { at: now, rate: total / (span / 1000), output, reasoning }
}

export function snapshot(sessions: Session[], now: number): Snapshot {
  const samples = sessions.flatMap((session) => session.samples)
  const byKind = { ...EMPTY_KIND }
  for (const kind of KINDS) byKind[kind] = rateOf(samples, now, kind)
  byKind.input = recentRate(sessions, now, (session) => session.inputRate)
  byKind.cache = recentRate(sessions, now, (session) => session.cacheRate)
  const hot = Object.fromEntries(KINDS.map((kind) => [kind, false])) as Record<Kind, boolean>
  let lastDeltaAt = 0
  let exact: Exact | undefined
  for (const session of sessions) {
    if (session.lastDeltaAt > lastDeltaAt) lastDeltaAt = session.lastDeltaAt
    for (const kind of KINDS) {
      const at = session.lastKindAt[kind]
      if (at !== undefined && now - at < HOT_MS) hot[kind] = true
    }
    if (session.prefill && session.prefill.end === undefined) hot.input = true
    if (session.exact && (!exact || session.exact.at > exact.at)) exact = session.exact
  }
  return {
    live: lastDeltaAt > 0 && now - lastDeltaAt < WINDOW_MS,
    rate: rateOf(samples, now),
    byKind,
    hot,
    levels: activityLevels(sessions, now),
    exact,
  }
}

function rateOf(samples: Sample[], now: number, kind?: Kind): number {
  const cutoff = now - WINDOW_MS
  let tokens = 0
  let oldest = now
  for (const sample of samples) {
    if (sample.t < cutoff) continue
    if (kind && sample.kind !== kind) continue
    tokens += sample.tokens
    if (sample.t < oldest) oldest = sample.t
  }
  if (tokens <= 0) return 0
  const span = Math.max(MIN_SPAN_MS, now - oldest)
  return tokens / (span / 1000)
}

function numberOrZero(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

function recentRate(sessions: Session[], now: number, pick: (session: Session) => CountRate | undefined): number {
  let bestAt = -1
  let best = 0
  for (const session of sessions) {
    const stat = pick(session)
    if (!stat || now - stat.at > WINDOW_MS || stat.at < bestAt) continue
    bestAt = stat.at
    best = stat.rate
  }
  return best
}

/** Stop the open prompt-read span at the first generated token, or at the step end. */
function closeInput(session: Session, now: number): void {
  const prefill = session.prefill
  if (prefill && prefill.end === undefined) prefill.end = Math.max(prefill.start, now)
  for (let index = session.spans.length - 1; index >= 0; index--) {
    const span = session.spans[index]
    if (span.kind !== "input" || !span.open) continue
    span.end = Math.max(span.start, now)
    span.open = false
    session.lastKindAt.input = span.end
    return
  }
}

function noteCache(
  session: Session,
  tokens: { input?: number; cache?: { read?: number; write?: number } } | undefined,
  now: number,
): void {
  const prefill = session.prefill
  if (!prefill || prefill.end === undefined || prefill.noted) return
  prefill.noted = true
  const duration = Math.max(EXACT_MIN_MS, prefill.end - prefill.start)
  const input = numberOrZero(tokens?.input)
  const cacheRead = numberOrZero(tokens?.cache?.read)
  if (input > 0) session.inputRate = { at: now, rate: input / (duration / 1000) }
  if (cacheRead > 0) {
    session.spans.push({ kind: "cache", start: prefill.start, end: Math.max(prefill.end, prefill.start + 1) })
    session.cacheRate = { at: now, rate: cacheRead / (duration / 1000) }
    session.lastKindAt.cache = now
  }
}

function touchSpan(session: Session, kind: Kind, now: number): void {
  let last: Span | undefined
  for (let index = session.spans.length - 1; index >= 0; index--) {
    if (session.spans[index].kind === kind) {
      last = session.spans[index]
      break
    }
  }
  if (last && now >= last.end && now - last.end <= SPAN_JOIN_MS) last.end = now
  else session.spans.push({ kind, start: now, end: now })

  const cutoff = now - HISTORY_MS
  if (session.spans.length > 8 && session.spans[0].end < cutoff) {
    session.spans = session.spans.filter((span) => span.open || span.end >= cutoff)
  }
}

/** One level per column for the last five minutes. The rightmost column is now. */
export function activityLevels(sessions: Session[], now: number): Record<Kind, number[]> {
  const spans = sessions.flatMap((session) => session.spans)
  const slice = HISTORY_MS / BAR_WIDTH
  const levels = {} as Record<Kind, number[]>
  for (const kind of KINDS) {
    levels[kind] = Array.from({ length: BAR_WIDTH }, (_, index) => {
      const from = now - HISTORY_MS + index * slice
      const to = index === BAR_WIDTH - 1 ? now : now - HISTORY_MS + (index + 1) * slice
      return level(coverage(spans, kind, from, to, now))
    })
  }
  return levels
}

function coverage(spans: Span[], kind: Kind, from: number, to: number, now: number): number {
  const width = to - from
  if (width <= 0) return 0
  const pieces: Array<[number, number]> = []
  for (const span of spans) {
    if (span.kind !== kind) continue
    const end = span.open ? Math.max(span.start + 1, now) : span.end <= span.start ? span.start + 1 : span.end
    const lo = Math.max(span.start, from)
    const hi = Math.min(end, to)
    if (hi > lo) pieces.push([lo, hi])
  }
  pieces.sort((left, right) => left[0] - right[0])
  let covered = 0
  let cursor = from
  for (const [lo, hi] of pieces) {
    const start = Math.max(lo, cursor)
    if (hi > start) {
      covered += hi - start
      cursor = hi
    }
  }
  return covered / width
}

function level(fraction: number): number {
  if (fraction <= 0) return 0
  if (fraction < 0.34) return 1
  if (fraction < 0.67) return 2
  return 3
}

type Cell = { ch: string; role: Role; fg?: string; skip?: boolean }

const SOMA_ROW = 3
const SOMA_COL = 8
const SOMA = ["╭─────────╮", "│         │", "│         │", "│         │", "│         │", "│         │", "╰─────────╯"]
export const TICK_MS = 120
const IMPLODE_MS = 5_000
const IMPLODE_TICKS = Math.round(IMPLODE_MS / TICK_MS)
const COLLAPSE_TICKS = 6
const OPEN_TICKS = 6
const CENTER_ROW = 6
const CENTER_COL = 13
const ROW_RADIUS = 2
const COL_RADIUS = 4
const SPHERE_COUNT = 24
/** Unit sphere. x is columns, y is rows, z is depth toward the viewer. */
const SPHERE: Array<[number, number, number]> = Array.from({ length: SPHERE_COUNT }, (_, index) => {
  const y = 1 - (index / (SPHERE_COUNT - 1)) * 2
  const ring = Math.sqrt(1 - y * y)
  const theta = Math.PI * (3 - Math.sqrt(5)) * index
  return [Math.cos(theta) * ring, y, Math.sin(theta) * ring]
})
/** Blown-out shades of the color the old circle used for that stream. */
const FRY: Record<Role, readonly string[]> = {
  think: ["#ff4dff", "#d000ff", "#ffb3ff"],
  decode: ["#39ff14", "#00ff99", "#ccff00"],
  tool: ["#ffe600", "#ff9a00", "#fff6a8"],
  compact: ["#00f0ff", "#4d7cff", "#bfffff"],
  input: ["#4da3ff", "#00d4ff", "#e0ecff"],
  cache: ["#ff2d55", "#ff7a18", "#ffb4b8"],
  soma: ["#ffffff", "#ffe600", "#ff4dff"],
  idle: ["#ffffff"],
  rate: ["#ffffff"],
  label: ["#ffffff"],
}
/** Tip-to-soma cells. Each step is one row and one column at most, and stops against the soma. */
const AXONS: Record<Kind, Array<[number, number]>> = {
  think: [
    [1, 2],
    [2, 3],
    [3, 4],
    [4, 5],
    [5, 6],
    [5, 7],
  ],
  decode: [
    [1, 24],
    [2, 23],
    [3, 22],
    [4, 21],
    [5, 20],
    [5, 19],
  ],
  tool: [
    [11, 2],
    [10, 3],
    [9, 4],
    [8, 5],
    [7, 6],
    [7, 7],
  ],
  compact: [
    [11, 24],
    [10, 23],
    [9, 22],
    [8, 21],
    [7, 20],
    [7, 19],
  ],
  input: [
    [6, 5],
    [6, 6],
    [6, 7],
  ],
  cache: [
    [6, 21],
    [6, 20],
    [6, 19],
  ],
}

const SPARK_OFFSET: Record<Kind, number> = { think: 0, decode: 2, tool: 4, compact: 1, input: 3, cache: 5 }

export function paint(snap: Snapshot, phase: number): Run[][] {
  const grid: Cell[][] = Array.from({ length: 13 }, () =>
    Array.from({ length: WIDTH }, () => ({ ch: " ", role: "idle" as Role })),
  )

  for (const kind of KINDS) drawAxon(grid, kind, snap.hot[kind], phase)
  drawSoma(grid, snap, phase)
  writeLabel(grid, 0, 0, "think", snap.hot.think ? "think" : "label")
  writeLabel(grid, 0, WIDTH - 6, "decode", snap.hot.decode ? "decode" : "label")
  writeLabel(grid, 12, 0, "tool", snap.hot.tool ? "tool" : "label")
  writeLabel(grid, 12, WIDTH - 7, "compact", snap.hot.compact ? "compact" : "label")
  writeLabel(grid, 6, 0, "input", snap.hot.input ? "input" : "label")
  writeLabel(grid, 6, WIDTH - 5, "cache", snap.hot.cache ? "cache" : "label")

  const rows = [titleRow(snap, phase), dividerRow(), ...grid.map(compress)]
  rows.push([{ text: " ".repeat(WIDTH), role: "idle" }])
  for (const kind of KINDS) rows.push(barRow(kind, snap.levels[kind], snap.byKind[kind]))
  rows.push(axisRow())
  return rows
}

export function frameLines(snap: Snapshot, phase: number): string[] {
  return paint(snap, phase).map((row) => row.map((run) => run.text).join(""))
}

function drawAxon(grid: Cell[][], kind: Kind, hot: boolean, phase: number): void {
  const path = AXONS[kind]
  const sparkAt = sparkIndex(path.length, phase, SPARK_OFFSET[kind])
  for (let index = 0; index < path.length; index++) {
    const [row, col] = path[index]
    const from = path[Math.max(0, index - 1)]
    const toward = path[Math.min(path.length - 1, index === 0 ? 1 : index)]
    const glyph = index === sparkAt ? "*" : glyphBetween(index === 0 ? path[0] : from, toward)
    grid[row][col] = { ch: glyph, role: hot ? kind : "idle" }
  }
}

function sparkIndex(length: number, phase: number, offset: number): number {
  const cycle = length + 3
  const at = ((phase + offset) % cycle + cycle) % cycle
  return at < length ? at : -1
}

function glyphBetween(from: [number, number], to: [number, number]): string {
  const down = to[0] - from[0]
  const right = to[1] - from[1]
  if (down === 0) return "─"
  if (right === 0) return "│"
  if (down > 0 && right > 0) return "\\"
  if (down > 0 && right < 0) return "/"
  if (down < 0 && right > 0) return "/"
  return "\\"
}

function drawSoma(grid: Cell[][], snap: Snapshot, phase: number): void {
  const firing = KINDS.filter((kind) => snap.hot[kind]).sort((left, right) => snap.byKind[right] - snap.byKind[left])[0]
  const role: Role = firing ?? "soma"
  for (let row = 0; row < SOMA.length; row++) {
    for (let col = 0; col < SOMA[row].length; col++) {
      grid[SOMA_ROW + row][SOMA_COL + col] = { ch: SOMA[row][col], role }
    }
  }
  const shades = FRY[role]
  const fg = shades[Math.abs(phase) % shades.length] ?? shades[0]
  const scale = cloudScale(phase)
  const turned = SPHERE.map((point) => {
    const [x, y, z] = rotateSphere(point, phase)
    return [x * scale, y * scale, z] as [number, number, number]
  }).sort((left, right) => left[2] - right[2])
  for (const [x, y, z] of turned) {
    const row = CENTER_ROW + Math.round(y * ROW_RADIUS)
    const col = CENTER_COL + Math.round(x * COL_RADIUS)
    if (row < CENTER_ROW - ROW_RADIUS || row > CENTER_ROW + ROW_RADIUS) continue
    if (col < CENTER_COL - COL_RADIUS || col > CENTER_COL + COL_RADIUS) continue
    const ch = z > 0.35 ? "*" : z > -0.15 ? "˚" : "·"
    mark(grid, [row, col], ch, role, fg)
  }
}

/** Full size for most of each 5 seconds, then a rush into the center, then it opens again. */
function cloudScale(phase: number): number {
  const tick = ((phase % IMPLODE_TICKS) + IMPLODE_TICKS) % IMPLODE_TICKS
  if (tick < OPEN_TICKS) return ((tick + 1) / OPEN_TICKS) ** 2
  const start = IMPLODE_TICKS - COLLAPSE_TICKS
  if (tick < start) return 1
  const t = (tick - start + 1) / COLLAPSE_TICKS
  return 1 - t * t
}

/** Spin about the vertical axis, and tip about the horizontal one. */
function rotateSphere(point: [number, number, number], phase: number): [number, number, number] {
  const [x0, y0, z0] = point
  const spin = phase * 0.45
  const tip = phase * 0.18
  const ys = Math.sin(spin)
  const yc = Math.cos(spin)
  const x1 = x0 * yc + z0 * ys
  const z1 = -x0 * ys + z0 * yc
  const ts = Math.sin(tip)
  const tc = Math.cos(tip)
  return [x1, y0 * tc - z1 * ts, y0 * ts + z1 * tc]
}

function mark(grid: Cell[][], at: [number, number], ch: string, role: Role, fg: string): void {
  grid[at[0]][at[1]] = { ch, role, fg }
}

function writeLabel(grid: Cell[][], row: number, col: number, text: string, role: Role): void {
  for (let index = 0; index < text.length && col + index < WIDTH; index++) {
    grid[row][col + index] = { ch: text[index], role }
  }
}

function dividerRow(): Run[] {
  return [{ text: "─".repeat(WIDTH), role: "label" }]
}

/** One wave, shifted. Each pose is four columns, so the digits stay put. */
const SNAKE = ["_/\\_", "/\\_/", "\\_/\\"]
const TITLE = "NEURON"
const NEON = ["#ff2d95", "#ff4d2d", "#ffe600", "#39ff14", "#00f0ff", "#b44dff"]

function titleRow(snap: Snapshot, phase: number): Run[] {
  const value = snap.live && snap.rate > 0 ? snap.rate : snap.exact?.rate
  const estimated = Boolean(snap.live && snap.rate > 0)
  const body = !value || value <= 0 ? "idle" : `${estimated ? estimateMark(phase) : ""}${trimRate(value)} tok/s`
  const gap = WIDTH - TITLE.length - body.length
  const shift = Math.abs(phase) % NEON.length
  const letters: Run[] = [...TITLE].map((letter, index) => ({
    text: letter,
    role: "soma",
    title: true,
    fg: NEON[(index + shift) % NEON.length],
  }))
  return [
    ...letters,
    { text: " ".repeat(Math.max(1, gap)), role: "idle" },
    { text: body, role: estimated ? "rate" : value ? "soma" : "label" },
  ]
}

/** Hold each pose for two ticks of the 120ms clock. */
function estimateMark(phase: number): string {
  return `${SNAKE[Math.floor(Math.abs(phase) / 2) % SNAKE.length]} `
}

const BAR_GLYPH = ["·", "░", "▓", "█"]

function barRow(kind: Kind, levels: number[], rate: number): Run[] {
  const cells: Cell[] = []
  for (const ch of kind.padEnd(LABEL_WIDTH) + " ") cells.push({ ch, role: kind })
  for (const value of levels) cells.push({ ch: BAR_GLYPH[value] ?? "·", role: value > 0 ? kind : "idle" })
  cells.push({ ch: " ", role: "idle" })
  for (const ch of formatRate(rate)) cells.push({ ch, role: rate > 0 ? kind : "label" })
  return compress(cells)
}

function axisRow(): Run[] {
  const scale = "-5m"
  const now = "now"
  const gap = BAR_WIDTH - scale.length - now.length
  return [
    { text: " ".repeat(BAR_LABEL), role: "idle" },
    { text: scale, role: "label" },
    { text: " ".repeat(Math.max(1, gap)), role: "idle" },
    { text: now, role: "label" },
    { text: " ".repeat(1 + RATE_WIDTH), role: "idle" },
  ]
}

function formatRate(value: number): string {
  return trimRate(value).padStart(RATE_WIDTH)
}

function trimRate(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "—"
  if (value >= 100) return value.toFixed(0)
  return value.toFixed(1)
}

function compress(cells: Cell[]): Run[] {
  const runs: Run[] = []
  for (const cell of cells) {
    if (cell.skip) continue
    const last = runs[runs.length - 1]
    if (last && last.role === cell.role && last.fg === cell.fg) last.text += cell.ch
    else runs.push({ text: cell.ch, role: cell.role, fg: cell.fg })
  }
  return runs
}
