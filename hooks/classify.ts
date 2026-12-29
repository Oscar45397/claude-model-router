import type { RouterTier } from '../types'
import type { TaskKind } from './kinds'
import { KIND_HELP, isKind, kindByRules } from './kinds'
import { CRITICAL_HELP, isCriticalByRules } from './fallback'

export const TIERS: readonly RouterTier[] = ['haiku', 'sonnet', 'opus', 'fable']

export const LABEL: Record<RouterTier, string> = {
  haiku: 'Haiku',
  sonnet: 'Sonnet',
  opus: 'Opus',
  fable: 'Fable',
}

export const rank = (tier: RouterTier): number => TIERS.indexOf(tier)

/** The tier a model id or alias belongs to, or null for a model this mod does not know. */
export function tierOf(model: string | undefined): RouterTier | null {
  const m = (model ?? '').toLowerCase()
  if (m.includes('haiku')) return 'haiku'
  if (m.includes('sonnet')) return 'sonnet'
  if (m.includes('opus')) return 'opus'
  if (m.includes('fable') || m.includes('mythos')) return 'fable'
  return null
}

export const lower = (a: RouterTier, b: RouterTier): RouterTier => (rank(a) <= rank(b) ? a : b)

export const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max)}…`

/** How hard a brief is, what kind of work it is, and why. */
export type Verdict = { tier: RouterTier; reason: string; kind?: TaskKind; critical?: boolean }

const TRIVIAL =
  /\b(typos?|spelling|misspel\w*|grammar|capitali[sz]\w*|whitespace|indent\w*|trailing (commas?|spaces?|whitespace)|semicolons?|rename|reword|reformat|bump (the )?version|(update|change) (the )?(year|date|copyright)|change (the )?(colou?r|text|label|title|string|wording|font size|placeholder)|remove (the )?(unused|console\.log|print statements?)|add (a )?comment)\b/i

const HARD =
  /\b(architect\w*|system design|redesign|refactor\w*|migrat\w*|race conditions?|deadlocks?|memory leaks?|concurren\w*|performance|optimi[sz]\w*|security|vulnerab\w*|from scratch|(whole|entire) (app|codebase|project|repo|system)|root cause|investigat\w*|intermittent\w*|flaky|deep research|threat model)\b/i

const MEDIUM =
  /\b(implement\w*|add (a|an|support)|write (a |the |some )?(tests?|script|function|docs?|readme)|explain|bugs?|fix\w*|feature|component|endpoint|function|class|script|convert|parse|hook up|search|find|look up|list)\b/i

/**
 * Keyword rules: the fallback when Haiku cannot be asked, and the whole
 * classifier in `rules` mode. Null when they cannot tell.
 */
export function classifyByRules(text: string): Verdict | null {
  const size = text.length
  const kind = kindByRules(text)
  const critical = isCriticalByRules(text)
  if (size > 3000) return { tier: 'opus', reason: 'long, detailed task', kind, critical }
  if (HARD.test(text)) return { tier: 'opus', reason: 'hard kind of task', kind, critical }
  if (TRIVIAL.test(text) && size < 600) return { tier: 'haiku', reason: 'small mechanical edit', kind: 'mechanical', critical }
  if (MEDIUM.test(text) && size < 1500) return { tier: 'sonnet', reason: 'routine task', kind, critical }

  return null
}

export const CLASSIFIER_SYSTEM = `You pick the cheapest model tier that will do a task well. The task is a brief a lead coding agent wrote for a subagent.

Tiers:
haiku: trivial, mechanical, fully specified. Fix a typo, rename one thing, change a string, color or number, add or remove an import, a one-line edit, look up one fact, run one obvious command.
sonnet: well-scoped work, where the goal is clear and there is a way to check the result, even when it takes judgment or many steps. A small feature or function, tests for existing code, a bug with a clear cause, a focused search or summary, data analysis, writing content or docs, reading a screenshot or image, running tools through a known procedure, repetitive checking of many items, edits across a few files.
opus: hard or open-ended work, where the way there has to be worked out. Debugging an unclear failure, large or multi-file refactors, design or architecture, performance, security, concurrency, broad research, long autonomous runs, designing a new interface or visual, work that hangs on fine detail in charts, diagrams, drawings or 3D, operating a desktop or browser app through its screen, multi-step business workflows across systems, anything ambiguous or high-stakes.
fable: the hardest long-horizon work.

