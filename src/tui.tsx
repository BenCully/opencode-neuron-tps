/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { For, createEffect, createMemo, createSignal } from "solid-js"
import { compactionLine, loadCompactionCount, loadEquivLines } from "./usage.ts"
import {
  KINDS,
  beginStep,
  createSession,
  endStep,
  TICK_MS,
  paint,
  record,
  snapshot,
  type Kind,
  type Role,
  type Run,
  type Session,
} from "./meter.ts"

const COST_MS = 5000

type ThemeColor = string | { r: number; g: number; b: number; a?: number }

export default Plugin.define({
  id: "neuron-tps",
  setup(ctx) {
    const sessions = new Map<string, Session>()
    const [rev, setRev] = createSignal(0)
    const [phase, setPhase] = createSignal(0)
    const [equiv, setEquiv] = createSignal<string[]>([])
    const [compactions, setCompactions] = createSignal<Record<string, number | undefined>>({})
    const bump = () => setRev((value) => value + 1)
    let viewedSession = ""
    let readingCompaction = false
    let compactionAgain = ""
    let readingCost = false
    let readCostAgain = false
    const refreshCost = () => {
      if (readingCost) {
        readCostAgain = true
        return
      }
      readingCost = true
      void (async () => {
        try {
          do {
            readCostAgain = false
            setEquiv(await loadEquivLines(Date.now()))
          } while (readCostAgain)
        } finally {
          readingCost = false
          if (readCostAgain) refreshCost()
        }
      })()
    }
    const refreshCompaction = (sessionID?: string) => {
      const id = sessionID || viewedSession
      if (!id) return
      if (readingCompaction) {
        compactionAgain = id
        return
      }
      readingCompaction = true
      void (async () => {
        let current = id
        try {
          do {
            const requested = current
            compactionAgain = ""
            const count = await loadCompactionCount(requested)
            setCompactions((prev) => ({ ...prev, [requested]: count }))
            current = compactionAgain
          } while (current)
        } finally {
          readingCompaction = false
          if (compactionAgain) refreshCompaction(compactionAgain)
        }
      })()
    }
    const sessionFor = (id: string) => {
      let session = sessions.get(id)
      if (!session) {
        session = createSession()
        sessions.set(id, session)
      }
      return session
    }

    const stops = [
      listen(ctx, "session.text.delta", (event) => note(sessionFor, event, "decode", bump)),
      listen(ctx, "session.reasoning.delta", (event) => note(sessionFor, event, "think", bump)),
      listen(ctx, "session.tool.input.delta", (event) => note(sessionFor, event, "tool", bump)),
      listen(ctx, "session.compaction.delta", (event) => note(sessionFor, event, "compact", bump)),
      listen(ctx, "session.step.started", (event) => {
        const id = eventId(event)
        if (!id) return
        beginStep(sessionFor(id), eventTime(event))
      }),
      listen(ctx, "session.compaction.started", (event) => {
        const id = eventId(event)
        if (!id) return
        beginStep(sessionFor(id), Date.now())
      }),
      listen(ctx, "session.step.ended", (event) => {
        finishStep(sessionFor, event, bump)
        refreshCost()
      }),
      listen(ctx, "session.step.failed", (event) => {
        finishStep(sessionFor, event, bump)
        refreshCost()
      }),
      listen(ctx, "session.compaction.ended", (event) => {
        finishStep(sessionFor, event, bump)
        refreshCost()
        const id = eventId(event)
        if (id) refreshCompaction(id)
      }),
      listen(ctx, "session.compaction.failed", (event) => {
        finishStep(sessionFor, event, bump)
        refreshCost()
      }),
      listen(ctx, "session.deleted", (event) => {
        const id = eventId(event)
        if (!id) return
        sessions.delete(id)
        bump()
      }),
    ]

    const timer = setInterval(() => setPhase((value) => value + 1), TICK_MS)
    const costTimer = setInterval(() => {
      refreshCost()
      refreshCompaction()
    }, COST_MS)
    refreshCost()

    const unslot = ctx.ui.slot({
      prepend: "sidebar.content",
      render: (input) => <Neuron sessionID={input.sessionID} />,
    })

    function Neuron(props: { sessionID?: string }) {
      const frame = createMemo(() => {
        rev()
        const now = Date.now()
        const ids = relatedIds(ctx, props.sessionID)
        const snap = snapshot(
          ids.map((id) => sessions.get(id)).filter((session): session is Session => session !== undefined),
          now,
        )
        return paint(snap, phase())
      })
      const compact = createMemo(() => compactionLine(props.sessionID ? compactions()[props.sessionID] : undefined))
      createEffect(() => {
        const id = props.sessionID
        if (!id) return
        viewedSession = id
        refreshCompaction(id)
      })

      return (
        <box flexDirection="column" flexShrink={0} paddingLeft={1} paddingRight={1} paddingBottom={1}>
          <For each={frame()}>
            {(row) => (
              <box flexDirection="row" flexShrink={0} gap={0}>
                <For each={row}>
                  {(run) =>
                    run.title ? (
                      <text fg={run.fg ?? colorFor(ctx.theme, run.role)} wrapMode="none" flexShrink={0} attributes={1 | 4}>
                        <strong>
                          <em>{run.text}</em>
                        </strong>
                      </text>
                    ) : (
                      <text fg={run.fg ?? colorFor(ctx.theme, run.role)} wrapMode="none" flexShrink={0}>
                        {run.text}
                      </text>
                    )
                  }
                </For>
              </box>
              )}
            </For>
          <box flexDirection="column" flexShrink={0} paddingTop={1}>
            <text fg={colorFor(ctx.theme, "compact")} wrapMode="none" flexShrink={0}>
              {compact()}
            </text>
            <text fg={colorFor(ctx.theme, "label")} wrapMode="none" flexShrink={0}>
              {" "}
            </text>
            <For each={equiv()}>
              {(line) => (
                <text fg={colorFor(ctx.theme, "label")} wrapMode="none" flexShrink={0}>
                  {line}
                </text>
              )}
            </For>
          </box>
        </box>
      )
    }

    return () => {
      clearInterval(timer)
      clearInterval(costTimer)
      for (const stop of stops) stop()
      unslot()
    }
  },
})

