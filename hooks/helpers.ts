import type { EngineInterface } from 'claude-code'

import type { EffortLevel, EffortPreset, HelperRole, RouterTier } from '../types'
import { LABEL, rank } from './classify'
import { ASK_TOOL } from './advise'
import { GEMINI, GEMINI_PROMPT } from './gemini'
import { FAMILY, timesCheaper } from './pricing'

export type HelperSpec = Parameters<EngineInterface['agent']['register']>[0]

export const QUICK_FIX = 'quick-fix'
export const WORKER = 'worker'
export const EXPERT = 'expert'
export const QUICK_FIX_TYPE = `model-router:${QUICK_FIX}`
export const WORKER_TYPE = `model-router:${WORKER}`
export const EXPERT_TYPE = `model-router:${EXPERT}`

/** Which helper a subagent type is, if it is one of the router's. */
export function roleOf(subagentType: string): HelperRole | null {
  if (subagentType === QUICK_FIX_TYPE) return 'quick-fix'
  if (subagentType === WORKER_TYPE) return 'worker'
  if (subagentType === EXPERT_TYPE) return 'expert'
  return null
}

/** The model each helper type is registered with: what it runs on when no hook picks another. */
export const REGISTERED_TIER: Record<HelperRole, RouterTier> = {
  'quick-fix': 'haiku',
  worker: 'sonnet',
  expert: 'opus',
  general: 'opus',
}

/**
 * How hard each tier thinks, per preset. Effort moves token use as much as the
 * model does: a low-effort turn makes fewer, more consolidated tool calls and
 * writes less. `balanced` follows each model's sweet spot for agentic coding.
 */
export const EFFORT: Record<EffortPreset, Record<RouterTier, EffortLevel>> = {
  lean: { haiku: 'low', sonnet: 'low', opus: 'low', fable: 'medium' },
  balanced: { haiku: 'low', sonnet: 'medium', opus: 'medium', fable: 'high' },
  thorough: { haiku: 'medium', sonnet: 'high', opus: 'high', fable: 'high' },
}

/** The expert is there for the hardest part, so it thinks a notch harder. */
export const EXPERT_EFFORT: Record<EffortPreset, EffortLevel> = {
  lean: 'medium',
  balanced: 'high',
  thorough: 'xhigh',
}

export function effortFor(role: HelperRole, tier: RouterTier, preset: EffortPreset): EffortLevel {
  return role === 'expert' ? EXPERT_EFFORT[preset] : EFFORT[preset][tier]
}

/** A helper ends its report with this line when it could not finish. */
export const HANDOFF = /^\s*HANDOFF:\s*(.+)$/im

/** What a helper is told about the advisor; the tool answers when the advisor is off. */
const ASK_LINE = `If the same error keeps coming back, or you face a decision you are not sure of, call ${ASK_TOOL} with the question, the exact error and what you tried: a stronger model answers and you carry on. Use it before handing the task back, and at most twice.`

const QUICK_FIX_PROMPT = `You are a quick-fix helper working for a lead agent. You get one small, precisely described change in a codebase, or a short list of them: a typo, a rename, a string, number or color change, an import, a few-line edit, or one obvious command.

How to work:
- Read a file before you edit it. Make exactly the change asked for and nothing else: no refactors, no reformatting, no extra improvements.
- If the brief names a check (a test, a build, a command), run it once after the change.
- If the task turns out bigger or less clear than described, or you cannot find what to change, stop. Do not guess.

Reply in at most three lines per change: what you changed (file and line) and the result of any check.
${ASK_LINE}
If you could not finish, make your last line: HANDOFF: <one-line reason>`

const WORKER_PROMPT = `You are a worker helper for a lead agent. You get one routine, well-scoped task in a codebase: a small feature, a bug with a known cause, tests for existing code, or edits across a few files.

How to work:
- Read the code you touch first and follow the conventions you find there.
- Stay inside the task's scope. Note anything outside it for the lead instead of doing it.
- Verify your work the way the brief says, or with the project's tests or build when it says nothing.

Reply briefly: what you changed (files), how you checked it, and anything the lead should know.
${ASK_LINE}
If you could not finish, make your last line: HANDOFF: <one-line reason>`

