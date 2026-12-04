import assert from "node:assert/strict"
import test from "node:test"
import {
  BAR_WIDTH,
  HISTORY_MS,
  WIDTH,
  activityLevels,
  beginStep,
  createSession,
  endStep,
  frameLines,
  paint,
  record,
  snapshot,
} from "./meter.ts"

test("fractional bytes add up to a token rate", () => {
  const session = createSession()
  record(session, "decode", "abcd", 1000)
  record(session, "think", "abcdefgh", 1200)
  const snap = snapshot([session], 1500)
  assert.ok(snap.byKind.decode > 0)
  assert.ok(snap.byKind.think > snap.byKind.decode)
  assert.equal(snap.hot.decode, true)
  assert.equal(snap.hot.tool, false)
  assert.equal(snap.live, true)
})

test("the title is a neon rainbow that shifts across the letters", () => {
  const snap = snapshot([createSession()], 0)
  const letters = (phase: number) => paint(snap, phase)[0].filter((run) => run.title)
  const first = letters(0)
  const next = letters(1)
  assert.equal(first.map((run) => run.text).join(""), "NEURON")
  assert.equal(new Set(first.map((run) => run.fg)).size, 6)
  assert.equal(next[0]?.fg, first[1]?.fg)
  assert.equal(letters(6)[0]?.fg, first[0]?.fg)
})

test("a live title rate wiggles a snake and a settled rate does not", () => {
  const session = createSession()
  record(session, "think", "x".repeat(80), 5000)
  const snap = snapshot([session], 5200)
  const marks = [0, 2, 4].map((phase) => frameLines(snap, phase)[0])
  for (const line of marks) assert.equal([...line].length, WIDTH)
  assert.equal(new Set(marks).size, 3)
  assert.match(marks[0], /^NEURON\s+_\/\\_ /)
  assert.match(marks[1], /^NEURON\s+\/\\_\/ /)
  assert.match(marks[2], /^NEURON\s+\\_\/\\ /)
  assert.match(marks[0], /tok\/s$/)

  const quiet = createSession()
  beginStep(quiet, 1000)
  record(quiet, "decode", "abcdefgh", 1100)
  endStep(quiet, { output: 40, reasoning: 10 }, 2100)
  const settled = frameLines(snapshot([quiet], 9000), 4)[0]
  assert.equal([...settled].length, WIDTH)
  assert.match(settled, /^NEURON\s+50\.0 tok\/s$/)
})

test("a finished step keeps the provider rate after the stream goes quiet", () => {
  const session = createSession()
  beginStep(session, 1000)
  record(session, "decode", "abcdefgh", 1100)
  endStep(session, { output: 40, reasoning: 10 }, 2100)
  const snap = snapshot([session], 9000)
  assert.equal(snap.live, false)
  assert.equal(snap.exact?.rate, 50)
  assert.equal(snap.rate, 0)
})

function spread(lines: string[]): number {
  let max = 0
  for (let row = 0; row < lines.length; row++) {
    const chars = [...lines[row]]
    for (let col = 0; col < chars.length; col++) {
      if (chars[col] === " " || chars[col] === "│") continue
      max = Math.max(max, Math.abs(row - 2) + Math.abs(col - 4))
    }
  }
  return max
}

test("the soma is a rotating sphere point cloud inside a fixed border", () => {
  const session = createSession()
  record(session, "think", "x".repeat(80), 5000)
  const snap = snapshot([session], 5200)
  const cloud = (phase: number) => {
    const lines = frameLines(snap, phase)
    const top = lines.findIndex((line) => line.includes("╭─────────╮"))
    return lines.slice(top + 1, top + 6).map((line) => line.slice(9, 18))
  }
  const border = (phase: number) => frameLines(snap, phase).findIndex((line) => line.includes("╭─────────╮"))
  const first = cloud(0).join("\n")
  const later = cloud(5).join("\n")
  assert.equal(border(0), border(5))
  assert.equal(border(0), border(12))
  assert.notEqual(first, later)
  assert.match(first, /[*˚·]/)
  assert.match(later, /[*˚·]/)
  assert.ok(spread(cloud(20)) > spread(cloud(41)))
  assert.equal(spread(cloud(41)), 0)
  for (const line of cloud(0)) assert.equal([...line].length, 9)
  const glow = paint(snap, 2).flat().find((run) => run.fg === "#ffb3ff")
  assert.ok(glow)
})

