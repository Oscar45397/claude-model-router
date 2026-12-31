import type { EngineInterface } from 'claude-code'

import type { EffortLevel, EffortPreset, HelperRole, RouterTier } from '../types'
import { LABEL, rank } from './classify'
import { ASK_TOOL } from './advise'
import { GEMINI, GEMINI_PROMPT, GEMINI_TYPE } from './gemini'
import { breakEvenSteps, kTokens, rereadUsd } from './economics'
import { FAMILY, formatUsd } from './pricing'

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

/** A line that begins with HANDOFF but says there is nothing to hand back ("none needed; the run succeeded"). */
export const NO_HANDOFF = /^\W*(none\b(?! of)|n\/a\b|not (needed|required|applicable)\b|no (hand-?(off|back)|need)\b|nothing (to hand|left|needed)\b)/i

/** Why a helper handed its task back; null when it did not. */
export function handoffOf(answer: string): string | null {
  const why = HANDOFF.exec(answer)?.[1]?.trim()
  return why && !NO_HANDOFF.test(why) ? why : null
}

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

/**
 * Where a helper compacts its own conversation. Every request re-reads the
 * conversation, so a helper left to grow pays for it on each step: replaying
 * real runs (bench/simulate_compaction.py) put the cheapest window between
 * 200K and 300K tokens. Haiku's price rises fivefold past 100K, so it stays under.
 */
export const HELPER_WINDOW = 200_000
export const HAIKU_WINDOW = 100_000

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
    autoCompactWindow: HAIKU_WINDOW,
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
      autoCompactWindow: HAIKU_WINDOW,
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
      autoCompactWindow: HELPER_WINDOW,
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
      autoCompactWindow: HELPER_WINDOW,
      ...background,
    },
  ]
}

/** How many times more `strong` costs than `lead` per output token, rounded. */
export const timesDearer = (lead: RouterTier, strong: RouterTier): number =>
  Math.max(1, Math.round(FAMILY[strong].output / FAMILY[lead].output))

/** A brief that starts with this line keeps the model the lead named for a general-purpose subagent. */
export const NEEDS_MODEL = /^\s*Needs\s+(haiku|sonnet|opus|fable)\b\s*:\s*\S/i

/** What the lead's notes are built from: its model, how long its conversation is, and what is on. */
export type NoteInput = {
  lead: RouterTier
  /** The lead's own model id, for its prices. */
  leadModel: string
  /** Tokens in the lead's conversation now. */
  context: number
  /** What a cache write costs the lead, as a multiple of its input price. */
  write: number
  isBackground: boolean
  /** Whether the lead has the Agent tool. */
  canDelegate: boolean
  upTo: RouterTier | null
  advisor: RouterTier | null
  geminiLine: string | null
  /** The router sorts general-purpose subagents by their brief, and those the lead names a model for. */
  sortsGeneral: boolean
  sortsNamed: boolean
}

const hasExpertFor = (i: Pick<NoteInput, 'canDelegate' | 'upTo' | 'lead'>): boolean =>
  i.canDelegate && i.upTo !== null && rank(i.upTo) > rank(i.lead)

const perRequest = (i: Pick<NoteInput, 'leadModel' | 'context'>): string => formatUsd(rereadUsd(i.leadModel, i.context))

function expertText(i: NoteInput, hasCheap: boolean): string | null {
  const up = i.upTo
  if (!up || !hasExpertFor(i)) return null
  return `A stronger helper is available: ${EXPERT_TYPE} (${LABEL[up]}, about ${timesDearer(i.lead, up)}x what you cost). Use it only for the parts you are not confident you can do well yourself: a failure you could not explain after a real attempt, a design decision with lasting consequences, security, concurrency, or a hard algorithm. Do the rest yourself${hasCheap ? ' or with the cheaper helpers' : ''}, and give the expert a brief with everything it needs, since it sees none of this conversation.
Start every expert brief with the line "Why expert: <what you tried and what specifically is beyond you>". A reviewer checks that line and refuses vague reasons such as "it is complex" or "a stronger model is more capable"; at most two expert runs are allowed per turn.`
}

const advisorText = (advisor: RouterTier): string =>
  `When you are stuck (the same error keeps coming back, an approach is not converging) or face a decision you are not confident about, call ${ASK_TOOL} first: ${LABEL[advisor]} answers from your question, the exact error and the lines you include, and you carry on with the task yourself. It costs a few cents, far less than moving the session to a stronger model. At most two questions per turn; never for routine steps.`

const strongerText = (advisor: RouterTier | null): string =>
  `If, after a real attempt${advisor ? ` and a question to ${LABEL[advisor]}` : ''}, part of the work is beyond what you can do reliably, say what you tried and what specifically is beyond you, and end your message with the line "Stronger model suggested: <that reason>". The user then sees a suggestion to move up a model. Being more capable is not a reason on its own: most tasks do not need a stronger model, so only do this when you have tried and are stuck.`

const HEAD = 'model-router (a note for you, the lead agent; the user does not see it).'

/** Below this the briefing names no token count or price for the conversation. */
const BRIEF_FIGURES_FROM = 20_000

/**
 * What the lead reads beside its first prompt: only what holds whatever the
 * size of its conversation. The expert the person turned on, the advisor, and
 * how to say a stronger model is needed. Null on a lead none of that applies
 * to, so most Fable sessions start with no note at all.
 */
export function leadNoteText(i: NoteInput): string | null {
  const parts: string[] = []
  const expert = expertText(i, false)
  if (expert) parts.push(expert)
  if (i.advisor) parts.push(advisorText(i.advisor))
  if (rank(i.lead) < rank('fable')) parts.push(strongerText(i.advisor))
  return parts.length === 0 ? null : `${HEAD}\n\n${parts.join('\n\n')}`
}

