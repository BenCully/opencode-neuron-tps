// What today's OpenCode tokens would cost at three published list prices.
// Rates are USD per million tokens, standard tier, checked 2026-12-02.
// Each card is that model's highest reasoning effort: max on GPT-6.2 Sol and
// Claude Opus 5.5, xhigh on Grok 4.7. Effort changes how many tokens a live
// call spends. It does not change these per-token rates. Reasoning is billed
// as output. Cache write uses each vendor's default: Sol's 30-minute write,
// Opus 5.5's 5-minute write, and Grok's input rate because the xAI card has
// no separate write charge.

import { WIDTH } from "./meter.ts"

const MILLION = 1_000_000

export type Usage = {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
}

type Rates = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

type Card = {
  label: string
  short: Rates
  /** Whole-request long-context rates. `above` is exclusive; `at` is inclusive. */
  long?: { above?: number; at?: number; rates: Rates }
}

export const SOL: Card = {
  label: "Sol 6.2 max",
  short: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  long: {
    above: 272_000,
    rates: { input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5 },
  },
}

export const OPUS: Card = {
  label: "Opus 5.5 max",
  short: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
}

export const GROK: Card = {
  label: "Grok 4.7 xhigh",
  short: { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 2 },
  long: {
    at: 200_000,
    rates: { input: 4, output: 12, cacheRead: 1, cacheWrite: 4 },
  },
}

export const CARDS = [SOL, OPUS, GROK] as const

export const EQUIV_HEADER = "if today ran on"
export const SINCE_HEADER = "Frontier (api price)"

export function dayStartMs(now: number): number {
  const date = new Date(now)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

export function priceUsage(card: Card, usage: Usage): number {
  const rates = ratesFor(card, usage)
  const generated = usage.output + usage.reasoning
  return (
    (usage.input * rates.input +
      usage.cacheRead * rates.cacheRead +
      usage.cacheWrite * rates.cacheWrite +
      generated * rates.output) /
    MILLION
  )
}

export function priceDay(card: Card, steps: Usage[]): number {
  let total = 0
  for (const step of steps) total += priceUsage(card, step)
  return total
}

/** One sidebar line per model, each exactly WIDTH columns. The header stays whole when it is longer than that. */
export function equivLines(steps: Usage[], header = EQUIV_HEADER): string[] {
  return [headerLine(header), ...CARDS.map((card) => moneyLine(card.label, priceDay(card, steps)))]
}

export function unreadLines(): string[] {
  return [fit(EQUIV_HEADER), fit("(usage unread)")]
}

function ratesFor(card: Card, usage: Usage): Rates {
  const long = card.long
  if (!long) return card.short
  const prompt = usage.input + usage.cacheRead + usage.cacheWrite
  if (long.above !== undefined && prompt > long.above) return long.rates
  if (long.at !== undefined && prompt >= long.at) return long.rates
  return card.short
}

function moneyLine(label: string, usd: number): string {
  const amount = formatUsd(usd)
  const room = Math.max(0, WIDTH - amount.length - 1)
  const name = label.length > room ? label.slice(0, room) : label
  return name + " ".repeat(WIDTH - name.length - amount.length) + amount
}

function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.00"
  if (usd < 0.01) return "<$0.01"
  if (usd < 1000) return `$${usd.toFixed(2)}`
  if (usd < 10_000) return `$${usd.toFixed(0)}`
  if (usd < 1_000_000) return `$${(usd / 1000).toFixed(1)}k`
  return `$${(usd / 1_000_000).toFixed(1)}m`
}

function headerLine(text: string): string {
  if (text.length > WIDTH) return text
  return text.padEnd(WIDTH)
}

function fit(text: string): string {
  if (text.length >= WIDTH) return text.slice(0, WIDTH)
  return text.padEnd(WIDTH)
}
