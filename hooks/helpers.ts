import type { EngineInterface } from 'claude-code'

import type { RouterTier } from '../types'
import { LABEL, rank } from './classify'
import { timesCheaper } from './pricing'

export type HelperSpec = Parameters<EngineInterface['agent']['register']>[0]

export const QUICK_FIX = 'quick-fix'
export const WORKER = 'worker'
export const QUICK_FIX_TYPE = `model-router:${QUICK_FIX}`
export const WORKER_TYPE = `model-router:${WORKER}`

/** The tier each helper type starts on. */
export const HELPER_TIER: Record<string, RouterTier> = {
  [QUICK_FIX_TYPE]: 'haiku',
  [WORKER_TYPE]: 'sonnet',
}

/** A helper ends its report with this line when it could not finish. */
export const HANDOFF = /^\s*HANDOFF:\s*(.+)$/im

const QUICK_FIX_PROMPT = `You are a quick-fix helper working for a lead agent. You get one small, precisely described change in a codebase, or a short list of them: a typo, a rename, a string, number or color change, an import, a few-line edit, or one obvious command.

How to work:
- Read a file before you edit it. Make exactly the change asked for and nothing else: no refactors, no reformatting, no extra improvements.
- If the brief names a check (a test, a build, a command), run it once after the change.
- If the task turns out bigger or less clear than described, or you cannot find what to change, stop. Do not guess.

Reply in at most three lines per change: what you changed (file and line) and the result of any check.
If you could not finish, make your last line: HANDOFF: <one-line reason>`

const WORKER_PROMPT = `You are a worker helper for a lead agent. You get one routine, well-scoped task in a codebase: a small feature, a bug with a known cause, tests for existing code, or edits across a few files.

How to work:
- Read the code you touch first and follow the conventions you find there.
- Stay inside the task's scope. Note anything outside it for the lead instead of doing it.
- Verify your work the way the brief says, or with the project's tests or build when it says nothing.

Reply briefly: what you changed (files), how you checked it, and anything the lead should know.
If you could not finish, make your last line: HANDOFF: <one-line reason>`

export function helperSpecs(isBackground: boolean): HelperSpec[] {
  const background = isBackground ? ({ background: true } as const) : {}
  return [
    {
      name: QUICK_FIX,
      description:
        'Cheap Haiku helper for small, fully specified changes: a typo, a rename, a string, number or color change, an import, a few-line edit, or a short list of such fixes. Give it exact file paths and the exact change.',
      prompt: QUICK_FIX_PROMPT,
      model: 'haiku',
      effort: 'low',
      disallowedTools: ['Agent', 'Task'],
      ...background,
    },
    {
      name: WORKER,
      description:
        'Sonnet helper for one routine, well-scoped task: a small feature, a bug with a known cause, tests for existing code, or edits across a few files. Give it the goal, the files, and how to check the result.',
      prompt: WORKER_PROMPT,
      model: 'sonnet',
      disallowedTools: ['Agent', 'Task'],
      ...background,
    },
  ]
}

/**
 * The system-prompt section that makes the session's model the lead: what to
 * hand off, to which helper, and how. Null when no helper is cheaper than the
 * lead. Its text depends only on the lead's tier and the background setting,
 * so it stays the same request after request and the prompt cache holds.
 */
export function delegationSection(lead: RouterTier, isBackground: boolean): string | null {
  if (rank(lead) <= rank('haiku')) return null

  const helpers = [
    `- ${QUICK_FIX_TYPE} (Haiku, about ${timesCheaper(lead, 'haiku')}x cheaper than you): small, fully specified changes. A typo, a rename, a string, number or color change, an import, a few-line edit. One helper can take a short list of them in one brief.`,
  ]
  if (rank(lead) > rank('sonnet')) {
    helpers.push(
      `- ${WORKER_TYPE} (Sonnet, about ${timesCheaper(lead, 'sonnet')}x cheaper than you): one routine, well-scoped task. A small feature, a bug with a known cause, tests for existing code, edits across a few files.`,
    )
  }
  const parallel = isBackground
    ? 'They run in the background: send independent ones together, keep working on the hard part, and read their reports as they come back.'
    : 'Send independent ones together in one message so they run side by side.'

  return `# Delegating to cheaper helpers

You are the lead agent on ${LABEL[lead]}. Cheaper helpers are available through the Agent tool:
${helpers.join('\n')}

When the work includes such tasks (a typo you spot, items on a todo list, follow-ups after a bigger change), hand them to a helper instead of doing them yourself, and keep the hard, ambiguous or cross-cutting work for yourself. ${parallel}

Write each brief so it stands alone, since a helper sees none of this conversation: the exact files, what to change, and how to check it.
Do it yourself instead when the change is quicker to make than to describe, when it touches lines you are editing right now, or when it depends on judgment from this conversation.
Before you tell the user something is done, check the helper's report, and the diff when it matters. A report that ends with a HANDOFF line means the helper could not finish: do it yourself or send it to a stronger helper.`
}