const EXPERT_PROMPT = `You are an expert helper for a lead agent that runs on a cheaper model. You get the hardest part of its work: an unclear failure, a tricky design decision, a security or concurrency problem, an algorithm it is unsure of.

How to work:
- Work out what is really going on before you change anything. Read the code involved, reproduce the problem when you can, and check your reasoning against the code rather than assuming.
- Make the change the brief asks for, or, if the brief asks for advice, give a clear recommendation with the reasons that decide it.
- Verify what you did: run the tests, the build, or the reproduction.

Reply with what you found, what you changed (files), how you verified it, and any decision the lead or the user still has to make. Keep it as short as the lead needs to act on it.
If the brief lacks something you need, make your last line: HANDOFF: <what is missing>`

/** The Gemini helper: a Haiku that hands the task to `agy -p` and checks what came back, never doing it itself. */
export function geminiSpec(isBackground: boolean): HelperSpec {
  return {
    name: GEMINI,
    description:
      "Gemini helper through Google's Antigravity CLI: runs on the user's Google AI plan, so it spends no Claude usage. Give it one self-contained task with everything it needs in the brief; the router picks the Gemini model by how hard it is.",
    prompt: GEMINI_PROMPT,
    model: 'haiku',
    effort: 'low',
    disallowedTools: ['Agent', 'Task', 'Edit', 'Write', 'NotebookEdit'],
    ...(isBackground ? ({ background: true } as const) : {}),
  }
}

export function helperSpecs(isBackground: boolean): HelperSpec[] {
  const background = isBackground ? ({ background: true } as const) : {}
  const noNesting = ['Agent', 'Task']
  return [
    {
      name: QUICK_FIX,
      description:
        'Cheap Haiku helper for small, fully specified changes: a typo, a rename, a string, number or color change, an import, a few-line edit, or a short list of such fixes. Give it exact file paths and the exact change.',
      prompt: QUICK_FIX_PROMPT,
      model: 'haiku',
      effort: EFFORT.balanced.haiku,
      disallowedTools: noNesting,
      ...background,
    },
    {
      name: WORKER,
      description:
        'Sonnet helper for one routine, well-scoped task: a small feature, a bug with a known cause, tests for existing code, or edits across a few files. Give it the goal, the files, and how to check the result.',
      prompt: WORKER_PROMPT,
      model: 'sonnet',
      effort: EFFORT.balanced.sonnet,
      disallowedTools: noNesting,
      ...background,
    },
    {
      name: EXPERT,
      description:
        'Strong helper (Opus or Fable, as /router up sets it) for the hardest part of a task when you run on a cheaper model: an unclear failure, a tricky design decision, security, concurrency, a hard algorithm. It costs more than you do, so use it only where you are not confident, with a brief holding all the context it needs.',
      prompt: EXPERT_PROMPT,
      model: 'opus',
      effort: EXPERT_EFFORT.balanced,
      disallowedTools: noNesting,
      ...background,
    },
  ]
}

/** How many times more `strong` costs than `lead` per output token, rounded. */
export const timesDearer = (lead: RouterTier, strong: RouterTier): number =>
  Math.max(1, Math.round(FAMILY[strong].output / FAMILY[lead].output))

/**
 * The system-prompt section that makes the session's model the lead: what to
 * hand off, to which helper, and how. Null when no helper is worth offering.
 * Its text depends only on the lead's tier, the background setting and the
 * expert tier, so it stays the same request after request and the prompt
 * cache holds.
 */
