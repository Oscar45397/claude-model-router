import { clip } from './classify'
import { shortPath } from './reuse'

/**
 * Whether a loop is stuck, as opposed to busy. A big task needs many steps, so
 * the number of steps never counts. What counts is failing at the work:
 *
 * - the same action failing the same way again and again, with no success in
 *   between (a build with the same error, an edit whose text is not there), or
 * - most of its recent actions failing.
 *
 * Only actions that change or run something are judged: shell commands, file
 * edits and writes, and connector tools. Looking around (reads, searches,
 * read-only commands) counts neither way, and nor do refusals that are not the
 * model's doing: a permission prompt, the worktree guard, a blocked sleep, a
 * file that must be read before it is edited.
 */

/** Times the same action must fail the same way, with no success between, to be stuck. */
export const SAME_FAILURE = 3

/** How many recent actions the failure share is read over. */
export const FAIL_WINDOW = 8

/** Failures among the last FAIL_WINDOW actions that are flailing: more than half, so edit-then-build fixing one error at a time never is. */
export const WINDOW_FAILURES = 5

/** Tools whose calls change or run something. Connector tools count too, except the app's own. */
const DOING_TOOLS = new Set(['Bash', 'PowerShell', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit'])

// The router's own ask tool is a question, not an action.
const isDoingTool = (tool: string): boolean =>
  DOING_TOOLS.has(tool) ||
  (tool.startsWith('mcp__') && !tool.startsWith('mcp__ccd_') && !tool.startsWith('mcp__model-router__'))

/** Refusals by the harness or the person, not failures of the model: matched at the start of the error only. */
const NOT_THE_MODEL = [
  /isolated in the worktree/i,
  /^\s*(<tool_use_error>)?\s*Blocked\b/i,
  /doesn'?t want to proceed/i,
  /\b(user|person) (denied|rejected|declined)\b/i,
  /permission to use \S+ (has been|was) denied/i,
  /requires? (your )?approval|haven'?t granted it yet/i,
  /has not been read yet|has been (modified|changed) since (it was )?read/i,
  /interrupted by (the )?user|\[request interrupted/i,
]

export function isNotTheModel(text: string): boolean {
  const head = text.slice(0, 400)
  return NOT_THE_MODEL.some(r => r.test(head))
}

/** Keys that are the call's bookkeeping, not its input. */
const NOT_INPUT = new Set(['tool', 'tool_use_id', 'agentId', 'description', 'timeout', 'run_in_background'])

/**
 * The kind of action a shell command is, so the same command run again matches
 * even with other output plumbing: its working segments (not `cd`, without
 * pipes, redirections and leading VAR=value), first three words of each.
 */
export function commandKey(command: string): string {
  const parts = command
    .split(/&&|\|\||;|\n/)
    .map(s => s.split('|')[0]?.trim() ?? '')
    .filter(s => s && !/^cd(\s|$)/.test(s))
    .map(s =>
      s
        .replace(/\s\d?>&?\s*\S+/g, '')
        .split(/\s+/)
        .filter(w => w && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w))
        .slice(0, 3)
        .join(' '),
    )
    .filter(Boolean)
  return parts.join(' && ') || command.trim().slice(0, 60)
}

/** What a failure said, reduced so the same error at a shifted line still matches. */
export function errorSignature(text: string): string {
  const lines = text
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !/^exit code \d+$/i.test(l))
  const line = lines.find(l => /error|fail|not found|cannot|can't|unable|denied|exception|traceback/i.test(l)) ?? lines[0] ?? ''
  return line
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .slice(0, 120)
}

export type Action = {
  key: string
  label: string
  isFailure: boolean
  signature: string
  /** What a failure printed, cut short: what an advisor reads. */
  detail?: string
}

/** How much of a failure's output is kept for the advisor. */
const DETAIL_CHARS = 800

type CallInput = { tool: string } & Record<string, unknown>
type CallOutput = { deny?: string; isError?: true; isReadOnly?: true; text?: string; result?: unknown }

/** The action a tool call was, for judging struggle; null when it says nothing either way. */
export function actionOf(e: CallInput, ran: CallOutput): Action | null {
  if (ran.deny !== undefined || ran.isReadOnly === true || !isDoingTool(e.tool)) return null
  const text = typeof ran.text === 'string' ? ran.text : typeof ran.result === 'string' ? ran.result : ''
  if (ran.isError === true && isNotTheModel(text)) return null

  let key: string
  let label: string
  if ((e.tool === 'Bash' || e.tool === 'PowerShell') && typeof e.command === 'string') {
    key = `${e.tool}:${commandKey(e.command)}`
    label = `\`${clip(commandKey(e.command), 60)}\``
  } else if (typeof e.file_path === 'string' || typeof e.notebook_path === 'string') {
    const path = String(e.file_path ?? e.notebook_path)
    key = `file:${path.trim().toLowerCase()}`
    label = `editing ${shortPath(path)}`
  } else {
    const input = Object.entries(e).filter(([k]) => !NOT_INPUT.has(k))
    key = `${e.tool}:${JSON.stringify(input).slice(0, 200)}`
    label = e.tool.replace(/^mcp__[^_]+__/, '')
  }
  const isFailure = ran.isError === true
  if (!isFailure) return { key, label, isFailure, signature: '' }
  return { key, label, isFailure, signature: errorSignature(text), detail: clip(text.trim(), DETAIL_CHARS) }
}

/** What the router keeps about one loop's recent actions. */
export type ActionLog = {
  /** The last FAIL_WINDOW judged actions: true for a failure. */
  recent: boolean[]
  /** The same last actions in full, for explaining a move up. */
  last: Action[]
  /** Per action and error: how many times in a row it failed that way. A success of the action clears it. */
  repeats: Map<string, { label: string; signature: string; count: number }>
  /** Judged actions this run. */
  judged: number
  /** Judged failures this run. */
  failures: number
}

export const newActionLog = (): ActionLog => ({ recent: [], last: [], repeats: new Map(), judged: 0, failures: 0 })

export function noteAction(log: ActionLog, a: Action): void {
  log.judged += 1
  log.recent.push(a.isFailure)
  if (log.recent.length > FAIL_WINDOW) log.recent.shift()
  log.last.push(a)
  if (log.last.length > FAIL_WINDOW) log.last.shift()
  if (!a.isFailure) {
    for (const id of log.repeats.keys()) if (id.startsWith(`${a.key}\u0000`)) log.repeats.delete(id)
    return
  }
  log.failures += 1
  const id = `${a.key}\u0000${a.signature}`
  log.repeats.set(id, { label: a.label, signature: a.signature, count: (log.repeats.get(id)?.count ?? 0) + 1 })
}

/** What a log shows, in plain words: the facts a move up is explained from. */
export function factsOf(log: ActionLog): string[] {
  const facts = [`${log.judged} action${log.judged === 1 ? '' : 's'} that ran or changed something, ${log.failures} failed`]
  let worst: { label: string; signature: string; count: number } | null = null
  for (const r of log.repeats.values()) if (!worst || r.count > worst.count) worst = r
  if (worst && worst.count >= 2) {
    facts.push(`${worst.label} failed ${worst.count} times in a row the same way: "${clip(worst.signature, 100)}"`)
  }
  if (log.last.length > 0) {
    facts.push(`last ${log.last.length}: ${log.last.map(a => `${a.isFailure ? '✗' : '✓'} ${clip(a.label, 40)}`).join(' · ')}`)
  }
  return facts
}

/** The latest `count` failures with what they printed, oldest first: what an advisor reads. */
export function failuresOf(log: ActionLog, count: number): string[] {
  return log.last
    .filter(a => a.isFailure)
    .slice(-count)
    .map(a => `--- ${a.label} ---\n${a.detail || a.signature || '(no output)'}`)
}

export type Struggle = {
  /** In plain words: what kept failing. */
  reason: string
  /** Plainly stuck: the same failure past SAME_FAILURE, or repeating while most actions fail. Needed to go above the lead's model. */
  isStark: boolean
}

/** Whether the log shows a loop that is stuck; null while it is only busy. */
export function struggleOf(log: ActionLog): Struggle | null {
  let worst: { label: string; count: number } | null = null
  for (const r of log.repeats.values()) if (r.count >= SAME_FAILURE && (!worst || r.count > worst.count)) worst = r
  const failed = log.recent.filter(Boolean).length
  const isFlailing = failed >= WINDOW_FAILURES
  if (!worst && !isFlailing) return null
  const reason = worst
    ? `${worst.label} failed ${worst.count} times the same way`
    : `${failed} of its last ${log.recent.length} actions failed`
  return { reason, isStark: worst !== null && (worst.count > SAME_FAILURE || isFlailing) }
}
