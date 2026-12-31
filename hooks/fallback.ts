import type { RouterTier } from '../types'

/**
 * When a plan runs out. The Google plan's quota is one pool shared by every
 * model Antigravity serves (Gemini, and Claude through Antigravity), so when
 * it runs out the whole plan is out and work goes to the best fitting Claude
 * helper. Claude's usage limits are per tier, since some plans limit Opus and
 * Sonnet apart. A run cut off mid-way is continued from its partial changes,
 * which stay in the working tree.
 */

/** Until when the Google plan and each Claude tier is out, in ms since the epoch (0: not out). */
export type Exhausted = { google: number; claude: Partial<Record<RouterTier, number>>; /** Only the Claude models that Antigravity serves; its Gemini models go on. */ thirdParty?: number }

export const NOT_EXHAUSTED: Exhausted = { google: 0, claude: {} }

/** How long a limit is assumed to last when the error does not say. */
export const DEFAULT_OUT_MS = 60 * 60 * 1000

export function readExhausted(v: unknown): Exhausted {
  if (typeof v !== 'object' || v === null) return NOT_EXHAUSTED
  const o = v as Record<string, unknown>
  const nums = (x: unknown): Record<string, number> =>
    typeof x === 'object' && x !== null
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number'))
      : {}
  // Before 0.10.1 the Google quota was kept per model family: the latest of them stands for the plan.
  const google = typeof o.google === 'number' ? o.google : Math.max(0, ...Object.values(nums(o.google)))
  return { google, claude: nums(o.claude) as Exhausted['claude'], ...(typeof o.thirdParty === 'number' ? { thirdParty: o.thirdParty } : {}) }
}

/** Text that says a plan's quota or usage limit ran out (not an ordinary failure). */
const QUOTA =
  /\b(resource[_ ]exhausted|quota|usage limits?|too many requests|limit (has been |was )?reached|(reached|hit) (your|the) (usage |daily |weekly |session )?limit|out of (credits|requests|usage)|credits? (exhausted|ran out))\b|\b429\b/i

export const isQuotaText = (text: string): boolean => QUOTA.test(text)

/** agy's own limit on the models of others (Claude): its Gemini models are not affected. */
export const isThirdPartyLimit = (error: string): boolean => /\bthird-party\b.*\b(quota|limit)\b/i.test(error)

/** agy stopped for a reason that says nothing about the model: a limit, or the clock. */
export const isCutOff = (error: string): boolean => isQuotaText(error) || /\bprint[ _-]?timeout\b/i.test(error)

/** When the limit resets, from the error's wording ("resets in 2h", "retry after 90s"); an hour when it does not say. */
export function outUntil(text: string, now: number): number {
  const part = '(\\d+(?:\\.\\d+)?)\\s*(h(?:ours?|rs?)?|m(?:in(?:utes?)?)?|s(?:ec(?:onds?)?)?)(?![a-z])'
  const said = new RegExp(`\\b(?:resets?|retry|try again)\\b[^0-9]{0,20}((?:${part}\\s*)+)`, 'i').exec(text)?.[1]
  if (!said) return now + DEFAULT_OUT_MS
  // "21h52m4s" is one time in three parts.
  const ms = [...said.matchAll(new RegExp(part, 'gi'))].reduce((sum, [, n, unit]) => {
    const u = (unit ?? '').toLowerCase()
    return sum + Number(n) * (u.startsWith('h') ? 3_600_000 : u.startsWith('m') ? 60_000 : 1000)
  }, 0)
  return now + Math.min(Math.max(ms, 60_000), 24 * 3_600_000)
}

export const isGoogleOut = (ex: Exhausted, now: number): boolean => ex.google > now
export const isThirdPartyOut = (ex: Exhausted, now: number): boolean => (ex.thirdParty ?? 0) > now
export const isClaudeOut = (ex: Exhausted, tier: RouterTier, now: number): boolean => (ex.claude[tier] ?? 0) > now

export function markGoogle(ex: Exhausted, until: number): Exhausted {
  return { ...ex, google: Math.max(ex.google, until) }
}

export function markThirdParty(ex: Exhausted, until: number): Exhausted {
  return { ...ex, thirdParty: Math.max(ex.thirdParty ?? 0, until) }
}

export function markClaude(ex: Exhausted, tier: RouterTier, until: number): Exhausted {
  return { ...ex, claude: { ...ex.claude, [tier]: Math.max(ex.claude[tier] ?? 0, until) } }
}

/** Drops limits that have reset. */
export function pruneExhausted(ex: Exhausted, now: number): Exhausted {
  return {
    google: ex.google > now ? ex.google : 0,
    claude: Object.fromEntries(Object.entries(ex.claude).filter(([, t]) => (t ?? 0) > now)),
    ...((ex.thirdParty ?? 0) > now ? { thirdParty: ex.thirdParty } : {}),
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

/** The helper type that does a task on Claude `tier` when the Google plan is out. */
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