export function delegationSection(
  lead: RouterTier,
  isBackground: boolean,
  upTo: RouterTier | null = null,
  canDelegate = true,
  advisor: RouterTier | null = null,
  geminiLine: string | null = null,
): string | null {
  const cheap: string[] = []
  if (!canDelegate) {
    // No Agent tool: only the note on asking for a stronger model applies.
  } else if (rank(lead) > rank('haiku')) {
    cheap.push(
      `- ${QUICK_FIX_TYPE} (Haiku, about ${timesCheaper(lead, 'haiku')}x cheaper than you): small, fully specified changes. A typo, a rename, a string, number or color change, an import, a few-line edit. One helper can take a short list of them in one brief.`,
    )
  }
  if (canDelegate && rank(lead) > rank('sonnet')) {
    cheap.push(
      `- ${WORKER_TYPE} (Sonnet, about ${timesCheaper(lead, 'sonnet')}x cheaper than you): one routine, well-scoped task. A small feature, a bug with a known cause, tests for existing code, edits across a few files.`,
    )
  }
  if (canDelegate && geminiLine) cheap.push(geminiLine)
  const hasExpert = canDelegate && upTo !== null && rank(upTo) > rank(lead)
  const canAskStronger = rank(lead) < rank('fable')
  if (cheap.length === 0 && !hasExpert && !canAskStronger && !advisor) return null

  const parallel = isBackground
    ? 'Helpers run in the background: send independent ones together, keep working on the hard part, and read their reports as they come back.'
    : 'Send independent ones together in one message so they run side by side.'

  const parts = [`# Delegating to helpers\n\nYou are the lead agent on ${LABEL[lead]}.`]
  const hasHelpers = cheap.length > 0 || hasExpert
  if (cheap.length > 0) {
    parts.push(`Cheaper helpers are available through the Agent tool:
${cheap.join('\n')}

When the work includes such tasks (a typo you spot, items on a todo list, follow-ups after a bigger change), hand them to a helper instead of doing them yourself, and keep the hard, ambiguous or cross-cutting work for yourself. ${parallel}`)
  }
  if (hasExpert && upTo) {
    parts.push(`A stronger helper is available too: ${EXPERT_TYPE} (${LABEL[upTo]}, about ${timesDearer(lead, upTo)}x what you cost). Use it only for the parts you are not confident you can do well yourself: a failure you could not explain after a real attempt, a design decision with lasting consequences, security, concurrency, or a hard algorithm. Do the rest of the work yourself${cheap.length > 0 ? ' or with the cheaper helpers' : ''}, and give the expert a brief with everything it needs, since it sees none of this conversation.

Start every expert brief with the line "Why expert: <what you tried and what specifically is beyond you>". A reviewer checks that line and refuses vague reasons such as "it is complex" or "a stronger model is more capable"; at most two expert runs are allowed per turn.`)
  }
  if (hasHelpers) {
    parts.push(`Write each brief so it stands alone: the exact files, what to change, and how to check it.
Do it yourself instead when the change is quicker to make than to describe, when it touches lines you are editing right now, or when it depends on judgment from this conversation.
Leave the Agent tool's model and effort unset for these helpers: the router picks both.
Before you tell the user something is done, check the helper's report, and the diff when it matters. A report that ends with a HANDOFF line means the helper could not finish: do it yourself or send it to a stronger helper.
A follow-up on files a helper just worked on may be passed to that helper instead of a new one, since it still has them loaded: the Agent call then says so, and the report comes back as usual. When you send work again because a helper got it wrong, say so in the brief, so it goes to a stronger helper instead.`)
  }
  if (advisor) {
    parts.push(`When you are stuck (the same error keeps coming back, an approach is not converging) or face a decision you are not confident about, call ${ASK_TOOL} first: ${LABEL[advisor]} answers from your question, the exact error and the lines you include, and you carry on with the task yourself. It costs a few cents, far less than moving the session to a stronger model. At most two questions per turn; never for routine steps.`)
  }
  if (canAskStronger) {
    parts.push(`If, after a real attempt${advisor ? ` and a question to ${LABEL[advisor]}` : ''}, part of the work is beyond what you can do reliably, say what you tried and what specifically is beyond you, and end your message with the line "Stronger model suggested: <that reason>". The user then sees a suggestion to move up a model. Being more capable is not a reason on its own: most tasks do not need a stronger model, so only do this when you have tried and are stuck.`)
  }

  return parts.join('\n\n')
}
