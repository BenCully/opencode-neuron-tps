// Today's assistant and compaction steps from the local OpenCode database.
// Each row is that step's own tokens. input does not include cache read or write.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { dayStartMs, EQUIV_HEADER, equivLines, SINCE_HEADER, unreadLines, type Usage } from "./cost.ts"
import { WIDTH } from "./meter.ts"

const SQL = `
SELECT
  CAST(COALESCE(json_extract(data, '$.tokens.input'), 0) AS INTEGER) AS input,
  CAST(COALESCE(json_extract(data, '$.tokens.output'), 0) AS INTEGER) AS output,
  CAST(COALESCE(json_extract(data, '$.tokens.reasoning'), 0) AS INTEGER) AS reasoning,
  CAST(COALESCE(json_extract(data, '$.tokens.cache.read'), 0) AS INTEGER) AS cache_read,
  CAST(COALESCE(json_extract(data, '$.tokens.cache.write'), 0) AS INTEGER) AS cache_write
FROM session_message
WHERE type IN ('assistant', 'compaction')
  AND time_created >= ?
  AND json_extract(data, '$.tokens') IS NOT NULL
`

type Row = {
  input: number
  output: number
  reasoning: number
  cache_read: number
  cache_write: number
}

const COMPACTION_SQL = `
SELECT COUNT(*) AS n
FROM session_message
WHERE type = 'compaction'
  AND session_id = ?
  AND time_created >= ?
  AND (
    json_extract(data, '$.status') IS NULL
    OR json_extract(data, '$.status') = 'completed'
  )
`

const SINCE_FILE = "neuron-tps-since"

type Handle = {
  all: <T>(sql: string, ...params: Array<string | number>) => T[]
  close: () => void
}

/** Milliseconds written in ~/.config/opencode/neuron-tps-since. Missing or invalid means no reset. */
export function statsSincePath(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const root = env.XDG_CONFIG_HOME ? path.join(env.XDG_CONFIG_HOME, "opencode") : path.join(home, ".config", "opencode")
  return path.join(root, SINCE_FILE)
}

export function readStatsSince(
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
  read: (file: string, encoding: "utf8") => string = fs.readFileSync,
): number | undefined {
  try {
    const value = Number(read(statsSincePath(env, home), "utf8").trim())
    if (!Number.isFinite(value) || value < 0) return undefined
    return value
  } catch {
    return undefined
  }
}

/** Cost rows start at local midnight, or later when a reset timestamp is set. */
export function usageSinceMs(now = Date.now(), resetAt?: number): number {
  const start = dayStartMs(now)
  if (resetAt === undefined || resetAt <= start) return start
  return resetAt
}

export function usageHeader(now = Date.now(), resetAt?: number): string {
  return usageSinceMs(now, resetAt) > dayStartMs(now) ? SINCE_HEADER : EQUIV_HEADER
}

export function opencodeDatabasePath(
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
  exists: (candidate: string) => boolean = existsFile,
): string | undefined {
  const candidates: string[] = []
  if (env.XDG_DATA_HOME) candidates.push(path.join(env.XDG_DATA_HOME, "opencode", "opencode.db"))
  candidates.push(path.join(home, ".local", "share", "opencode", "opencode.db"))
  return candidates.find((candidate) => exists(candidate))
}

export async function readUsages(dbPath: string, sinceMs: number): Promise<Usage[]> {
  const open = await openDatabase()
  const db = open(dbPath)
  try {
    return db.all<Row>(SQL, sinceMs).map(rowToUsage)
  } finally {
    db.close()
  }
}

/** Completed compactions stored on this session at or after `sinceMs`. */
export async function countCompactions(dbPath: string, sessionID: string, sinceMs = 0): Promise<number> {
  const open = await openDatabase()
  const db = open(dbPath)
  try {
    const row = db.all<{ n: number }>(COMPACTION_SQL, sessionID, sinceMs)[0]
    const count = Number(row?.n)
    if (!Number.isFinite(count)) throw new Error("compaction count was not a number")
    return count
  } finally {
    db.close()
  }
}

export async function loadCompactionCount(sessionID: string): Promise<number | undefined> {
  if (!sessionID) return undefined
  const dbPath = opencodeDatabasePath()
  if (!dbPath) return undefined
  try {
    return await countCompactions(dbPath, sessionID, readStatsSince() ?? 0)
  } catch {
    return undefined
  }
}

/** One sidebar line, WIDTH columns. Undefined means the count could not be read. */
export function compactionLine(count: number | undefined): string {
  if (count === undefined || !Number.isFinite(count)) return pair("compactions", "—")
  const whole = Math.max(0, Math.floor(count))
  return pair(whole === 1 ? "compaction" : "compactions", String(whole))
}

export async function loadEquivLines(now = Date.now()): Promise<string[]> {
  const dbPath = opencodeDatabasePath()
  if (!dbPath) return unreadLines()
  try {
    const resetAt = readStatsSince()
    const since = usageSinceMs(now, resetAt)
    const steps = await readUsages(dbPath, since)
    return equivLines(steps, usageHeader(now, resetAt))
  } catch {
    return unreadLines()
  }
}

function rowToUsage(row: Row): Usage {
  return {
    input: numberOrZero(row.input),
    output: numberOrZero(row.output),
    reasoning: numberOrZero(row.reasoning),
    cacheRead: numberOrZero(row.cache_read),
    cacheWrite: numberOrZero(row.cache_write),
  }
}

function numberOrZero(value: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

async function openDatabase(): Promise<(dbPath: string) => Handle> {
  try {
    const mod = (await import("bun:sqlite")) as {
      Database: new (filename: string, options: { readonly: boolean }) => {
        query: (sql: string) => { all: (sinceMs: number) => Row[] }
        close: () => void
      }
    }
    return (dbPath) => {
      const db = new mod.Database(dbPath, { readonly: true })
      return {
        all: (sql, ...params) => db.query(sql).all(...params) as never[],
        close: () => db.close(),
      }
    }
  } catch (error) {
    if (!missingModule(error)) throw error
  }

  const { DatabaseSync } = await import("node:sqlite")
  return (dbPath) => {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    return {
      all: (sql, ...params) => db.prepare(sql).all(...params) as never[],
      close: () => db.close(),
    }
  }
}

function missingModule(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const code = "code" in error ? error.code : undefined
  return (
    code === "ERR_MODULE_NOT_FOUND" ||
    code === "ERR_UNKNOWN_BUILTIN_MODULE" ||
    code === "ERR_UNSUPPORTED_ESM_URL_SCHEME"
  )
}

function pair(label: string, value: string): string {
  const shown = value.length >= WIDTH ? value.slice(0, WIDTH) : value
  const room = WIDTH - shown.length
  const name = label.length >= room ? label.slice(0, Math.max(0, room)) : label
  return name + " ".repeat(Math.max(0, WIDTH - name.length - shown.length)) + shown
}

function existsFile(candidate: string): boolean {
  try {
    return fs.existsSync(candidate)
  } catch {
    return false
  }
}