A long brief that spells everything out can still be sonnet; a short one that leaves the approach open can be opus.
When unsure between two tiers, pick the higher one.
Past lessons, when given, are similar tasks a cheaper model failed at before: for the same kind of task, pick at least the tier a lesson names.

Also name the kind of work, the one that fits best.
${KIND_HELP}

${CRITICAL_HELP}

Reply with exactly one line: <tier> | <kind> | <importance> | <reason in at most six words>`

export type Hint = { text: string; minTier: RouterTier; why: string }

export function classifierPrompt(task: string, hints: readonly Hint[] = []): string {
  const lessons =
    hints.length > 0
      ? `Past lessons:\n${hints
          .map(h => `- "${clip(h.text, 120)}" needed at least ${h.minTier} (${h.why})`)
          .join('\n')}\n\n`
      : ''

  return `${lessons}Task:\n${clip(task, 4000)}\n\nWhich tier?`
}

const VERDICT = /\b(haiku|sonnet|opus|fable)\b\s*[|:\-–—]?\s*(.*)/i

export function parseVerdict(reply: string): Verdict | null {
  const match = VERDICT.exec(reply)
  if (!match?.[1]) return null
  const reason = (match[2] ?? '').split('\n')[0]?.trim().replace(/[.]+$/, '') ?? ''

  // `<tier> | <kind> | <importance> | <reason>`; an older reply without a kind or importance still parses.
  let rest = reason
  const take = (accept: (word: string) => boolean): string | undefined => {
    const m = /^([a-z]+)\s*(?:[|:\-–—]\s*(.*))?$/i.exec(rest)
    const word = m?.[1]?.toLowerCase()
    if (!word || !accept(word)) return undefined
    rest = (m?.[2] ?? '').trim()
    return word
  }
  const named = take(isKind)
  const kind = isKind(named) ? named : undefined
  const importance = take(w => w === 'critical' || w === 'normal')
  return {
    tier: match[1].toLowerCase() as RouterTier,
    reason: clip(rest === '' ? 'classifier pick' : rest, 60),
    ...(kind ? { kind } : {}),
    ...(importance ? { critical: importance === 'critical' } : {}),
  }
}

/** The line an expert brief must carry: why a stronger model is needed. */
export const WHY_EXPERT = /^\s*Why expert:\s*(.{15,})$/im

/**
 * The reviewer an expert spawn has to pass. It leans the other way from the
 * tier classifier: when unsure, it refuses, since a stronger model always
 * sounds like a good idea to the model asking for it.
 */
export function judgeSystem(lead: RouterTier, up: RouterTier, times: number): string {
  return `You review a lead coding agent's request to hand a task to a more expensive model. The lead runs on ${LABEL[lead]}; the expert runs on ${LABEL[up]}, about ${times}x the cost.

Approve only when the brief gives a concrete reason a stronger model is needed:
- a real attempt that failed: what was tried and what went wrong, or
- a problem that is hard in a specific way: an unexplained failure, concurrency, security, a design decision with lasting consequences, a hard algorithm.

Refuse when the reason is generic ("it is complex", "to be safe", "a stronger model is more capable", "for best results"), when the task is routine, or when the lead has not tried it. When unsure, refuse.

Reply with exactly one line: approve | <reason in at most eight words>, or refuse | <what is missing, in at most twelve words>`
}

export type Judgement = { isApproved: boolean; reason: string }

const JUDGEMENT = /\b(approve|refuse|deny)\b\s*[|:\-–—]?\s*(.*)/i

export function parseJudgement(reply: string): Judgement | null {
  const match = JUDGEMENT.exec(reply)
  if (!match?.[1]) return null
  const reason = (match[2] ?? '').split('\n')[0]?.trim().replace(/[.]+$/, '') ?? ''
  return { isApproved: match[1].toLowerCase() === 'approve', reason: clip(reason || 'no reason given', 80) }
}

const ATTEMPT =
  /\b(tried|attempt\w*|failed|fails|still|can'?t explain|couldn'?t|could not|unable|error|errors|broke|regress\w*|reproduc\w*)\b/i

/** The reviewer's stand-in when Haiku cannot be asked: a hard kind of task, or a described attempt. */
export function judgeByRules(why: string): Judgement {
  if (HARD.test(why) || ATTEMPT.test(why)) return { isApproved: true, reason: 'names a hard problem or a failed attempt' }
  return { isApproved: false, reason: 'say what you tried and why it is beyond you' }
}