/** The cheaper helpers a lead on `i.lead` can use, each with the point from which it pays. */
function cheapLines(i: NoteInput): string[] {
  const lines: string[] = []
  if (!i.canDelegate) return lines
  if (rank(i.lead) > rank('haiku')) {
    const from = breakEvenSteps(i.lead, 'haiku', i.context, i.write)
    lines.push(
      `- ${QUICK_FIX_TYPE} (Haiku): small, fully specified changes, best as a short list in one brief: typos, renames, string, number or color changes, imports, few-line edits.${from ? ` Cheaper than doing it yourself from about ${from} requests of your own.` : ''}`,
    )
  }
  if (rank(i.lead) > rank('sonnet')) {
    const from = breakEvenSteps(i.lead, 'sonnet', i.context, i.write)
    lines.push(
      `- ${WORKER_TYPE} (Sonnet): one routine, well-scoped task: a small feature, a bug with a known cause, tests for existing code, edits across a few files, or reading and searching a lot of code, logs or docs for a short answer.${from ? ` Cheaper from about ${from} requests of your own.` : ''}`,
    )
  }
  if (i.geminiLine) lines.push(i.geminiLine)
  return lines
}

/**
 * The lead's briefing on handing work off, given once its conversation is
 * long enough for that to pay. It reaches the lead beside a prompt or a tool
 * result, at the end of the conversation, so the system prompt and the prompt
 * cache stay exactly as they were. Null when no cheaper helper exists for it.
 */
export function briefingText(i: NoteInput): string | null {
  const cheap = cheapLines(i)
  if (cheap.length === 0) return null
  const parallel = i.isBackground
    ? 'Send independent helpers together in one message: they run in the background, so keep working on the hard part and read their reports as they come back.'
    : 'Send independent helpers together in one message so they run side by side.'
  // With `/router at always` the briefing can come while the conversation is still short: no figures then, they would read as zero.
  const opening =
    i.context >= BRIEF_FIGURES_FROM
      ? `This conversation is now about ${kTokens(i.context)} tokens, and every request you make re-reads all of it: about ${perRequest(i)} a request on ${LABEL[i.lead]} before it does anything, and what a tool returns stays in it for the rest of the session. A helper starts from an empty conversation on a cheaper model, so from here on handing work off saves usage when the work takes more than a few requests.`
      : `Every request you make re-reads this whole conversation, and what a tool returns stays in it for the rest of the session. A helper starts from an empty conversation on a cheaper model, so handing work off saves usage when the work takes more than a few requests, and more the longer this session runs.`
  const parts = [
    `${HEAD} ${opening} Through the Agent tool:
${cheap.join('\n')}`,
    `Keep for yourself what takes one or two tool calls, lines you are editing right now, and anything that depends on judgment from this conversation: a hand-off costs you a brief, a report to read and a check, so it does not pay for a single small edit.`,
    `How: write each brief so it stands alone (the exact files, what to change, how to check it). ${parallel} Leave the Agent tool's model and effort unset for these helpers: the router picks both. Check a helper's report, and the diff when it matters, before you tell the user something is done. A report that ends with a HANDOFF line means the helper could not finish: do it yourself or send it to a stronger helper. When you send work again because a helper got it wrong, say so in the brief.
A subagent pays for its own conversation on every request too, so give separate parts of a big job to separate helpers rather than one that runs for hundreds of steps.`,
  ]
  if (i.sortsGeneral) {
    parts.push(
      `For general-purpose subagents the router reads the brief and starts them on the cheapest model that fits${i.sortsNamed ? ', also when you name a model, and never above the one you named' : ''}; one that gets stuck moves up by itself.${i.sortsNamed ? ' If a subagent really needs a particular model, start its brief with "Needs <model>: <reason>" and the router leaves it alone.' : ''}`,
    )
  }
  const expert = expertText(i, true)
  if (expert) parts.push(expert)
  if (i.advisor) parts.push(advisorText(i.advisor))
  if (rank(i.lead) < rank('fable')) parts.push(strongerText(i.advisor))
  return parts.join('\n\n')
}

/** A short reminder once the conversation has grown a good deal since the briefing: the numbers moved. */
export function reminderText(i: NoteInput): string | null {
  if (!i.canDelegate || rank(i.lead) <= rank('haiku')) return null
  const haiku = breakEvenSteps(i.lead, 'haiku', i.context, i.write)
  const sonnet = rank(i.lead) > rank('sonnet') ? breakEvenSteps(i.lead, 'sonnet', i.context, i.write) : null
  const helpers = [
    sonnet ? `${WORKER_TYPE} (Sonnet) is the cheaper way for work you would spend about ${sonnet} or more requests on` : null,
    haiku ? `${QUICK_FIX_TYPE} (Haiku) for a list of small edits (from about ${haiku} requests)` : null,
    i.geminiLine ? `${GEMINI_TYPE} for self-contained tasks, on the user's Google plan` : null,
  ].filter((t): t is string => t !== null)
  if (helpers.length === 0) return null
  return `${HEAD} This conversation has grown to about ${kTokens(i.context)} tokens: each request of yours now costs about ${perRequest(i)} before it does anything. ${helpers.join(', ')}. A helper that reads or searches for you also keeps what it reads out of this conversation.`
}

/** What the lead reads on an Agent call whose named model the router lowered. */
export function loweredText(named: RouterTier, ran: RouterTier, reason: string): string {
  return `model-router: this subagent runs on ${LABEL[ran]} instead of the ${LABEL[named]} you named, because its brief reads as work ${LABEL[ran]} does well (${reason}). It moves up to ${LABEL[named]} by itself if it gets stuck. To keep a named model, start the brief with "Needs ${named}: <reason>".`
}
