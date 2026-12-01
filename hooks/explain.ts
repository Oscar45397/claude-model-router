import type { RouterMove } from '../types'
import { LABEL, clip } from './classify'
import { ago } from './report'
import { FAIL_WINDOW, SAME_FAILURE, WINDOW_FAILURES } from './struggle'

/**
 * `/router-ask`: Haiku reads what the router recorded about each move to a
 * stronger model and answers the person's question about it, saying plainly
 * whether the helper was stuck or the work only took long.
 */

/** A move and the session it happened in. */
export type PlacedMove = RouterMove & { where: string }

/** Moves read from other sessions: the last day's. */
export const OTHER_SESSIONS_MS = 24 * 60 * 60 * 1000

/** Moves Haiku reads at most, newest first. */
export const MAX_ASKED = 12

export const DEFAULT_QUESTION =
  'Why did it move work to a stronger model, and was that really needed, or did the task only take a lot of steps or testing?'

const KIND: Record<RouterMove['kind'], string> = {
  'took-over': 'a stuck helper handed over mid-run',
  raised: 'a helper started a tier up',
  suggested: 'a stronger model was suggested',
  expert: 'the reviewer let an expert above the lead run',
  refused: 'the reviewer refused an expert',
  advised: 'a stronger model was asked for a decision; the work stayed on the cheaper model',
}

export const EXPLAIN_SYSTEM = `You explain the decisions of model-router, a Claude Code mod that keeps work on cheap models and moves it to a stronger, pricier model only on evidence. The person wants to know whether a move was really needed, or whether the work only took long, for example a lot of testing.

How the router decides:
- A helper is stuck when the same action failed the same way ${SAME_FAILURE} times with no success of that action in between, or when ${WINDOW_FAILURES} or more of its last ${FAIL_WINDOW} actions failed. Only commands, edits and connector calls count; reads, searches and permission refusals do not. The number of steps never counts.
- A stuck helper hands over to the next tier mid-run (took-over).
- A helper starts a tier up when a similar task needed that tier before (a lesson), or when the lead sent the same task again or said the earlier work was wrong (raised).
- A stronger model is suggested only after several signals add up (suggested).
- An expert above the lead runs only when a reviewer accepts the lead's reason (expert); refused means it did not.
- Before a stuck helper hands over, the router first asks a stronger model for advice and lets the helper try it (advised); a helper or the lead may also ask on its own. Nothing moves up then: a takeover after an advised move means the advice did not get it unstuck.

Answer the question using only the log you are given. For each move that matters, name the rule that fired and the concrete facts: which action failed, how often, and the error. Then give a verdict:
- Needed: the same failure repeated with nothing working in between, or most actions failed.
- Doubtful: the failures look like an ordinary edit-and-test loop (different errors, successes in between), the facts are thin, or a lesson came from a single bad run.
If the log does not show enough to tell, say so. Never invent facts. Plain text, no headings, tables or markdown, under 180 words.`

/** The moves as numbered facts, newest first: what Haiku reads and `/router moves` shows. */
export function movesText(moves: readonly PlacedMove[], now: number): string {
  return moves
    .map((m, i) => {
      const step = m.from ? `${LABEL[m.from]} → ${LABEL[m.to]}` : LABEL[m.to]
      const lines = [
        `${i + 1}. ${ago(m.at, now)}, ${m.where}: ${step} on "${clip(m.task.replace(/\s+/g, ' ').trim(), 70)}" (${KIND[m.kind]})`,
        `   rule: ${m.reason}`,
        ...m.evidence.slice(0, 6).map(e => `   ${clip(e, 300)}`),
      ]
      return lines.join('\n')
    })
    .join('\n')
}

/** The newest moves of this session and, from the last day, of the others. */
export function movesToAsk(
  own: readonly RouterMove[],
  others: readonly { folder: string; updatedAt: number; moves: readonly RouterMove[] }[],
  now: number,
): PlacedMove[] {
  // Newest first, also among moves made in the same moment.
  const placed: PlacedMove[] = [...own].reverse().map(m => ({ ...m, where: 'this session' }))
  for (const r of others) {
    if (now - r.updatedAt > OTHER_SESSIONS_MS) continue
    for (const m of r.moves) if (now - m.at <= OTHER_SESSIONS_MS) placed.push({ ...m, where: `another session (${r.folder})` })
  }
  return placed.sort((a, b) => b.at - a.at).slice(0, MAX_ASKED)
}

export const NOTHING_MOVED =
  'Nothing has moved to a stronger model in this session, or in any other in the last day, so there is nothing to explain. Helpers stay on their tier unless one gets stuck.'
