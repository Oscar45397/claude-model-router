import type { RouterTier } from '../types'

/**
 * When a plan runs out. The Google plan's quota (per model family, since
 * Antigravity limits models separately) and Claude's usage limits (per tier:
 * some plans limit Opus and Sonnet apart). A family or tier that ran out is
 * skipped until its reset, so work goes to the next best model on the plan
 * that still has room, and a run cut off mid-way is continued from its
 * partial changes, which stay in the working tree.
 */

/** Until when each Google model family and each Claude tier is out, in ms since the epoch. */
export type Exhausted = { google: Record<string, number>; claude: Partial<Record<RouterTier, number>> }

export const NOT_EXHAUSTED: Exhausted = { google: {}, claude: {} }

/** How long a limit is assumed to last when the error does not say. */
export const DEFAULT_OUT_MS = 60 * 60 * 1000

export function readExhausted(v: unknown): Exhausted {
  if (typeof v !== 'object' || v === null) return NOT_EXHAUSTED
  const o = v as Record<string, unknown>
  const nums = (x: unknown): Record<string, number> =>
    typeof x === 'object' && x !== null
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number'))
      : {}
  return { google: nums(o.google), claude: nums(o.claude) as Exhausted['claude'] }
}

/** Text that says a plan's quota or usage limit ran out (not an ordinary failure). */
const QUOTA =
  /\b(resource[_ ]exhausted|quota|usage limits?|too many requests|limit (has been |was )?reached|(reached|hit) (your|the) (usage |daily |weekly |session )?limit|out of (credits|requests|usage)|credits? (exhausted|ran out))\b|\b429\b/i

export const isQuotaText = (text: string): boolean => QUOTA.test(text)

/** When the limit resets, from the error's wording ("resets in 2h", "retry after 90s"); an hour when it does not say. */
export function outUntil(text: string, now: number): number {
  const m = /\b(?:resets?|retry|try again)\b[^0-9]{0,20}(\d+(?:\.\d+)?)\s*(h(?:ours?|rs?)?|m(?:in(?:utes?)?)?|s(?:ec(?:onds?)?)?)\b/i.exec(text)
  if (!m?.[1] || !m[2]) return now + DEFAULT_OUT_MS
  const n = Number(m[1])
  const unit = m[2].toLowerCase()
  const ms = unit.startsWith('h') ? n * 3_600_000 : unit.startsWith('m') ? n * 60_000 : n * 1000
  return now + Math.min(Math.max(ms, 60_000), 24 * 3_600_000)
}

export const isGoogleOut = (ex: Exhausted, family: string, now: number): boolean => (ex.google[family] ?? 0) > now
export const isClaudeOut = (ex: Exhausted, tier: RouterTier, now: number): boolean => (ex.claude[tier] ?? 0) > now

/** Google model families out right now. */
export const googleOut = (ex: Exhausted, now: number): string[] => Object.keys(ex.google).filter(f => isGoogleOut(ex, f, now))

export function markGoogle(ex: Exhausted, family: string, until: number): Exhausted {
  return { ...ex, google: { ...ex.google, [family]: Math.max(ex.google[family] ?? 0, until) } }
}

export function markClaude(ex: Exhausted, tier: RouterTier, until: number): Exhausted {
  return { ...ex, claude: { ...ex.claude, [tier]: Math.max(ex.claude[tier] ?? 0, until) } }
}

/** Drops limits that have reset. */
export function pruneExhausted(ex: Exhausted, now: number): Exhausted {
  return {
    google: Object.fromEntries(Object.entries(ex.google).filter(([, t]) => t > now)),
    claude: Object.fromEntries(Object.entries(ex.claude).filter(([, t]) => (t ?? 0) > now)),
  }
}

/** A run a limit cut off: what it was doing, so the next model continues instead of starting over. */
export type Interrupted = {
  task: string
  /** Which plan ran out. */
  plan: 'google' | 'claude'
  /** The model (agy id) or Claude tier that was running. */
  model: string
  /** What the run said it had done, when it said anything. */
  progress: string
  /** agy's conversation, to resume it there once the quota is back. */
  conversationId: string | null
  at: number
}

/** The note a continuing model gets ahead of the brief: the earlier run's work is in the working tree, not lost. */
export function continueNote(i: Interrupted): string {
  const who = i.plan === 'google' ? `Gemini (${i.model}, Google plan)` : `a Claude ${i.model} helper`
  const lines = [
    `Continue this task: ${who} started it and was cut off when its plan's usage limit ran out. Its changes so far are in the working tree.`,
    'First run `git status --short` and `git diff` (when this is a git repository) to see what it already did; keep what is right, finish the rest, and do not start over.',
  ]
  if (i.progress.trim() !== '') lines.push(`What it reported before it stopped: ${i.progress.trim().slice(0, 800)}`)
  return `${lines.join('\n')}\n\n---\n\n`
}

/** The helper type that does a task of `tier` on Claude when the Google plan is out. */
export const claudeHelperFor = (tier: RouterTier): 'quick-fix' | 'worker' => (tier === 'haiku' ? 'quick-fix' : 'worker')

/** What the agy result JSON says beyond its status: its reply and conversation. */
export function agyDetails(stdout: string): { response: string; conversationId: string | null } {
  const start = stdout.indexOf('{"conversation_id"')
  const text = start >= 0 ? stdout.slice(start) : stdout.trim()
  try {
    const v = JSON.parse(text.split('\n')[0] ?? '') as { response?: unknown; conversation_id?: unknown }
    return {
      response: typeof v.response === 'string' ? v.response : '',
      conversationId: typeof v.conversation_id === 'string' ? v.conversation_id : null,
    }
  } catch {
    return { response: '', conversationId: null }
  }
}

// ---------------------------------------------------------------- importance

/**
 * Work where a mistake is expensive: security, money, data loss, production.
 * Critical work skips any balancing between the plans and goes to the
 * strongest model for its kind.
 */
const CRITICAL =
  /\b(security|vulnerab\w*|exploit\w*|auth(entication|orization)?|log ?in flow|passwords?|credentials?|secrets?|tokens? (handling|storage|leak\w*)|encrypt\w*|payments?|billing|checkout|invoices?|refunds?|money|financial|production (data|database|deploy\w*|outage|incident)|prod (data|database|deploy\w*)|data loss|lose data|irreversible|destructive|delete (all|user|customer|production)\w*|backups?|privacy|gdpr|pii|medical|legal|compliance|critical|high[- ]stakes|mission[- ]critical)\b/i

export const isCriticalByRules = (text: string): boolean => CRITICAL.test(text)

export const CRITICAL_HELP = `Importance: critical when a mistake would be expensive or hard to undo (security, authentication, payments or money, production data or deploys, data loss, privacy, legal or medical), else normal.`
