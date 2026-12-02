import type { RouterTier } from '../types'
import { FAMILY, ratesFor } from './pricing'

/**
 * What handing work off really costs and saves, at list prices. Every number
 * the lead is told, and every dollar `/router` reports, comes from here.
 *
 * The sizes below were measured on real sessions (bench/analyze_sessions.py):
 * a helper's first request carries about 57K tokens of system prompt and tools
 * before it has done anything, and a hand-off costs the lead a brief, a report
 * and a few requests of its own around them. A request re-reads the whole
 * conversation, so the lead's own steps cost more the longer it has run.
 */

const PER_M = 1 / 1_000_000

/** A cache write costs this many times the input price: the 5-minute cache and the 1-hour one. */
export const WRITE_5M = 1.25
export const WRITE_1H = 2

/** A helper's first prompt before any work: its system prompt and tools. */
export const HELPER_BASE_TOKENS = 57_000
/** What a helper's later requests re-read, on average over a run. */
export const HELPER_CONTEXT_TOKENS = 70_000
/** What one working request adds: tool results into the prompt, and output. */
export const STEP_NEW_TOKENS = 2_500
export const STEP_OUTPUT_TOKENS = 400
/** Requests the lead spends on a hand-off that it would not spend doing the work: reading the report, checking the result. */
export const EXTRA_LEAD_REQUESTS: Record<RouterTier, number> = { haiku: 2, sonnet: 3, opus: 3, fable: 3 }
/** What each of those adds besides re-reading the conversation. */
const EXTRA_NEW_TOKENS = 500
const EXTRA_OUTPUT_TOKENS = 300
/** A brief and a report of ordinary length, for the numbers the lead is told. */
const BRIEF_TOKENS = 350
const REPORT_TOKENS = 300

/** Tokens in a text, near enough for pricing a brief or a report. */
export const tokensIn = (text: string): number => Math.ceil(text.length / 4)

/** What one working request of the lead costs with `context` tokens of conversation behind it. */
export function leadStepUsd(lead: RouterTier, context: number, write = WRITE_1H): number {
  const r = FAMILY[lead]
  return (context * r.cacheRead + STEP_NEW_TOKENS * r.input * write + STEP_OUTPUT_TOKENS * r.output) * PER_M
}

/** What re-reading the conversation alone costs the lead: the part of every request that grows with the session. */
export function rereadUsd(model: string, context: number): number {
  const r = ratesFor(model, context)
  return r ? context * r.cacheRead * PER_M : 0
}

/** What writing the whole conversation into the cache again costs: after the cache lapsed, or on another model. */
export function rewriteUsd(model: string, context: number, write = WRITE_1H): number {
  const r = ratesFor(model, context)
  return r ? context * r.input * write * PER_M : 0
}

function helperStepUsd(helper: RouterTier): number {
  const r = FAMILY[helper]
  return (HELPER_CONTEXT_TOKENS * r.cacheRead + STEP_NEW_TOKENS * r.input * WRITE_5M + STEP_OUTPUT_TOKENS * r.output) * PER_M
}

const helperStartUsd = (helper: RouterTier): number => HELPER_BASE_TOKENS * FAMILY[helper].input * WRITE_5M * PER_M

/**
 * What a hand-off costs the lead itself: the brief it writes, the report it
 * reads, and `extraRequests` requests it would not otherwise have made.
 */
export function handOffUsd(
  leadModel: string,
  context: number,
  extraRequests: number,
  briefTokens = BRIEF_TOKENS,
  reportTokens = REPORT_TOKENS,
  write = WRITE_1H,
): number {
  const r = ratesFor(leadModel, context)
  if (!r) return 0
  const perRequest = context * r.cacheRead + EXTRA_NEW_TOKENS * r.input * write + EXTRA_OUTPUT_TOKENS * r.output
  return (briefTokens * r.output + reportTokens * r.input * write + extraRequests * perRequest) * PER_M
}

/**
 * How many requests of its own a task must take before handing it to a
 * `helper` is the cheaper way, with `context` tokens in the lead's
 * conversation. Null when it never is.
 */
export function breakEvenSteps(lead: RouterTier, helper: RouterTier, context: number, write = WRITE_1H): number | null {
  const gain = leadStepUsd(lead, context, write) - helperStepUsd(helper)
  if (gain <= 0) return null
  const fixed = helperStartUsd(helper) + handOffUsd(lead, context, EXTRA_LEAD_REQUESTS[helper], BRIEF_TOKENS, REPORT_TOKENS, write)
  return Math.max(2, Math.ceil(fixed / gain))
}

/**
 * What one of a helper's requests would have cost the lead, had it done that
 * step itself: its conversation and what the work had added so far re-read,
 * the step's new tokens written, and the output, at the lead's prices. The
 * helper's own first prompt is nothing the lead would have paid for.
 */
export function leadWouldPayUsd(
  leadModel: string,
  leadContext: number,
  grownBefore: number,
  newTokens: number,
  outputTokens: number,
  write = WRITE_1H,
): number {
  const reread = leadContext + grownBefore
  const r = ratesFor(leadModel, reread + newTokens)
  if (!r) return 0
  return (reread * r.cacheRead + newTokens * r.input * write + outputTokens * r.output) * PER_M
}

/** `180k`, `1.2M`: a token count as the lead and the person read it. */
export function kTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`
  return String(Math.round(n))
}
