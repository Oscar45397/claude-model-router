import type { RouterTier } from '../types'
import { LABEL, clip, lower, rank } from './classify'
import { nextTier } from './learn'
import { failuresOf, factsOf } from './struggle'
import type { ActionLog } from './struggle'

/**
 * The advisor: a cheap model asks a stronger one for a decision and carries on
 * itself, instead of the task moving to the stronger model. The stronger model
 * reads only the question, the task and the router's notes on what failed,
 * never the whole conversation, so a question costs a few thousand tokens.
 *
 * Two ways in: a helper (or the lead) calls the `ask` tool, or the router asks
 * on its behalf the first time it looks stuck on a tier, before handing over.
 */

export const ASK_NAME = 'ask'
export const ASK_TOOL = `mcp__model-router__${ASK_NAME}`

/** Questions one helper run, or one lead turn, may put: its own and the router's together. */
export const MAX_ASKS = 2

/** The strongest advisor without `/router up`: a question to Opus costs a few cents. */
export const ADVISOR_CAP: RouterTier = 'opus'

/**
 * Whom a model on `asker` asks: the lead's model when that is stronger, else
 * the next tier up; never above Opus, the lead, or the expert tier `/router up`
 * allows, whichever is highest. Null when nothing above the asker is allowed.
 */
export function advisorTier(asker: RouterTier, lead: RouterTier | null, upTo: RouterTier | null): RouterTier | null {
  let cap = ADVISOR_CAP
  for (const t of [lead, upTo]) if (t && rank(t) > rank(cap)) cap = t
  if (rank(asker) >= rank(cap)) return null
  const want = lead && rank(lead) > rank(asker) ? lead : nextTier(asker)
  return lower(want, cap)
}

export const ASK_DESCRIPTION = `Ask a stronger model for a decision without handing over your task. Use it when you are stuck (the same error keeps coming back, or an approach is not converging) or face a decision you are not confident about (which cause, which approach). It sees only what you send plus the router's notes on your recent actions, not the files or this conversation, so include the exact error and the few lines that matter. It answers with a decision and next steps; then carry on yourself. At most ${MAX_ASKS} questions per task, so never use it for routine steps.`

export const ASK_SCHEMA = {
  type: 'object',
  properties: {
    question: { type: 'string', description: 'The decision or problem, in one or two sentences.' },
    tried: { type: 'string', description: 'What you tried and what happened, with the exact error.' },
    options: { type: 'string', description: 'The options you are choosing between, if any.' },
    context: { type: 'string', description: 'The few lines of code or output the answer depends on. Keep it short.' },
  },
  required: ['question'],
} as const

export const ADVISOR_SYSTEM = `You advise a cheaper model that is working on a task in Claude Code, a coding agent. It keeps the task; you only answer its question. You see only what is below: the task, its question, and the router's notes on its recent actions. You cannot see the files or run anything.

Answer with a decision it can act on:
- The most likely cause, or the better option, and the reason that decides it.
- The next 1 to 4 concrete steps: commands, edits, what to check.
- If the notes are not enough to tell, the one thing to look at that would settle it.
- If the task needs more than a model like it can do, say so in one line starting "Hand it back:".
Keep code to the few lines that matter. Plain text, no headings, under 200 words.`

/** Why a question was put: the model asked, the router saw it stuck, or the person pressed the button. */
export type AskTrigger = 'asked' | 'stuck' | 'button'

export type Consult = {
  asker: RouterTier
  advisor: RouterTier
  /** `helper` or `lead`: whose task it is. */
  who: 'helper' | 'lead'
  /** The brief, or the person's request. */
  task: string
  trigger: AskTrigger
  question: string
  tried?: string
  options?: string
  context?: string
  /** What the router saw it do, on its current tier. */
  log: ActionLog
  /** Files it has open. */
  files: readonly string[]
  /** What showed it stuck, when the router asks on its behalf. */
  stuckReason?: string
}

/** The text a field of the ask tool's input holds, cut to `max`. */
export const fieldOf = (input: Record<string, unknown>, key: string, max: number): string => {
  const v = input[key]
  return typeof v === 'string' ? clip(v.trim(), max) : ''
}

/** The question the router puts when it asks on a stuck model's behalf. */
export const stuckQuestion = (reason: string): string =>
  `It keeps failing (${reason}). What is most likely going wrong, and what should it do next?`

/** What the stronger model reads. */
export function advisorPrompt(c: Consult): string {
  const who = c.who === 'lead' ? `The lead (${LABEL[c.asker]})` : `A ${LABEL[c.asker]} helper`
  const lines = [
    `The task, as ${c.who === 'lead' ? 'the person' : 'the lead'} gave it:`,
    clip(c.task.trim(), 3000),
    '',
    c.trigger === 'asked' ? `${who} asks:` : `${who} looks stuck, so the router asks for it:`,
    `Question: ${c.question}`,
  ]
  if (c.tried) lines.push(`What it tried: ${c.tried}`)
  if (c.options) lines.push(`Options it sees: ${c.options}`)
  if (c.context) lines.push('Relevant lines:', c.context)
  lines.push('', "The router's notes on its recent actions:", ...factsOf(c.log).map(f => `- ${f}`))
  const failures = failuresOf(c.log, 2)
  if (failures.length > 0) lines.push('Latest failures:', ...failures)
  if (c.files.length > 0) lines.push(`Files it has open: ${c.files.slice(0, 12).join(', ')}`)
  return lines.join('\n')
}

/** What the asker reads: the answer, and what happens if it does not help. */
export function adviceText(c: Pick<Consult, 'advisor' | 'trigger' | 'who' | 'stuckReason'>, text: string, canMoveUp: boolean): string {
  const from = LABEL[c.advisor]
  if (c.trigger === 'asked') {
    return `${from} answers (it saw your question and the router's notes, not the files):\n\n${text}`
  }
  const then =
    c.who === 'lead'
      ? 'Try this. If it does not help, tell the person what you tried.'
      : canMoveUp
        ? 'Try this. If you are still stuck, a stronger model takes over.'
        : 'Try this. If you are still stuck, stop and end your reply with HANDOFF: <reason>.'
  return `model-router: you keep failing (${c.stuckReason ?? 'the same way'}), so it asked ${from} before moving this to a stronger model. ${from} saw the task and your recent actions, not the files:\n\n${text}\n\n${then}`
}

/** What the asker reads when it may not ask. */
export function noAdvisorText(asker: RouterTier, isOff: boolean, asks: number): string {
  if (isOff) return 'The advisor is off (/router advisor on turns it on). Decide with what you have, or hand the task back.'
  if (asks >= MAX_ASKS) {
    return `You have asked ${MAX_ASKS} times on this task, the limit. Decide with what you have, or hand the task back.`
  }
  const above = asker === 'fable' ? '' : ' (/router up fable lets it ask Fable)'
  return `You run on ${LABEL[asker]}, the strongest model the router may ask${above}. Decide with what you have.`
}
