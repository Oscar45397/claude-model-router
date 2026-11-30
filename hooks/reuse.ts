import type { HelperRole, RouterTier } from '../types'
import { LABEL, clip } from './classify'
import { RETRY, isSameTask, similarity, wordsOf } from './learn'

/**
 * Continuing a finished helper resends its whole conversation on every step.
 * That beats a fresh helper only while the conversation is still cached and
 * small, so a helper is reused only within its cache lifetime and below a
 * context size per tier (Haiku's price also rises past 100K prompt tokens).
 */
export const REUSE_CONTEXT_CAP: Record<RouterTier, number> = {
  haiku: 60_000,
  sonnet: 80_000,
  opus: 80_000,
  fable: 80_000,
}

/** A helper's cache lifetime when its usage has not said which one it writes. */
export const DEFAULT_CACHE_MS = 5 * 60 * 1000
const CACHE_5M = 5 * 60 * 1000
const CACHE_1H = 60 * 60 * 1000

/** The part of the cache lifetime a reuse may start in, so the cache is still warm when the helper's first request lands. */
const CACHE_MARGIN = 0.8

/** How alike a brief must be to a finished helper's for it to be that same brief sent again. */
export const SAME_BRIEF_SIMILARITY = 0.85

/** Words in the lead's brief that say an earlier helper's work was not right. */
export const REDO =
  /\b(redo|re-do|previous (attempt|helper|fix|change|run)|last (attempt|fix|change|run)|the helper (got|did|made|left|broke|missed)|(it|you) missed|wasn'?t (right|correct|fixed|done)|was (wrong|incorrect|not right)|is (still )?(wrong|incorrect)|revert|undo the|didn'?t (do|finish|complete))\b/i

/** Whether a brief says the earlier work failed, in the person's words or the lead's. */
export function isRedo(brief: string): boolean {
  return RETRY.test(brief) || REDO.test(brief)
}

/**
 * Whether `later` sent after a clean helper run counts as that run failing:
 * it says so, or it is the same brief again. A brief that only overlaps is a
 * follow-up, which teaches the router nothing.
 */
export function isFailedResend(earlier: string, later: string): boolean {
  if (!isSameTask(earlier, later)) return false
  return isRedo(later) || similarity(wordsOf(earlier), wordsOf(later)) >= SAME_BRIEF_SIMILARITY
}

/** One path in the form both briefs and tool calls are compared in. */
export const normalPath = (path: string): string => path.trim().toLowerCase().replace(/^\.\//, '')

/** Whether two paths name the same file: equal, or one is the other's tail ("src/a.ts", "/repo/src/a.ts"). */
export function samePath(a: string, b: string): boolean {
  if (a === b) return true
  return a.endsWith(`/${b}`) || b.endsWith(`/${a}`)
}

export function hasPath(paths: Iterable<string>, path: string): boolean {
  for (const p of paths) if (samePath(p, path)) return true
  return false
}

/** The last two parts of a path, for messages. */
export const shortPath = (path: string): string => path.split('/').filter(Boolean).slice(-2).join('/')

/** File tools whose path the helper then has in context, and which of them change the file. */
const FILE_TOOLS: Record<string, 'read' | 'edit'> = { Read: 'read', Edit: 'edit', Write: 'edit', NotebookEdit: 'edit' }

export type FileTouch = { path: string; isEdit: boolean }

/** The file a tool call reads or edits, when it is one of the file tools. */
export function touchOf(e: { tool: string } & Record<string, unknown>): FileTouch | null {
  const kind = FILE_TOOLS[e.tool]
  if (!kind) return null
  const raw = typeof e.file_path === 'string' ? e.file_path : typeof e.notebook_path === 'string' ? e.notebook_path : null
  if (!raw || !raw.trim()) return null
  return { path: normalPath(raw), isEdit: kind === 'edit' }
}

export type StepUsage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  ephemeral_5m_input_tokens?: number
  ephemeral_1h_input_tokens?: number
}

/** The context a step carried: what the next request resends. */
export const contextOf = (u: StepUsage): number =>
  u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens + u.output_tokens

/** The cache lifetime a step's writes show, or null when it wrote none. */
export function cacheMsOf(u: StepUsage): number | null {
  if ((u.ephemeral_1h_input_tokens ?? 0) > 0) return CACHE_1H
  if ((u.ephemeral_5m_input_tokens ?? 0) > 0) return CACHE_5M
  return null
}

/** What the router knows about a helper when deciding whether to reuse it. */
export type ReuseCandidate = {
  agentId: string
  role: HelperRole
  tier: RouterTier
  endedAt: number | null
  /** Its last run ended with no struggle, hand-back, error or retry. */
  isClean: boolean
  context: number
  cacheMs: number
  loaded: ReadonlySet<string>
}

export type ReusePick = { agentId: string; tier: RouterTier; files: string[] }

/**
 * The finished helper a new brief should go to instead of a new helper, or
 * null. It must be on the tier the brief would get (a pricier one costs more
 * than a fresh cheap one; a cheaper one may not manage it), have finished
 * cleanly, still be cached, be small enough, and have one of the brief's files
 * loaded. The expert is never reused: each expert run needs the reviewer.
 */
export function pickHelper(
  candidates: Iterable<ReuseCandidate>,
  briefPaths: readonly string[],
  tier: RouterTier,
  now: number,
): ReusePick | null {
  if (briefPaths.length === 0) return null
  let best: (ReusePick & { endedAt: number }) | null = null
  for (const c of candidates) {
    if (c.role === 'expert' || c.tier !== tier || !c.isClean || c.endedAt === null) continue
    if (now - c.endedAt > c.cacheMs * CACHE_MARGIN) continue
    if (c.context > REUSE_CONTEXT_CAP[c.tier]) continue
    const files = briefPaths.filter(p => hasPath(c.loaded, p))
    if (files.length === 0) continue
    const isBetter =
      !best || files.length > best.files.length || (files.length === best.files.length && c.endedAt > best.endedAt)
    if (isBetter) best = { agentId: c.agentId, tier: c.tier, files, endedAt: c.endedAt }
  }
  return best ? { agentId: best.agentId, tier: best.tier, files: best.files } : null
}

const fileList = (files: readonly string[]): string => {
  const shown = files.slice(0, 3).map(shortPath)
  return files.length > 3 ? `${shown.join(', ')} and ${files.length - 3} more` : shown.join(', ')
}

/** The message the reused helper gets: the new brief, and which of its files changed since it saw them. */
export function followUpText(brief: string, files: readonly string[], changed: readonly string[]): string {
  const lines = [
    `A follow-up task from the lead. model-router passed it to you instead of a new helper because you already have ${fileList(files)} loaded.`,
    '',
    brief.trim(),
  ]
  if (changed.length > 0) {
    lines.push('', `Changed since you last saw them: ${fileList(changed)}. Read these again before you edit them.`)
  }
  return lines.join('\n')
}

/** What the lead reads in place of a new helper's start. */
export function passedOnText(tier: RouterTier, agentId: string, files: readonly string[]): string {
  return `model-router passed this brief to the ${LABEL[tier]} helper that just worked on ${fileList(files)} (agentId ${agentId}) instead of starting a new one, since it still has those files loaded. Nothing failed: its report comes back like any helper's. If this really needs a fresh helper, send the same Agent call again.`
}

export function reusedLog(tier: RouterTier, description: string, files: readonly string[]): string {
  return `↻ ${LABEL[tier]} helper reused for "${clip(description, 50)}": it has ${fileList(files)} loaded`
}