function note(
  sessionFor: (id: string) => Session,
  event: { data?: { sessionID?: string; delta?: string; text?: string } },
  kind: Kind,
  bump: () => void,
): void {
  const id = eventId(event)
  const text = event.data?.delta ?? event.data?.text ?? ""
  if (!id || !text) return
  record(sessionFor(id), kind, text, Date.now())
  bump()
}

function finishStep(
  sessionFor: (id: string) => Session,
  event: {
    data?: {
      sessionID?: string
      tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } }
    }
  },
  bump: () => void,
): void {
  const id = eventId(event)
  if (!id) return
  endStep(sessionFor(id), event.data?.tokens, Date.now())
  bump()
}

function eventId(event: { data?: { sessionID?: string } } | undefined): string | undefined {
  const id = event?.data?.sessionID
  return typeof id === "string" && id.length > 0 ? id : undefined
}

function eventTime(event: { data?: { started?: number } }): number | undefined {
  const started = event.data?.started
  return typeof started === "number" ? started : undefined
}

function relatedIds(ctx: { data: { session: { family: (id: string) => string[] | undefined } } }, sessionID?: string): string[] {
  if (!sessionID) return []
  const ids = new Set<string>([sessionID])
  try {
    for (const id of ctx.data.session.family(sessionID) ?? []) ids.add(id)
  } catch {
    // The viewed session still drives the neuron when family lookup is unavailable.
  }
  return [...ids]
}

function listen(
  ctx: { data: { on: (type: string, handler: (event: never) => void) => () => void } },
  type: string,
  handler: (event: never) => void,
): () => void {
  try {
    return ctx.data.on(type, handler)
  } catch {
    return () => {}
  }
}

function colorFor(theme: ThemeShape | undefined, role: Role): ThemeColor {
  const text = theme?.text
  const syntax = theme?.syntax
  const muted = text?.muted ?? text?.faint ?? "#8a8f98"
  const base = text?.base ?? "#e7e7ea"
  switch (role) {
    case "think":
      return syntax?.keyword ?? text?.feedback?.warning?.base ?? "#c792ea"
    case "decode":
      return syntax?.string ?? text?.feedback?.success?.base ?? "#7dcea0"
    case "tool":
      return syntax?.function ?? text?.feedback?.warning?.base ?? "#e5c07b"
    case "compact":
      return syntax?.type ?? syntax?.number ?? "#61afef"
    case "input":
      return syntax?.variable ?? "#82aaff"
    case "cache":
      return syntax?.operator ?? "#f07178"
    case "soma":
    case "rate":
      return base
    case "label":
    case "idle":
      return muted
  }
}

type ThemeShape = {
  text?: {
    base?: ThemeColor
    muted?: ThemeColor
    faint?: ThemeColor
    feedback?: {
      warning?: { base?: ThemeColor }
      success?: { base?: ThemeColor }
    }
  }
  syntax?: {
    keyword?: ThemeColor
    string?: ThemeColor
    function?: ThemeColor
    type?: ThemeColor
    number?: ThemeColor
    variable?: ThemeColor
    operator?: ThemeColor
  }
}