test("the neuron frame stays one terminal column wide and the spark moves", () => {
  const session = createSession()
  record(session, "think", "x".repeat(80), 5000)
  const snap = snapshot([session], 5200)
  const first = frameLines(snap, 0)
  const later = frameLines(snap, 3)
  for (const line of first) assert.equal([...line].length, WIDTH)
  assert.notEqual(first.join("\n"), later.join("\n"))
  const thinkRuns = paint(snap, 0).flat().filter((run) => run.role === "think")
  assert.ok(thinkRuns.length > 0)
})

test("the four bars keep the last five minutes and scroll with the clock", () => {
  const now = 2_000_000
  const slice = HISTORY_MS / BAR_WIDTH
  const session = createSession()
  const burstStart = now - slice * 3
  for (let time = burstStart; time <= burstStart + slice; time += 400) {
    record(session, "think", "abcd", time)
  }
  record(session, "tool", "abcd", now - 200)
  record(session, "decode", "abcd", now - HISTORY_MS - 5_000)

  const levels = activityLevels([session], now)
  assert.equal(levels.think.length, BAR_WIDTH)
  assert.ok(levels.think.at(-1) === 0)
  assert.ok(levels.think.some((level) => level > 0))
  assert.equal(levels.tool.at(-1)! > 0, true)
  assert.ok(levels.tool.slice(0, -1).every((level) => level === 0))
  assert.ok(levels.decode.every((level) => level === 0))
  assert.ok(levels.compact.every((level) => level === 0))

  const later = activityLevels([session], now + slice)
  const firstLit = levels.think.findIndex((level) => level > 0)
  const shifted = later.think.findIndex((level) => level > 0)
  assert.equal(shifted, firstLit - 1)

  const lines = frameLines(snapshot([session], now), 0)
  const bars = lines.slice(-7)
  assert.equal(bars.length, 7)
  for (const line of bars) assert.equal([...line].length, WIDTH)
  assert.match(bars[0], /^input /)
  assert.match(bars[1], /^cache /)
  assert.match(bars[2], /^think /)
  assert.match(bars[3], /^decode /)
  assert.match(bars[4], /^tool /)
  assert.match(bars[5], /^compact /)
  assert.ok(bars[6].includes("-5m"))
  assert.ok(bars[6].trimEnd().endsWith("now"))
  assert.match(lines[0], /^NEURON\s+/)
  assert.equal(lines[1], "─".repeat(WIDTH))
  assert.match(bars[0], /—$/)
})

test("prompt read stays open until the first token, and cache read reuses that stretch", () => {
  const start = 1_000_000
  const session = createSession()
  beginStep(session, start)
  const waiting = snapshot([session], start + 12_000)
  assert.equal(waiting.hot.input, true)
  assert.ok(waiting.levels.input.some((level) => level > 0))
  assert.ok(waiting.levels.cache.every((level) => level === 0))

  record(session, "decode", "abcdefgh", start + 12_000)
  const answering = snapshot([session], start + 40_000)
  assert.equal(answering.hot.input, false)
  assert.ok(answering.levels.input.some((level) => level > 0))

  endStep(session, { output: 20, reasoning: 0, input: 500, cache: { read: 400, write: 10 } }, start + 13_000)
  const done = snapshot([session], start + 13_100)
  assert.ok(done.byKind.input > 0)
  assert.ok(done.byKind.cache > 0)
  assert.ok(done.levels.cache.some((level) => level > 0))
  const frame = frameLines(done, 0)
  assert.ok(frame.some((line) => line.startsWith("input─") || line.startsWith("input*")))
  assert.ok(frame.some((line) => line.endsWith("cache") || line.endsWith("─cache") || line.includes("cache")))
  for (const line of frame) assert.equal([...line].length, WIDTH)
})
