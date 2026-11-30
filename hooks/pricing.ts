import type { RouterTier } from '../types'
import { tierOf } from './classify'

/** Dollars per million tokens. Cache writes are priced from `input`. */
export type Rates = { input: number; output: number; cacheRead: number }

// Anthropic first-party list prices (cached 2026-11-03). An alias such as
// `haiku` resolves to the newest model of its family, priced by FAMILY.
export const FAMILY: Record<RouterTier, Rates> = {
  fable: { input: 8, output: 40, cacheRead: 0.2 },
  opus: { input: 4, output: 20, cacheRead: 0.2 },
  sonnet: { input: 2, output: 10, cacheRead: 0.1 },
  haiku: { input: 0.1, output: 0.5, cacheRead: 0.01 },
}

// Haiku 5.5 charges more once a prompt passes 100K tokens.
const HAIKU_LONG: Rates = { input: 0.5, output: 2.5, cacheRead: 0.05 }
const HAIKU_LONG_FROM = 100_000

const OLDER: ReadonlyArray<readonly [string, Rates]> = [
  ['claude-fable-5-1', { input: 10, output: 50, cacheRead: 1 }],
  ['claude-fable-5', { input: 10, output: 50, cacheRead: 1 }],
  ['claude-opus-5', { input: 5, output: 25, cacheRead: 0.5 }],
  ['claude-opus-4-8', { input: 5, output: 25, cacheRead: 0.5 }],
  ['claude-opus-4-7', { input: 5, output: 25, cacheRead: 0.5 }],
  ['claude-opus-4-6', { input: 5, output: 25, cacheRead: 0.5 }],
  ['claude-sonnet-5', { input: 2, output: 10, cacheRead: 0.2 }],
  ['claude-sonnet-4-6', { input: 3, output: 15, cacheRead: 0.3 }],
  ['claude-haiku-4-5', { input: 1, output: 5, cacheRead: 0.1 }],
]

const isOlder = (model: string, id: string): boolean =>
  new RegExp(`${id}(?![-.]?\\d)`).test(model)

export function ratesFor(model: string, promptTokens = 0): Rates | null {
  const m = model.toLowerCase()
  const older = OLDER.find(([id]) => isOlder(m, id))
  if (older) return older[1]
  const tier = tierOf(m)
  if (!tier) return null
  if (tier === 'haiku' && promptTokens > HAIKU_LONG_FROM) return HAIKU_LONG

  return FAMILY[tier]
}

export type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  ephemeral_1h_input_tokens?: number
}

export const promptTokensOf = (u: Usage): number =>
  u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens

const PER_M = 1 / 1_000_000

/** What one request cost, or would have cost on `model`, at list prices. */
export function costOf(u: Usage, model: string): number {
  const r = ratesFor(model, promptTokensOf(u))
  if (!r) return 0
  const longWrites = Math.min(u.ephemeral_1h_input_tokens ?? 0, u.cache_creation_input_tokens)
  const shortWrites = u.cache_creation_input_tokens - longWrites

  return (
    (u.input_tokens * r.input +
      shortWrites * r.input * 1.25 +
      longWrites * r.input * 2 +
      u.cache_read_input_tokens * r.cacheRead +
      u.output_tokens * r.output) *
    PER_M
  )
}

/** How many times cheaper `cheap` is than `lead` per output token, rounded. */
export function timesCheaper(lead: RouterTier, cheap: RouterTier): number {
  return Math.max(1, Math.round(FAMILY[lead].output / FAMILY[cheap].output))
}

export function formatUsd(usd: number): string {
  const sign = usd < 0 ? '-' : ''
  const abs = Math.abs(usd)
  if (abs >= 1) return `${sign}$${abs.toFixed(2)}`
  if (abs >= 0.01) return `${sign}$${abs.toFixed(3)}`

  return `${sign}$${abs.toFixed(4)}`
}
