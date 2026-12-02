/**
 * Keeping the lead's prompt cache warm while it waits.
 *
 * A lead's cache lives an hour (five minutes on some plans) after its last
 * request. One that comes later pays to write the whole conversation again:
 * at twice the input price that is 40 to 80 times what reading it costs. In
 * the sessions measured (bench/idle_rewrites.py) those re-writes were a sixth
 * of everything the leads cost, far more than model choice could save.
 *
 * So shortly before the cache would lapse, the keeper makes one small request
 * that reads it (`$.model.fork`, which sends the conversation as the lead last
 * sent it and adds nothing to it), which starts its life over. It does so
 * freely while the lead is sure to go on (a helper is still running, or it is
 * mid-turn waiting on a long tool call), and only a few times while the
 * session waits on the person, who may not come back.
 */

/** How long before the cache lapses the keeper reads it. */
export const marginMs = (ttlMs: number): number => (ttlMs >= 30 * 60_000 ? 120_000 : 45_000)

/** Below this the conversation is cheap to write again, so nothing is kept. */
export const KEEP_MIN_TOKENS = 30_000

/** Pings in one wait while the lead is sure to go on: eight hours on the one-hour cache, the allowance the replay in bench/idle_rewrites.py was measured with. */
export const KEEP_SURE_MAX = 8

/** Pings in one wait on the person, by default: three hours past the first lapse on the one-hour cache. */
export const KEEP_USER_DEFAULT = 3
export const KEEP_USER_MAX = 12

/** What the keeper asks. It names no effort, so nothing moves ahead of it and the cache is read on every model. */
export const KEEP_PROMPT =
  'Automatic request from the model-router mod to keep this conversation in the prompt cache. Nothing is being asked and you have no tools here. Reply with the single word: ok'

/** Whom a ping is for: `sure` when the lead will go on by itself, `user` when only the person can continue. */
export type KeepFor = 'sure' | 'user'

export type KeepInput = {
  /** Tokens in the lead's conversation. */
  context: number
  /** A helper or other subagent is running, or the lead is mid-turn. */
  isSure: boolean
  /** Pings already made in this wait, of each kind. */
  sure: number
  user: number
  /** `/router warm`: pings allowed per wait on the person; 0 turns the keeper off. */
  userMax: number
}

/** Whether to read the cache now, and on whose account; null lets it lapse. */
export function keepFor(i: KeepInput): KeepFor | null {
  if (i.userMax <= 0 || i.context < KEEP_MIN_TOKENS) return null
  if (i.isSure) return i.sure < KEEP_SURE_MAX ? 'sure' : null
  return i.user < i.userMax ? 'user' : null
}

/** A read counts as a hit when the cache served most of the conversation. */
export const isCacheHit = (readTokens: number, promptTokens: number): boolean =>
  promptTokens > 0 && readTokens >= promptTokens * 0.5
