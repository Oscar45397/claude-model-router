import type { RouterTier } from '../types'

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

export type Verdict = { tier: RouterTier; reason: string }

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
  if (size > 3000) return { tier: 'opus', reason: 'long, detailed task' }
  if (HARD.test(text)) return { tier: 'opus', reason: 'hard kind of task' }
  if (TRIVIAL.test(text) && size < 600) return { tier: 'haiku', reason: 'small mechanical edit' }
  if (MEDIUM.test(text) && size < 1500) return { tier: 'sonnet', reason: 'routine task' }

  return null
}

export const CLASSIFIER_SYSTEM = `You pick the cheapest model tier that will do a task well. The task is a brief a lead coding agent wrote for a subagent.

Tiers:
haiku: trivial, mechanical, fully specified. Fix a typo, rename one thing, change a string, color or number, add or remove an import, a one-line edit, look up one fact, run one obvious command.
sonnet: routine work with some judgment. A small feature or function, tests for existing code, a bug with a clear cause, a focused search or summary, edits across a few files.
opus: hard work. Debugging an unclear failure, multi-file refactors, design or architecture, performance, security, concurrency, broad research, anything ambiguous or high-stakes.
fable: the hardest long-horizon work.

When unsure between two tiers, pick the higher one.
Past lessons, when given, are similar tasks a cheaper model failed at before: for the same kind of task, pick at least the tier a lesson names.

Reply with exactly one line: <tier> | <reason in at most six words>`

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

  return {
    tier: match[1].toLowerCase() as RouterTier,
    reason: clip(reason === '' ? 'classifier pick' : reason, 60),
  }
}
