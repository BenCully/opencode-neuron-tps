import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { DatabaseSync } from "node:sqlite"
import { EQUIV_HEADER, GROK, OPUS, SINCE_HEADER, SOL, dayStartMs, equivLines, priceDay, priceUsage, unreadLines, type Usage } from "./cost.ts"
import { WIDTH } from "./meter.ts"
import { compactionLine, countCompactions, opencodeDatabasePath, readStatsSince, readUsages, usageHeader, usageSinceMs } from "./usage.ts"

const ZERO: Usage = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }

test("list prices bill each token kind, and reasoning as output", () => {
  const perMillion = (card: typeof SOL, kind: keyof Usage) => priceUsage(card, { ...ZERO, [kind]: 1_000 }) * 1_000
  assert.equal(perMillion(SOL, "input"), 2)
  assert.equal(perMillion(SOL, "cacheRead"), 0.1)
  assert.equal(perMillion(SOL, "cacheWrite"), 2.5)
  assert.equal(perMillion(SOL, "output"), 10)
  assert.equal(perMillion(SOL, "reasoning"), 10)
  assert.equal(perMillion(OPUS, "input"), 4)
  assert.equal(perMillion(OPUS, "cacheRead"), 0.2)
  assert.equal(perMillion(OPUS, "cacheWrite"), 5)
  assert.equal(perMillion(OPUS, "output"), 20)
  assert.equal(perMillion(OPUS, "reasoning"), 20)
  assert.equal(perMillion(GROK, "input"), 2)
  assert.equal(perMillion(GROK, "cacheRead"), 0.5)
  assert.equal(perMillion(GROK, "cacheWrite"), 2)
  assert.equal(perMillion(GROK, "output"), 6)
  assert.equal(perMillion(GROK, "reasoning"), 6)
  assert.equal(priceUsage(SOL, ZERO), 0)
})

test("a long prompt reprices that step only", () => {
  const solShort: Usage = { ...ZERO, input: 272_000 }
  const solLong: Usage = { ...ZERO, input: 272_001 }
  assert.equal(priceUsage(SOL, solShort), (272_000 * 2) / 1_000_000)
  assert.equal(priceUsage(SOL, solLong), (272_001 * 4) / 1_000_000)

  const grokShort: Usage = { ...ZERO, input: 199_999 }
  const grokLong: Usage = { ...ZERO, cacheRead: 200_000 }
  assert.equal(priceUsage(GROK, grokShort), (199_999 * 2) / 1_000_000)
  assert.equal(priceUsage(GROK, grokLong), (200_000 * 1) / 1_000_000)

  const mixed = priceDay(GROK, [grokShort, grokLong])
  assert.equal(mixed, priceUsage(GROK, grokShort) + priceUsage(GROK, grokLong))
  assert.ok(mixed < priceUsage(GROK, { ...ZERO, input: 199_999 + 200_000 }))
})

function shortSteps(kind: keyof Usage, total: number): Usage[] {
  const steps: Usage[] = []
  let left = total
  while (left > 0) {
    const count = Math.min(100_000, left)
    steps.push({ ...ZERO, [kind]: count })
    left -= count
  }
  return steps
}

test("the equivalent-cost lines name the three models and stay one column wide", () => {
  const steps = [
    ...shortSteps("input", 2_696_743),
    ...shortSteps("output", 242_938),
    ...shortSteps("cacheRead", 49_142_919),
  ]
  const lines = equivLines(steps)
  assert.equal(lines[0].trim(), EQUIV_HEADER)
  assert.match(lines[1], /^Sol 6\.2 max\s+\$12\.74$/)
  assert.match(lines[2], /^Opus 5\.5 max\s+\$25\.47$/)
  assert.match(lines[3], /^Grok 4\.7 xhigh\s+\$31\.42$/)
  for (const line of lines) assert.equal(line.length, WIDTH)
  assert.equal(unreadLines().length, 2)
  for (const line of unreadLines()) assert.equal(line.length, WIDTH)
})

test("the day starts at local midnight", () => {
  const now = new Date(2026, 11, 2, 15, 4, 5, 9).getTime()
  const start = new Date(dayStartMs(now))
  assert.equal(start.getFullYear(), 2026)
  assert.equal(start.getMonth(), 11)
  assert.equal(start.getDate(), 2)
  assert.equal(start.getHours(), 0)
  assert.equal(start.getMinutes(), 0)
  assert.equal(start.getSeconds(), 0)
})

