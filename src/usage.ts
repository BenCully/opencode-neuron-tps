// Today's assistant and compaction steps from the local OpenCode database.
// Each row is that step's own tokens. input does not include cache read or write.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { dayStartMs, equivLines, unreadLines, type Usage } from "./cost.ts"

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

type Handle = {
  all: (sql: string, sinceMs: number) => Row[]
  close: () => void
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
    return db.all(SQL, sinceMs).map(rowToUsage)
  } finally {
    db.close()
  }
}

export async function loadEquivLines(now = Date.now()): Promise<string[]> {
  const dbPath = opencodeDatabasePath()
  if (!dbPath) return unreadLines()
  try {
    const steps = await readUsages(dbPath, dayStartMs(now))
    return equivLines(steps)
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
        all: (sql, sinceMs) => db.query(sql).all(sinceMs),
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
      all: (sql, sinceMs) => db.prepare(sql).all(sinceMs) as Row[],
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

function existsFile(candidate: string): boolean {
  try {
    return fs.existsSync(candidate)
  } catch {
    return false
  }
}