test("today's assistant and compaction rows are the usage, and an older row is not", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "neuron-cost-"))
  const dbPath = path.join(dir, "opencode.db")
  const db = new DatabaseSync(dbPath)
  db.exec(`CREATE TABLE session_message (id TEXT PRIMARY KEY, type TEXT, time_created INTEGER, data TEXT)`)
  const insert = db.prepare("INSERT INTO session_message (id, type, time_created, data) VALUES (?, ?, ?, ?)")
  const today = dayStartMs(Date.now()) + 60_000
  const row = (tokens: Partial<Usage>) =>
    JSON.stringify({
      tokens: {
        input: tokens.input ?? 0,
        output: tokens.output ?? 0,
        reasoning: tokens.reasoning ?? 0,
        cache: { read: tokens.cacheRead ?? 0, write: tokens.cacheWrite ?? 0 },
      },
    })
  insert.run("a", "assistant", today, row({ input: 100, output: 20, cacheRead: 400 }))
  insert.run("c", "compaction", today, row({ input: 5, output: 7, reasoning: 3, cacheWrite: 9 }))
  insert.run("old", "assistant", today - 86_400_000, row({ input: 9999 }))
  insert.run("user", "user", today, row({ input: 9999 }))
  insert.run("empty", "assistant", today, JSON.stringify({ content: [] }))
  db.close()

  const steps = await readUsages(dbPath, dayStartMs(Date.now()))
  assert.deepEqual(steps, [
    { input: 100, output: 20, reasoning: 0, cacheRead: 400, cacheWrite: 0 },
    { input: 5, output: 7, reasoning: 3, cacheRead: 0, cacheWrite: 9 },
  ])

  const home = path.join(dir, "home")
  fs.mkdirSync(path.join(home, ".local", "share", "opencode"), { recursive: true })
  fs.writeFileSync(path.join(home, ".local", "share", "opencode", "opencode.db"), "")
  assert.equal(opencodeDatabasePath({}, home), path.join(home, ".local", "share", "opencode", "opencode.db"))
  const xdg = path.join(dir, "xdg")
  fs.mkdirSync(path.join(xdg, "opencode"), { recursive: true })
  fs.writeFileSync(path.join(xdg, "opencode", "opencode.db"), "")
  assert.equal(opencodeDatabasePath({ XDG_DATA_HOME: xdg }, home), path.join(xdg, "opencode", "opencode.db"))
})

test("a session's compaction count starts at the beginning and skips other sessions", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "neuron-compact-"))
  const dbPath = path.join(dir, "opencode.db")
  const db = new DatabaseSync(dbPath)
  db.exec(`CREATE TABLE session_message (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    type TEXT,
    time_created INTEGER,
    data TEXT
  )`)
  const insert = db.prepare("INSERT INTO session_message (id, session_id, type, time_created, data) VALUES (?, ?, ?, ?, ?)")
  const stamp = (status: string) => JSON.stringify({ status, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } })
  insert.run("old", "ses-a", "compaction", 1, stamp("completed"))
  insert.run("new", "ses-a", "compaction", Date.now(), stamp("completed"))
  insert.run("failed", "ses-a", "compaction", Date.now(), stamp("failed"))
  insert.run("child", "ses-b", "compaction", Date.now(), stamp("completed"))
  insert.run("chat", "ses-a", "assistant", Date.now(), stamp("completed"))
  db.close()

  assert.equal(await countCompactions(dbPath, "ses-a"), 2)
  assert.equal(await countCompactions(dbPath, "ses-a", 2), 1)
  assert.equal(await countCompactions(dbPath, "ses-b"), 1)
  assert.equal(await countCompactions(dbPath, "ses-missing"), 0)

  for (const line of [compactionLine(undefined), compactionLine(0), compactionLine(1), compactionLine(12)]) {
    assert.equal(line.length, WIDTH)
  }
  assert.match(compactionLine(undefined), /^compactions\s+—$/)
  assert.match(compactionLine(0), /^compactions\s+0$/)
  assert.match(compactionLine(1), /^compaction\s+1$/)
  assert.match(compactionLine(12), /^compactions\s+12$/)
})

test("a reset timestamp starts the cost lines after local midnight", () => {
  const now = new Date(2026, 11, 2, 15, 4, 5, 9).getTime()
  const start = dayStartMs(now)
  assert.equal(usageSinceMs(now, undefined), start)
  assert.equal(usageHeader(now, undefined), EQUIV_HEADER)
  assert.equal(usageSinceMs(now, start - 1), start)
  const resetAt = start + 3_600_000
  assert.equal(usageSinceMs(now, resetAt), resetAt)
  assert.equal(usageHeader(now, resetAt), SINCE_HEADER)
  const lines = equivLines([], SINCE_HEADER)
  assert.equal(lines[0].trim(), SINCE_HEADER)
  for (const line of lines.slice(1)) assert.equal(line.length, WIDTH)
})

test("the reset file is a millisecond timestamp under the opencode config dir", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "neuron-since-"))
  const home = path.join(dir, "home")
  const config = path.join(home, ".config", "opencode")
  fs.mkdirSync(config, { recursive: true })
  assert.equal(readStatsSince({}, home), undefined)
  fs.writeFileSync(path.join(config, "neuron-tps-since"), "1796270000000\n")
  assert.equal(readStatsSince({}, home), 1_796_270_000_000)
  fs.writeFileSync(path.join(config, "neuron-tps-since"), "nope\n")
  assert.equal(readStatsSince({}, home), undefined)
  const xdg = path.join(dir, "xdg")
  fs.mkdirSync(path.join(xdg, "opencode"), { recursive: true })
  fs.writeFileSync(path.join(xdg, "opencode", "neuron-tps-since"), "42\n")
  assert.equal(readStatsSince({ XDG_CONFIG_HOME: xdg }, home), 42)
})
