import { atom, read, update } from 'claude-code'
import type { AgentSpawnInput, AgentSpawnResult, EngineInterface, Register } from 'claude-code'
import { kindByRules } from './kinds'
import type { TaskKind } from './kinds'
import {
  addRouteLesson,
  addToLedger,
  bestClaudeTier,
  familyLabel,
  familyOf,
  isRouteLesson,
  nudgeText,
  noteRouteSuccess,
  isFairLesson,
  pickAgyModel,
  readLedger,
  routeOfAgy,
  routeOfClaude,
  strengthsText,
  usageText,
} from './routes'
import type { Ledger, RouteLesson } from './routes'
import {
  agyDetails,
  claudeHelperFor,
  continueNote,
  isGoogleOut,
  isClaudeOut,
  isCriticalByRules,
  isCutOff,
  isQuotaText,
  isThirdPartyLimit,
  isThirdPartyOut,
  markClaude,
  markGoogle,
  markThirdParty,
  outUntil,
  pruneExhausted,
  readExhausted,
} from './fallback'
import type { Exhausted, Interrupted } from './fallback'

import type {
  EffortPreset,
  GeminiState,
  HelperOutcome,
  HelperRole,
  RouterAnswer,
  RouterLast,
  RouterLesson,
  RouterMove,
  RouterSessionRecord,
  RouterSettings,
  RouterStats,
  RouterSuggestion,
  RouterTier,
} from '../types'
import {
  CLASSIFIER_SYSTEM,
  LABEL,
  WHY_EXPERT,
  classifierPrompt,
  classifyByRules,
  clip,
  judgeByRules,
  judgeSystem,
  lower,
  parseJudgement,
  parseVerdict,
  rank,
  tierOf,
} from './classify'
import type { Hint, Judgement, Verdict } from './classify'
import {
  findAgyArgv,
  FIND_PYTHON,
  GEMINI_TYPE,
  INSTALL_COMMAND,
  NO_GEMINI,
  agyCommand,
  agyRunSettings,
  canStream,
  geminiLine,
  geminiStatusText,
  installArgv,
  labelOf,
  parseAgyRun,
  resultPathOf,
  MCP_RECIPES,
  connectorsText,
  withMcpAllow,
  parseAgyClaude,
  parseMcpList,
  parseModels,
  pickGeminiModel,
  wrapBrief,
} from './gemini'
import type { AgyRun } from './gemini'
import {
  CARD_ID,
  addRun,
  agentFileName,
  buildUsageCard,
  dayOf,
  finalActivity,
  finalStatus,
  newRecord,
  readUsage,
  tokensOf,
} from './gemini-overlay'
import type { GeminiRun, UsageFile } from './gemini-overlay'
import {
  EXPERT_TYPE,
  NEEDS_MODEL,
  QUICK_FIX_TYPE,
  REGISTERED_TIER,
  WORKER_TYPE,
  briefingText,
  effortFor,
  geminiSpec,
  handoffOf,
  helperSpecs,
  leadNoteText,
  loweredText,
  reminderText,
  roleOf,
  timesDearer,
} from './helpers'
import type { NoteInput } from './helpers'
import {
  EXTRA_LEAD_REQUESTS,
  WRITE_1H,
  WRITE_5M,
  handOffUsd,
  kTokens,
  leadWouldPayUsd,
  rewriteUsd,
  tokensIn,
} from './economics'
import { KEEP_PROMPT, KEEP_USER_DEFAULT, KEEP_USER_MAX, isCacheHit, keepFor, marginMs } from './keeper'
import {
  FLOOR_SIMILARITY,
  HINT_SIMILARITY,
  HITS_ABOVE_LEAD,
  RESEND_WINDOW_MS,
  RETRY,
  RETRY_WINDOW_MS,
  QUICK_RUN_STEPS,
  SUGGEST_SCORE,
  addLesson,
  isLesson,
  isSameTask,
  leadEvidence,
  matchLessons,
  nextTier,
  noteCleanRun,
  pathsOf,
  pruneLessons,
} from './learn'
import { costOf, formatUsd, promptTokensOf, ratesFor } from './pricing'
import {
  DEFAULT_CACHE_MS,
  cacheMsOf,
  contextOf,
  followUpText,
  hasPath,
  isFailedResend,
  isRedo,
  normalPath,
  passedOnText,
  pickHelper,
  reusedLog,
  shortPath,
  touchOf,
} from './reuse'
import {
  ADVISOR_SYSTEM,
  ASK_DESCRIPTION,
  ASK_NAME,
  ASK_SCHEMA,
  ASK_TOOL,
  MAX_ASKS,
  adviceText,
  advisorPrompt,
  advisorTier,
  fieldOf,
  noAdvisorText,
  stuckQuestion,
} from './advise'
import type { Consult } from './advise'
import { DEFAULT_QUESTION, EXPLAIN_SYSTEM, NOTHING_MOVED, movesText, movesToAsk } from './explain'
import {
  MAX_MOVES,
  MAX_SESSIONS,
  SAVE_EVERY_MS,
  emptyTiers,
  fileOf,
  folderLabel,
  readRecord,
  sessionsText,
  summaryText,
} from './report'
import type { RunningRow } from './report'
import { isCardShowing, newCardMemory, refreshCard, removeCard } from './overlay'
import type { CardMemory } from './overlay'
import { actionOf, factsOf, newActionLog, noteAction, struggleOf } from './struggle'
import type { ActionLog } from './struggle'

const DEFAULT_SETTINGS: RouterSettings = {
  enabled: true,
  routeGeneral: true,
  classifier: 'ai',
  upTo: null,
  effort: 'balanced',
  advisor: true,
  gemini: true,
  briefAt: 100_000,
  routeNamed: true,
  warm: KEEP_USER_DEFAULT,
}
const EMPTY_STATS: RouterStats = {
  sent: 0,
  byTier: { haiku: 0, sonnet: 0, opus: 0, fable: 0 },
  raised: 0,
  refused: 0,
  reused: 0,
  advised: 0,
  savedUsd: 0,
  spentUsd: 0,
  pings: 0,
  kept: 0,
  keptUsd: 0,
  lowered: 0,
  savedByTier: emptyTiers(),
  tokensByTier: emptyTiers(),
}

// Change a tag when that value's fields change: an earlier version's value
// outlives a reload, and the tag makes the new code read it as the initial.
const settingsAtom = atom({ plugin: 'model-router', key: 'settings' } as const, DEFAULT_SETTINGS, {
  shape: 'settings-6',
})
const lastAtom = atom({ plugin: 'model-router', key: 'last' } as const, null, { shape: 'last-3' })
const statsAtom = atom({ plugin: 'model-router', key: 'stats' } as const, EMPTY_STATS, {
  shape: 'stats-7',
})
const suggestionAtom = atom({ plugin: 'model-router', key: 'suggestion' } as const, null, {
  shape: 'suggestion-1',
})
const lessonCountAtom = atom({ plugin: 'model-router', key: 'lessonCount' } as const, 0)
const runningAtom = atom({ plugin: 'model-router', key: 'running' } as const, 0)
const NO_MOVES: RouterMove[] = []
const movesAtom = atom({ plugin: 'model-router', key: 'moves' } as const, NO_MOVES, { shape: 'moves-1' })
const NO_ANSWER: RouterAnswer | null = null
const answerAtom = atom({ plugin: 'model-router', key: 'answer' } as const, NO_ANSWER, { shape: 'answer-1' })
const geminiAtom = atom({ plugin: 'model-router', key: 'gemini' } as const, NO_GEMINI, { shape: 'gemini-1' })

const SETTINGS_KEY = 'settings'
const LESSONS_KEY = 'lessons'
/** The Antigravity CLI as last found, so a new session offers Gemini from its first prompt. */
const GEMINI_KEY = 'gemini'
const ROUTE_LESSONS_KEY = 'routeLessons'
const LEDGER_KEY = 'ledger'
const EXHAUSTED_KEY = 'exhausted'
/** How long a run cut off by a usage limit waits to be continued. */
const INTERRUPTED_MS = 24 * 60 * 60 * 1000

/** The lead is reminded once its conversation has doubled since it was last told, and grown at least this much. */
const REMIND_MIN_GROWTH = 100_000

/** The person named a model in a prompt: a model the lead then names for a subagent may be their wish. */
const MODEL_WORD = /\b(opus|fable|sonnet|haiku|mythos)\b/i
const SUBAGENT_WORD = /\b(sub-?agents?|agents?|helpers?|workers?)\b/i

/** Expert runs the lead may start in one turn. */
const MAX_EXPERTS_PER_TURN = 2

/** The advisor's reply cap, thinking included, and how long it may take. */
const ADVICE_TOKENS = 3000
const ADVICE_TIMEOUT_MS = 90_000

/** A question put to a stronger model on a loop's behalf, and what showed it stuck. */
type Advice = { tier: RouterTier; reason: string }

// Prompts from these are not the person's own, so they never count as a retry.
const SKIPPED_ORIGINS = new Set([
  'task-notification',
  'scheduled-trigger',
  'peer',
  'peer-send-message',
  'projects-relay',
  'channel',
  'plugin',
])

/** One helper the router is watching, from its spawn to the end of its run. */
type Dispatch = {
  agentId: string
  role: HelperRole
  task: string
  description: string
  parentModel: string
  parentTier: RouterTier
  /** The model its work is priced against: the lead's, or for a sorted subagent the one it would have run on. */
  baseModel: string
  /** The tier it may reach by being stuck: the lead's, or the model the lead named for it. */
  cap: RouterTier
  /** The highest tier this helper may reach: the lead's, the model the lead named, or the expert tier when that is on. */
  ceiling: RouterTier
  /** The tier it runs on now. */
  tier: RouterTier
  /** The tier that got stuck, once a stronger one took over. */
  struggled: RouterTier | null
  /** What showed it was stuck on that tier. */
  struggledWhy: string | null
  /** Its recent actions on the tier it runs on now: what shows it stuck, never how many steps it took. */
  actions: ActionLog
  /** Whether a lesson lifted it, so a clean run counts toward lowering that lesson. */
  isLiftedByLesson: boolean
  steps: number
  isLearned: boolean
  /** When its current run started. */
  startedAt: number
  endedAt: number | null
  /** Its last run ended with no struggle, hand-back or error, and no brief since said it was wrong. */
  isClean: boolean
  /** Files it has in context: named in its briefs, read or edited (normalised paths). */
  loaded: Set<string>
  /** Of those, the ones another loop edited since. */
  changed: Set<string>
  /** The context its last step carried. */
  context: number
  /** How long its prompt cache lasts, from what its steps wrote. */
  cacheMs: number
  /** Questions put to a stronger model this run, its own and the router's. */
  asks: number
  /** The tier the router last asked for advice on, so it asks once per tier before a takeover. */
  advisedOn: RouterTier | null
  /** That advice, for explaining a takeover that came anyway. */
  advice: Advice | null
  /** A question is in flight. */
  isAsking: boolean
  /** What kind of work it is, for the usage record. */
  kind: TaskKind
  /** Tokens its steps processed, for the usage record. */
  tokens: number
  /** Its run was cut off by a Claude usage limit: no lesson, and the next model continues it. */
  cutByLimit: boolean
  /** Its first prompt (system prompt, tools and brief), which the lead would never have paid for; null before its first request. */
  basePrompt: number | null
  /** What its work has added to its conversation since: what the lead's own would have grown by. */
  grown: number
}

/** The cache keeper's wait: from the lead's last request to its next. */
type Keeper = {
  timer: { cancel: () => void } | null
  /** Pings made in this wait: while the lead was sure to go on, and while only the person could continue. */
  sure: number
  user: number
  /** When the cache would have lapsed had the keeper done nothing; null before its first ping. */
  lapseAt: number | null
  /** When it lapses now, by the keeper's last ping. */
  aliveUntil: number
  isPinging: boolean
  /** A ping was not served from the cache: the keeper costs more than it saves here, so it stays off for this session. */
  isOff: boolean
}

/** An Antigravity run: its brief, kind and model, until its outcome is recorded. */
type AgyDispatch = {
  task: string
  kind: TaskKind
  model: string
  endedAt: number | null
  isOk: boolean | null
  isLearned: boolean
  /** The Google quota ran out mid-run: no lesson against the model, and the next model continues it. */
  quotaCut: boolean
  /** It ended without saying anything about the model (no result, a limit, the clock): sent again, that is no lesson either. */
  isUnjudged?: boolean
}

/** The lead's turn in progress: what the "go stronger?" evidence is read from. */
type LeadTurn = {
  turnId: string
  task: string
  retries: number
  toolCalls: number
  actions: ActionLog
  experts: number
  /** Questions put to a stronger model this turn. */
  asks: number
  /** The advice the router asked for when the lead got stuck this turn. */
  advice: Advice | null
  isAsking: boolean
}

/** What the module keeps between hooks; it starts over at a reload. */
type Memory = {
  dispatches: Map<string, Dispatch>
  isBackground: boolean
  hasHelpers: boolean
  lead: LeadTurn | null
  previousLead: (LeadTurn & { endedAt: number }) | null
  isNextTurnRetry: boolean
  /** Tasks a suggestion was already shown for: one per task. */
  suggested: Set<string>
  /** Briefs passed on to a helper that had their files loaded: the same brief again starts a new helper. */
  redirected: Set<string>
  /** The Agent calls those briefs came in, whose "passed on" answer is not a failed tool call. */
  passedOn: Set<string>
  /** A follow-up sent to a finished helper, until its run starts: the brief, and when it had ended. */
  followUps: Map<string, { brief: string; endedAt: number | null }>
  /** The session's first prompt, for telling sessions apart in /router sessions. */
  firstPrompt: string | null
  /** When this module first saw the session. */
  startedAt: number | null
  /** This session's file as last written. */
  record: RouterSessionRecord | null
  lastSave: number
  /** Where session files go; undefined until looked up, null when there is no home folder. */
  dir: string | null | undefined
  /** Questions from subagents the router does not watch, by agent id. */
  otherAsks: Map<string, number>
  /** The next lead turn carries advice the person asked for: it goes on with the same task. */
  isNextTurnAdvice: boolean
  /** Gemini helpers running or run: the Claude tier each stood in for. */
  geminiRuns: Map<string, RouterTier>
  /** Each Gemini run as the claude-overlay shows it, by its helper's agent id. */
  geminiAgents: Map<string, GeminiRun>
  /** A python3 for agy's live filter; null when there is none (or on Windows), undefined until looked for. */
  geminiPython: string | null | undefined
  /** A check or install of the Antigravity CLI in progress. */
  geminiBusy: Promise<void> | null
  /** Each Antigravity run's brief, kind and model family, for lessons per model and the usage record. */
  agyRuns: Map<string, AgyDispatch>
  /** What the lead is told about strengths and the nudge, worked out once a session so the prompt cache holds. */
  geminiExtras: { strengths: string | null; nudge: string | null } | null
  /** Runs a usage limit cut off, by task: the next spawn of the same task continues them. */
  interrupted: Map<string, Interrupted>
  /** Agent calls already moved from one plan to the other: never moved back. */
  rerouted: Set<string>
  /** Gemini helpers whose Haiku checker hit a Claude usage limit. */
  wrapperCut: Set<string>
  /** What the overlay add-on card last wrote (hooks/overlay.tsx). */
  card: CardMemory
  /** The lead's conversation as its last request left it: tokens, the model, and what a cache write costs it. */
  leadContext: number
  leadModel: string | null
  leadWrite: number
  /** A turn of the lead's is in progress. */
  isLeadBusy: boolean
  /** What the lead's first note was written for, so it is given once. */
  noted: string | null
  /** What its briefing was written for, and the size of its conversation when it was last briefed or reminded. */
  briefed: { signature: string; at: number } | null
  /** The person's prompt for this turn names a model, or an earlier one said which model subagents run on: named models stand. */
  turnNamesModel: boolean
  keepsNamed: boolean
  /** What the lead reads on an Agent call whose named model the router lowered, by tool call. */
  lowered: Map<string, string>
  keeper: Keeper
}

const keyOf = (task: string): string => task.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 200)

const ceilingOf = (parentTier: RouterTier, upTo: RouterTier | null): RouterTier =>
  upTo !== null && rank(upTo) > rank(parentTier) ? upTo : parentTier

function readSettings(value: unknown): RouterSettings | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  if (typeof v.enabled !== 'boolean') return null
  const effort: EffortPreset = v.effort === 'lean' || v.effort === 'thorough' ? v.effort : 'balanced'
  return {
    enabled: v.enabled,
    routeGeneral: typeof v.routeGeneral === 'boolean' ? v.routeGeneral : DEFAULT_SETTINGS.routeGeneral,
    classifier: v.classifier === 'rules' ? 'rules' : 'ai',
    upTo: v.upTo === 'opus' || v.upTo === 'fable' ? v.upTo : null,
    effort,
    advisor: typeof v.advisor === 'boolean' ? v.advisor : DEFAULT_SETTINGS.advisor,
    gemini: typeof v.gemini === 'boolean' ? v.gemini : DEFAULT_SETTINGS.gemini,
    briefAt:
      typeof v.briefAt === 'number' && Number.isFinite(v.briefAt) && v.briefAt >= 0 ? Math.round(v.briefAt) : DEFAULT_SETTINGS.briefAt,
    routeNamed: typeof v.routeNamed === 'boolean' ? v.routeNamed : DEFAULT_SETTINGS.routeNamed,
    warm:
      typeof v.warm === 'number' && Number.isFinite(v.warm)
        ? Math.min(KEEP_USER_MAX, Math.max(0, Math.round(v.warm)))
        : DEFAULT_SETTINGS.warm,
  }
}

async function changeSettings(
  $: EngineInterface,
  change: (s: RouterSettings) => RouterSettings,
): Promise<RouterSettings> {
  const next = change(await read($, settingsAtom))
  await update($, settingsAtom, () => next)
  await $.store.set(SETTINGS_KEY, next)
  return next
}

/** Updates the overlay's Model router card, and takes up the overlay's choices for the router's settings. */
async function showCard($: EngineInterface, memory: Memory): Promise<void> {
  await refreshCard(
    $,
    memory.card,
    {
      settings: await read($, settingsAtom),
      stats: await read($, statsAtom),
      running: await read($, runningAtom),
      sessionId: await sessionId($),
      geminiRuns: (await read($, geminiAtom)).runs,
    },
    wanted => changeSettings($, () => wanted),
  )
}

/** The reason old lessons gave for a helper that only ran long. */
const RAN_LONG = /ran out of steps/i

async function loadLessons($: EngineInterface): Promise<RouterLesson[]> {
  const stored = await $.store.get(LESSONS_KEY)
  // Before 0.5.0 a helper that only ran long was taken over and taught a lesson; those lessons were wrong.
  return Array.isArray(stored) ? stored.filter(isLesson).filter(l => !RAN_LONG.test(l.why)) : []
}

async function saveLessons($: EngineInterface, lessons: RouterLesson[]): Promise<void> {
  await $.store.set(LESSONS_KEY, lessons)
  await update($, lessonCountAtom, () => lessons.length)
}

/** Records a lesson and resolves how many times it has now been learned. */
async function learn(
  $: EngineInterface,
  task: string,
  struggled: RouterTier,
  minTier: RouterTier,
  why: string,
): Promise<number> {
  const now = await $.clock.now()
  const after = addLesson(pruneLessons(await loadLessons($), now), task, struggled, minTier, why, now)
  await saveLessons($, after)
  const hits = matchLessons(after, task, 0.7)[0]?.lesson.hits ?? 1
  $.ui.log(
    `model-router learned: tasks like "${clip(task.replace(/\s+/g, ' ').trim(), 60)}" need at least ${LABEL[minTier]} (${why})`,
  )
  return hits
}

async function noteLast(
  $: EngineInterface,
  description: string,
  tier: RouterTier,
  outcome: HelperOutcome,
  reason: string,
): Promise<void> {
  const last: RouterLast = { description, tier, outcome, reason }
  await update($, lastAtom, () => last)
}

/** Registers the helper types once the session can take them. */
async function ensureHelpers($: EngineInterface, memory: Memory): Promise<void> {
  if (memory.hasHelpers) return
  try {
    const limits = await $.agent.limits()
    memory.isBackground = limits.isBackgroundEnabled
    for (const spec of helperSpecs(memory.isBackground)) await $.agent.register(spec)
    await $.agent.register(geminiSpec(memory.isBackground))
    memory.hasHelpers = true
  } catch (error) {
    $.ui.log(`model-router: helpers not registered yet (${String(error)})`, { to: 'debug' })
  }
}

async function chargeHaiku($: EngineInterface, usage: Parameters<typeof costOf>[0]): Promise<void> {
  const spent = costOf(usage, 'haiku')
  if (spent > 0) await update($, statsAtom, s => ({ ...s, savedUsd: s.savedUsd - spent, spentUsd: s.spentUsd + spent }))
}

async function classify($: EngineInterface, task: string, hints: readonly Hint[]): Promise<Verdict | null> {
  const settings = await read($, settingsAtom)
  if (settings.classifier === 'rules') return classifyByRules(task)

  const reply = await $.model.complete({
    model: 'haiku',
    system: CLASSIFIER_SYSTEM,
    prompt: classifierPrompt(task, hints),
    maxTokens: 400,
    effort: 'low',
    timeoutMs: 8000,
  })
  await chargeHaiku($, reply.usage)
  if (!reply.isAnswered) return classifyByRules(task)
  return parseVerdict(reply.text) ?? classifyByRules(task)
}

/** The reviewer every expert run must pass: Haiku, refusing when unsure; keyword rules without it. */
async function judgeExpert(
  $: EngineInterface,
  lead: RouterTier,
  up: RouterTier,
  brief: string,
  why: string,
): Promise<Judgement> {
  const settings = await read($, settingsAtom)
  if (settings.classifier === 'rules') return judgeByRules(why)

  const reply = await $.model.complete({
    model: 'haiku',
    system: judgeSystem(lead, up, timesDearer(lead, up)),
    prompt: `Why expert: ${why}\n\nBrief:\n${clip(brief, 4000)}\n\nApprove or refuse?`,
    maxTokens: 400,
    effort: 'low',
    timeoutMs: 8000,
  })
  await chargeHaiku($, reply.usage)
  if (!reply.isAnswered) return judgeByRules(why)
  return parseJudgement(reply.text) ?? judgeByRules(why)
}

async function suggest(
  $: EngineInterface,
  memory: Memory,
  s: RouterSuggestion,
  facts: readonly string[],
): Promise<void> {
  memory.suggested.add(keyOf(s.task))
  await update($, suggestionAtom, () => s)
  await noteMove($, memory, {
    at: await $.clock.now(),
    kind: 'suggested',
    task: s.task,
    from: s.from,
    to: s.to,
    reason:
      s.kind === 'lead'
        ? `your session's model looked stuck: ${s.evidence.join('; ')}`
        : `the ${LABEL[s.from]} helper failed at the highest tier it may use: ${s.evidence.join('; ')}`,
    evidence: [...facts],
  })
  const who = s.kind === 'lead' ? LABEL[s.from] : `The ${LABEL[s.from]} helper`
  $.ui.toast(`${who} looks stuck. A stronger model is suggested above the prompt.`, { timeoutMs: 8000 })
  $.ui.log(
    `⚠ model-router: ${who} looks stuck on "${clip(s.task.replace(/\s+/g, ' ').trim(), 60)}" (${s.evidence.join('; ')}). ${LABEL[s.to]} is suggested.`,
  )
}

async function clearSuggestion($: EngineInterface): Promise<void> {
  await update($, suggestionAtom, () => null)
  await update($, answerAtom, () => null)
}

async function switchModel($: EngineInterface, to: RouterTier): Promise<void> {
  try {
    await $.command.run({ command: 'model', args: to })
    await clearSuggestion($)
  } catch {
    $.ui.toast(`Switch with /model ${to}, or the model picker.`)
  }
}

async function allowExpert($: EngineInterface, to: RouterTier): Promise<void> {
  if (to !== 'opus' && to !== 'fable') return
  await changeSettings($, s => ({ ...s, upTo: to }))
  await clearSuggestion($)
  $.ui.toast(`The ${LABEL[to]} expert is on: the lead can hand it the hardest part, with a reason the reviewer accepts.`)
}

function tierCounts(stats: RouterStats, joiner: string): string {
  return (['haiku', 'sonnet', 'opus', 'fable'] as const)
    .filter(t => stats.byTier[t] > 0)
    .map(t => `${LABEL[t]} ${stats.byTier[t]}`)
    .join(joiner)
}

function bandText(stats: RouterStats, lessonCount: number, last: RouterLast | null, running: number, geminiRuns = 0): string {
  const counts = [tierCounts(stats, ' · '), geminiRuns > 0 ? `Gemini ${geminiRuns}` : ''].filter(Boolean).join(' · ')
  const parts = [`Helpers: ${counts}`]
  if (running > 0) parts.push(`${running} running`)
  if (stats.reused > 0) parts.push(`${stats.reused} reused`)
  if (stats.advised > 0) parts.push(`${stats.advised} advised`)
  if (stats.kept > 0) parts.push(`${stats.kept} cache re-write${stats.kept === 1 ? '' : 's'} avoided`)
  parts.push(stats.savedUsd >= 0 ? `est. saved ${formatUsd(stats.savedUsd)} net` : `est. ${formatUsd(-stats.savedUsd)} more than without`)
  if (lessonCount > 0) parts.push(`${lessonCount} learned`)
  if (last && last.outcome !== 'sent') parts.push(`last: ${LABEL[last.tier]} ${last.reason}`)
  return parts.join(' · ')
}

function statusText(settings: RouterSettings, stats: RouterStats, lessonCount: number): string {
  const tiers = tierCounts(stats, ', ')
  return [
    `Helpers: ${settings.enabled ? 'on' : 'off'} · expert above your model: ${
      settings.upTo ? `up to ${LABEL[settings.upTo]} (reviewed)` : 'off'
    } · advisor: ${settings.advisor ? 'on' : 'off'} · helper effort: ${settings.effort} · lessons learned: ${lessonCount}`,
    `The lead is briefed on handing work off ${
      settings.briefAt > 0
        ? `once its conversation passes ${kTokens(settings.briefAt)} tokens (below that a hand-off rarely pays)`
        : 'from its first prompt'
    }, in a note beside the conversation: the system prompt and the prompt cache are never touched · /router at <n>k | always`,
    `Cache keeper: ${
      settings.warm > 0
        ? `on. Shortly before the lead's prompt cache would lapse, one small request reads it: while a helper runs or the lead is mid-turn, and up to ${settings.warm} time${settings.warm === 1 ? '' : 's'} while the session waits on you`
        : 'off'
    } · /router warm <n> | off`,
    `General-purpose subagents sorted: ${
      settings.routeGeneral
        ? `on (${settings.classifier === 'ai' ? 'Haiku sorts them' : 'keyword rules'}${settings.routeNamed ? ', also those the lead names a model for, never above that model' : ', only those the lead names no model for'})`
        : 'off'
    } · /router named on | off`,
    `This session: ${stats.sent} helper${stats.sent === 1 ? '' : 's'} started${tiers ? ` (${tiers})` : ''}, ${stats.lowered} started below the model the lead named, ${stats.reused} follow-up${stats.reused === 1 ? '' : 's'} passed to a helper that had the files loaded, ${stats.advised} question${stats.advised === 1 ? '' : 's'} to a stronger model, ${stats.raised} moved up a tier, ${stats.refused} expert request${stats.refused === 1 ? '' : 's'} refused, ${stats.pings} cache ping${stats.pings === 1 ? '' : 's'} (${stats.kept} re-write${stats.kept === 1 ? '' : 's'} avoided) · ${
      stats.savedUsd >= 0 ? `est. saved ${formatUsd(stats.savedUsd)} net` : `est. ${formatUsd(-stats.savedUsd)} more than without the router`
    }`,
    settings.advisor
      ? 'Advisor on: a stuck or unsure model asks a stronger one (up to Opus, or the expert tier) for a decision and keeps the task; a stuck helper hands over only if it is still stuck after the advice.'
      : 'Advisor off: a stuck helper hands over to the next tier straight away.',
    `The lead (your session's model) hands small work to ${QUICK_FIX_TYPE} (Haiku) and routine work to ${WORKER_TYPE} (Sonnet)${
      settings.upTo ? `, and the hardest parts to ${EXPERT_TYPE} (${LABEL[settings.upTo]}) when the reviewer agrees` : ''
    }.`,
    `Gemini helper (${GEMINI_TYPE}, Antigravity CLI): ${settings.gemini ? 'on' : 'off'} · /router gemini for details`,
    'Commands: /router (the summary) · status · sessions · moves · usage · on · off · at <n>k · at always · warm <n> · warm off · named on · named off · advisor on · advisor off · up opus · up fable · up off · effort lean · balanced · thorough · general on · general off · ai · rules · gemini on · gemini off · gemini check · gemini install · gemini connectors · lessons · forget · reset · /router-ask <question>',
  ].join('\n')
}

function lessonsText(lessons: readonly RouterLesson[]): string {
  if (lessons.length === 0) {
    return 'No lessons yet. The router learns when a helper gets stuck (the same failure again and again, or most of its actions failing), hands a task back, or the lead sends the same task again or says the work was wrong. Running long teaches nothing.'
  }
  const rows = lessons
    .slice(0, 20)
    .map(l => `- "${clip(l.text, 70)}" → at least ${LABEL[l.minTier]} (${l.why}${l.hits > 1 ? `, ${l.hits}×` : ''})`)
  const more = lessons.length > 20 ? `\n…and ${lessons.length - 20} more.` : ''
  return `Lessons (newest first):\n${rows.join('\n')}${more}\n\nA lesson drops a tier after 3 clean runs, and one seen only once fades after 30 days. /router forget clears them.`
}

async function noteMove($: EngineInterface, memory: Memory, move: RouterMove): Promise<void> {
  await update($, movesAtom, moves => [...moves, move].slice(-MAX_MOVES))
  await saveSession($, memory)
}

const runningCount = (memory: Memory): number => [...memory.dispatches.values()].filter(d => d.endedAt === null).length

async function syncRunning($: EngineInterface, memory: Memory): Promise<void> {
  const running = runningCount(memory)
  if (running !== (await read($, runningAtom))) await update($, runningAtom, () => running)
}

async function sessionId($: EngineInterface): Promise<string> {
  try {
    return await $.session.id()
  } catch {
    return ''
  }
}

/** The folder of session files: one per session, so sessions running at once never overwrite each other. */
async function sessionsDir($: EngineInterface, memory: Memory): Promise<string | null> {
  if (memory.dir === undefined) {
    try {
      const own = await $.env.get('CLAUDE_CONFIG_DIR')
      const home = await homeDir($)
      const config = own || (home ? `${home}/.claude` : '')
      memory.dir = config ? `${config}/model-router/sessions` : null
    } catch {
      memory.dir = null
    }
  }
  return memory.dir
}

/** Writes this session's totals to its own file; `isEnding` marks it ended. Nothing is written before the first helper. */
async function saveSession($: EngineInterface, memory: Memory, isEnding = false): Promise<void> {
  try {
    const stats = await read($, statsAtom)
    const moves = await read($, movesAtom)
    if (stats.sent === 0 && stats.spentUsd === 0 && moves.length === 0) return
    const dir = await sessionsDir($, memory)
    const id = await sessionId($)
    if (!dir || !id) return
    const now = await $.clock.now()
    const path = `${dir}/${fileOf(id)}`
    let before = memory.record?.id === id ? memory.record : null
    if (!before && (await $.fs.exists(path))) {
      const text = await $.fs.read(path)
      before = typeof text === 'string' ? readRecord(JSON.parse(text)) : null
    }
    const record: RouterSessionRecord = {
      v: 1,
      id,
      folder: folderLabel(await $.session.cwd()),
      title: before?.title || clip((memory.firstPrompt ?? '').replace(/\s+/g, ' ').trim(), 80),
      lead: tierOf(await $.session.model()),
      startedAt: before?.startedAt || memory.startedAt || now,
      updatedAt: now,
      endedAt: isEnding ? now : null,
      running: isEnding ? 0 : runningCount(memory),
      stats,
      moves: moves.slice(-MAX_MOVES),
    }
    await $.fs.write(path, JSON.stringify(record))
    memory.record = record
    memory.lastSave = now
  } catch (error) {
    $.ui.log(`model-router: could not save this session's totals (${String(error)})`, { to: 'debug' })
  }
}

/** Every session's file, newest first. */
async function loadSessions($: EngineInterface, memory: Memory): Promise<RouterSessionRecord[]> {
  const dir = await sessionsDir($, memory)
  if (!dir) return []
  let entries: Awaited<ReturnType<EngineInterface['fs']['list']>> = []
  try {
    if (!(await $.fs.exists(dir))) return []
    entries = await $.fs.list(dir)
  } catch {
    return []
  }
  const files = entries
    .filter(f => f.kind === 'file' && f.name.endsWith('.json'))
    .sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0))
    .slice(0, MAX_SESSIONS)
  const records: RouterSessionRecord[] = []
  for (const f of files) {
    try {
      const text = await $.fs.read(`${dir}/${f.name}`)
      const record = typeof text === 'string' ? readRecord(JSON.parse(text)) : null
      if (record) records.push(record)
    } catch {
      // A file another session is writing, or one that is not ours: skipped.
    }
  }
  return records
}

/** Every session with helpers, this one as it stands now. */
async function allSessions($: EngineInterface, memory: Memory, id: string): Promise<RouterSessionRecord[]> {
  await saveSession($, memory)
  const others = (await loadSessions($, memory)).filter(r => r.id !== id)
  return memory.record?.id === id ? [memory.record, ...others] : others
}

/** The subagents of this session running now: the router's helpers with their tier and steps, any other by its type. */
async function runningNow($: EngineInterface, memory: Memory, now: number): Promise<RunningRow[]> {
  let agents: Awaited<ReturnType<EngineInterface['agent']['list']>> = []
  try {
    agents = await $.agent.list()
  } catch {
    agents = []
  }
  const rows: RunningRow[] = []
  for (const a of agents) {
    if (a.kind !== 'local_agent' || (a.taskStatus !== 'running' && a.taskStatus !== 'pending')) continue
    const d = memory.dispatches.get(a.id)
    const tier = tierOf(a.model ?? '')
    rows.push({
      label: d ? LABEL[d.tier] : `${a.type}${tier ? ` (${LABEL[tier]})` : ''}`,
      task: d?.description ?? a.description,
      elapsedMs: now - (d?.startedAt ?? a.startTime),
      steps: d ? d.steps : null,
    })
  }
  // The router's own helpers the engine did not list.
  for (const d of memory.dispatches.values()) {
    if (d.endedAt !== null || agents.some(a => a.id === d.agentId)) continue
    rows.push({ label: LABEL[d.tier], task: d.description, elapsedMs: now - d.startedAt, steps: d.steps })
  }
  return rows
}

async function summary($: EngineInterface, memory: Memory): Promise<string> {
  const id = await sessionId($)
  const sessions = await allSessions($, memory, id)
  const now = await $.clock.now()
  return summaryText({
    settings: await read($, settingsAtom),
    stats: await read($, statsAtom),
    lessonCount: await read($, lessonCountAtom),
    lead: tierOf(await $.session.model()),
    helpersRunning: runningCount(memory),
    running: await runningNow($, memory, now),
    sessions,
    thisId: id,
    now,
  })
}

/** The moves up Haiku would read, newest first, as the router recorded them. */
async function placedMoves($: EngineInterface, memory: Memory) {
  const id = await sessionId($)
  const others = (await loadSessions($, memory)).filter(r => r.id !== id)
  return movesToAsk(await read($, movesAtom), others, await $.clock.now())
}

async function movesList($: EngineInterface, memory: Memory): Promise<string> {
  const moves = await placedMoves($, memory)
  if (moves.length === 0) return NOTHING_MOVED
  return `Moves to a stronger model, newest first, as the router recorded them:\n${movesText(moves, await $.clock.now())}\n\n/router-ask <question> has Haiku explain them.`
}

/** `/router-ask`: Haiku answers a question about the moves up, from what the router recorded and nothing else. */
async function ask($: EngineInterface, memory: Memory, question: string): Promise<string> {
  const moves = await placedMoves($, memory)
  if (moves.length === 0) return NOTHING_MOVED
  const facts = movesText(moves, await $.clock.now())
  const settings = await read($, settingsAtom)
  if (settings.classifier === 'rules') {
    return `Haiku is off (/router rules), so here is what the router recorded:\n${facts}`
  }
  try {
    const reply = await $.model.complete({
      model: 'haiku',
      system: EXPLAIN_SYSTEM,
      prompt: `The router's log, newest first:\n${facts}\n\nThe person asks: ${question.trim() || DEFAULT_QUESTION}`,
      maxTokens: 700,
      effort: 'low',
      timeoutMs: 20_000,
    })
    await chargeHaiku($, reply.usage)
    if (reply.isAnswered && reply.text.trim()) {
      const count = moves.length === 1 ? 'the one move' : `the ${moves.length} latest moves`
      return `${reply.text.trim()}\n\n(Haiku's reading of ${count} the router recorded; /router moves shows them as recorded.)`
    }
  } catch (error) {
    $.ui.log(`model-router: Haiku could not explain (${String(error)})`, { to: 'debug' })
  }
  return `Haiku did not answer, so here is what the router recorded:\n${facts}`
}

/** The suggestion's "Why?" button: the answer shows under the suggestion. */
async function explainSuggestion($: EngineInterface, memory: Memory): Promise<void> {
  await update($, answerAtom, () => ({ question: DEFAULT_QUESTION, text: null }))
  const text = await ask($, memory, DEFAULT_QUESTION)
  await update($, answerAtom, () => ({ question: DEFAULT_QUESTION, text }))
}

const whoAsks = (c: Consult): string => (c.who === 'lead' ? `The ${LABEL[c.asker]} lead` : `The ${LABEL[c.asker]} helper`)

/**
 * Puts one question to a stronger model; resolves its answer, or null when it
 * gave none. What it cost comes off the savings, and the question is recorded
 * as a move that stayed put.
 */
async function consult($: EngineInterface, memory: Memory, c: Consult, description: string): Promise<string | null> {
  const settings = await read($, settingsAtom)
  let text = ''
  try {
    const reply = await $.model.complete({
      model: c.advisor,
      system: ADVISOR_SYSTEM,
      prompt: advisorPrompt(c),
      maxTokens: ADVICE_TOKENS,
      effort: settings.effort === 'thorough' ? 'high' : 'medium',
      timeoutMs: ADVICE_TIMEOUT_MS,
    })
    const spent = costOf(reply.usage, c.advisor)
    const answered = reply.isAnswered && reply.text.trim() !== ''
    await update($, statsAtom, s => ({
      ...s,
      advised: s.advised + (answered ? 1 : 0),
      savedUsd: s.savedUsd - spent,
      spentUsd: s.spentUsd + spent,
    }))
    if (!reply.isAnswered) {
      $.ui.log(`model-router: ${LABEL[c.advisor]} did not answer (${reply.reason})`, { to: 'debug' })
      return null
    }
    text = reply.text.trim()
  } catch (error) {
    $.ui.log(`model-router: could not ask ${LABEL[c.advisor]} (${String(error)})`, { to: 'debug' })
    return null
  }
  if (!text) return null

  const reason =
    c.trigger === 'asked'
      ? `${whoAsks(c).replace(/^The /, 'the ')} asked: "${clip(c.question.replace(/\s+/g, ' '), 160)}"`
      : c.trigger === 'stuck'
        ? `stuck (${c.stuckReason ?? 'its actions kept failing'}), so the router asked ${LABEL[c.advisor]} before moving anything up`
        : `the person asked ${LABEL[c.advisor]} from the suggestion instead of switching models`
  await noteMove($, memory, {
    at: await $.clock.now(),
    kind: 'advised',
    task: description,
    from: c.asker,
    to: c.advisor,
    reason,
    evidence: [...factsOf(c.log), `advice: ${clip(text.replace(/\s+/g, ' '), 300)}`],
  })
  $.ui.log(
    `💬 ${whoAsks(c)} asked ${LABEL[c.advisor]} about "${clip(description.replace(/\s+/g, ' ').trim(), 50)}" and keeps the task · /router moves shows the answer`,
  )
  return text
}

/** The tier a subagent the router does not watch runs on. */
async function agentTier($: EngineInterface, agentId: string): Promise<RouterTier | null> {
  try {
    const agent = (await $.agent.list()).find(a => a.id === agentId)
    return agent?.model ? tierOf(agent.model) : null
  } catch {
    return null
  }
}

/** The `ask` tool: a model asks a stronger one for a decision and keeps its task. */
async function answerAsk($: EngineInterface, memory: Memory, e: { agentId?: string } & Record<string, unknown>): Promise<string> {
  const settings = await read($, settingsAtom)
  const question = fieldOf(e, 'question', 1000)
  if (!question) return 'Put the decision or problem in "question", and the exact error in "tried".'

  const leadTier = tierOf(await $.session.model())
  const d = e.agentId === undefined ? undefined : memory.dispatches.get(e.agentId)
  const isLead = e.agentId === undefined
  const asker = d ? d.tier : isLead ? leadTier : ((await agentTier($, e.agentId ?? '')) ?? leadTier)
  if (!asker) return 'The router cannot tell which model you run on, so it cannot pick a stronger one. Decide with what you have.'
  const lead = d ? d.parentTier : leadTier
  const asks = d ? d.asks : isLead ? (memory.lead?.asks ?? 0) : (memory.otherAsks.get(e.agentId ?? '') ?? 0)
  const advisor = settings.advisor && asks < MAX_ASKS ? advisorTier(asker, lead, settings.upTo) : null
  if (!advisor) return noAdvisorText(asker, !settings.advisor, asks)

  if (d) d.asks += 1
  else if (isLead) {
    if (memory.lead) memory.lead.asks += 1
  } else memory.otherAsks.set(e.agentId ?? '', asks + 1)

  const c: Consult = {
    asker,
    advisor,
    who: isLead ? 'lead' : 'helper',
    task: d?.task ?? (isLead ? memory.lead?.task : undefined) ?? question,
    trigger: 'asked',
    question,
    tried: fieldOf(e, 'tried', 2000),
    options: fieldOf(e, 'options', 1000),
    context: fieldOf(e, 'context', 4000),
    log: d?.actions ?? (isLead ? memory.lead?.actions : undefined) ?? newActionLog(),
    files: d ? [...d.loaded].map(shortPath) : [],
  }
  const text = await consult($, memory, c, d?.description ?? clip(c.task.replace(/\s+/g, ' ').trim(), 80))
  if (!text) return `${LABEL[advisor]} did not answer. Decide with what you have.`
  if (d) await noteLast($, d.description, d.tier, 'advised', `asked ${LABEL[advisor]}`)
  return adviceText(c, text, false)
}

/**
 * The first time a loop gets stuck on a tier, the router asks a stronger model
 * for it and hands it the answer, instead of moving the task up straight away.
 * The loop then gets a fresh chance on its tier: only stuck again moves it up.
 * Resolves what the loop reads after its failing result, or null.
 */
async function adviseIfStuck($: EngineInterface, memory: Memory, agentId: string | undefined): Promise<string | null> {
  const settings = await read($, settingsAtom)
  if (!settings.enabled || !settings.advisor) return null

  if (agentId === undefined) {
    const lead = memory.lead
    if (!lead || lead.isAsking || lead.advice || lead.asks >= MAX_ASKS) return null
    const stuck = struggleOf(lead.actions)
    if (!stuck) return null
    const tier = tierOf(await $.session.model())
    const advisor = tier ? advisorTier(tier, tier, settings.upTo) : null
    if (!tier || !advisor) return null
    const c: Consult = {
      asker: tier,
      advisor,
      who: 'lead',
      task: lead.task,
      trigger: 'stuck',
      question: stuckQuestion(stuck.reason),
      log: lead.actions,
      files: [],
      stuckReason: stuck.reason,
    }
    lead.isAsking = true
    lead.asks += 1
    let text: string | null = null
    try {
      text = await consult($, memory, c, clip(lead.task.replace(/\s+/g, ' ').trim(), 80))
    } finally {
      lead.isAsking = false
    }
    if (!text) return null
    lead.advice = { tier: advisor, reason: stuck.reason }
    // A fresh chance: a suggestion now needs it stuck again.
    lead.actions = newActionLog()
    return adviceText(c, text, false)
  }

  const d = memory.dispatches.get(agentId)
  if (!d || d.endedAt !== null || d.isAsking || d.advisedOn === d.tier || d.asks >= MAX_ASKS) return null
  const stuck = struggleOf(d.actions)
  if (!stuck) return null
  const advisor = advisorTier(d.tier, d.parentTier, settings.upTo)
  if (!advisor) return null
  // Whether a stronger model takes over if this does not help: stuck again after advice is plainly stuck.
  const canMoveUp = rank(d.tier) < rank(d.ceiling)
  const c: Consult = {
    asker: d.tier,
    advisor,
    who: 'helper',
    task: d.task,
    trigger: 'stuck',
    question: stuckQuestion(stuck.reason),
    log: d.actions,
    files: [...d.loaded].map(shortPath),
    stuckReason: stuck.reason,
  }
  d.isAsking = true
  d.asks += 1
  let text: string | null = null
  try {
    text = await consult($, memory, c, d.description)
  } finally {
    d.isAsking = false
  }
  if (!text) return null
  d.advisedOn = d.tier
  d.advice = { tier: advisor, reason: stuck.reason }
  // A fresh chance on this tier: only stuck again moves it up.
  d.actions = newActionLog()
  await noteLast($, d.description, d.tier, 'advised', `was stuck, asked ${LABEL[advisor]}`)
  return adviceText(c, text, canMoveUp)
}

/** The suggestion's "Ask … first" button: one question to a stronger model, its answer sent to the lead. */
async function askFromSuggestion($: EngineInterface, memory: Memory): Promise<void> {
  const shown = await read($, suggestionAtom)
  const settings = await read($, settingsAtom)
  const advisor = shown ? advisorTier(shown.from, shown.from, settings.upTo) : null
  if (!shown || shown.kind !== 'lead' || !advisor) return
  await update($, answerAtom, () => ({ question: 'advisor', text: `Asking ${LABEL[advisor]}…` }))
  const before = memory.previousLead
  const c: Consult = {
    asker: shown.from,
    advisor,
    who: 'lead',
    task: shown.task,
    trigger: 'button',
    question: `The lead looks stuck on this (${shown.evidence.join('; ')}). What is most likely going wrong, and what should it do next?`,
    log: before?.actions ?? newActionLog(),
    files: [],
    stuckReason: shown.evidence.join('; '),
  }
  const text = await consult($, memory, c, clip(shown.task.replace(/\s+/g, ' ').trim(), 80))
  if (!text) {
    await update($, answerAtom, () => ({ question: 'advisor', text: `${LABEL[advisor]} did not answer. Switch models, or dismiss.` }))
    return
  }
  // The person chose advice over a switch: a later suggestion for this task may come again.
  memory.suggested.delete(keyOf(shown.task))
  await clearSuggestion($)
  memory.isNextTurnAdvice = true
  try {
    await $.prompt.submit({
      text: `${LABEL[advisor]}'s advice on "${clip(shown.task.replace(/\s+/g, ' ').trim(), 120)}", asked from the model-router suggestion (it saw the task and your recent actions, not the files):\n\n${text}\n\nTry this before moving to a stronger model.`,
    })
    $.ui.toast(`${LABEL[advisor]}'s advice was sent to Claude.`)
  } catch (error) {
    memory.isNextTurnAdvice = false
    $.ui.log(`model-router: could not send the advice (${String(error)})`, { to: 'debug' })
    $.ui.toast(`${LABEL[advisor]} answered, but the advice could not be sent. /router moves shows it.`)
  }
}

/** How long the lead's prompt cache lives, by what the engine says of it. */
const TTL_5M_MS = 5 * 60 * 1000
const TTL_1H_MS = 60 * 60 * 1000

/** One request's usage as `turn.step` reports it. */
type StepUse = Parameters<typeof costOf>[0] & Parameters<typeof cacheMsOf>[0] & { model: string }

/** Tokens in the lead's conversation: what its last request carried, or the engine's figure for a session just resumed. */
async function leadContextNow($: EngineInterface, memory: Memory): Promise<number> {
  if (memory.leadContext > 0) return memory.leadContext
  try {
    return (await $.session.usage()).context.tokens ?? 0
  } catch {
    return 0
  }
}

/**
 * What the lead should read now, beside its prompt (`atPrompt`) or a tool
 * result: its first note, the briefing on handing work off once its
 * conversation is long enough for that to pay, and a reminder each time it
 * has doubled since. Each is one block at the end of the conversation, so the
 * system prompt, and with it the prompt cache, is never touched.
 */
async function leadNotes($: EngineInterface, memory: Memory, atPrompt: boolean): Promise<string[]> {
  const settings = await read($, settingsAtom)
  if (!settings.enabled) return []
  const leadModel = await $.session.model()
  const lead = tierOf(leadModel)
  if (!lead) return []
  const context = await leadContextNow($, memory)
  const g = await read($, geminiAtom)
  const canDelegate = memory.hasHelpers
  if (settings.gemini && canDelegate && g.status === 'ready' && !memory.geminiExtras) {
    memory.geminiExtras = {
      strengths: strengthsText([...g.models, ...(g.claudeModels ?? [])]),
      nudge: nudgeText(await loadLedger($), await $.clock.now()),
    }
  }
  const i: NoteInput = {
    lead,
    leadModel,
    context,
    write: memory.leadWrite,
    isBackground: memory.isBackground,
    canDelegate,
    upTo: settings.upTo,
    advisor: settings.advisor ? advisorTier(lead, lead, settings.upTo) : null,
    geminiLine: settings.gemini && canDelegate ? geminiLine(g, memory.geminiExtras ?? {}) : null,
    sortsGeneral: settings.routeGeneral,
    sortsNamed: settings.routeGeneral && settings.routeNamed,
  }
  const noteFor = [lead, i.upTo, i.advisor].join('|')
  const briefFor = [noteFor, canDelegate, i.geminiLine !== null, i.sortsGeneral, i.sortsNamed].join('|')

  // Decided and marked with no await in between, so tool calls that end together add one note between them.
  const isDue = context >= settings.briefAt && memory.briefed?.signature !== briefFor
  if (isDue) {
    memory.briefed = { signature: briefFor, at: context }
    const text = briefingText(i)
    if (text) {
      memory.noted = noteFor
      return [text]
    }
  }
  const notes: string[] = []
  if (atPrompt && memory.noted !== noteFor) {
    memory.noted = noteFor
    const text = leadNoteText(i)
    if (text) notes.push(text)
  }
  const told = memory.briefed
  if (!isDue && told && context >= told.at * 2 && context - told.at >= REMIND_MIN_GROWTH) {
    memory.briefed = { ...told, at: context }
    const text = reminderText(i)
    if (text) notes.push(text)
  }
  return notes
}

/** Whether a helper or any other subagent of this session is running: the lead is then sure to be called on again. */
async function isAnythingRunning($: EngineInterface, memory: Memory): Promise<boolean> {
  if (runningCount(memory) > 0) return true
  try {
    return (await $.agent.list()).some(a => a.kind === 'local_agent' && (a.taskStatus === 'running' || a.taskStatus === 'pending'))
  } catch {
    return false
  }
}

/** When the lead's prompt cache lapses, by the engine's figure and the keeper's own last ping; 0 when it is cold. */
function lapseOf(cache: { isWarm: boolean; expiresAt?: number } | undefined, k: Keeper): number {
  return Math.max(cache?.isWarm ? (cache.expiresAt ?? 0) : 0, k.aliveUntil)
}

/** Sets the keeper's one timer for shortly before the lead's prompt cache lapses. */
async function armKeeper($: EngineInterface, memory: Memory): Promise<void> {
  const k = memory.keeper
  if (k.timer || k.isPinging || k.isOff) return
  try {
    const settings = await read($, settingsAtom)
    if (!settings.enabled || settings.warm <= 0) return
    const cache = (await $.session.usage()).promptCache
    const now = await $.clock.now()
    const lapseAt = lapseOf(cache, k)
    if (lapseAt <= now) return
    const wait = Math.max(1_000, lapseAt - marginMs(cache?.ttl === '5m' ? TTL_5M_MS : TTL_1H_MS) - now)
    // Another call may have set it while this one waited on the engine.
    if (k.timer || k.isPinging) return
    k.timer = $.clock.after(wait, () => {
      k.timer = null
      void keepWarm($, memory).catch(error => $.ui.log(`model-router: cache keeper failed (${String(error)})`, { to: 'debug' }))
    })
  } catch (error) {
    $.ui.log(`model-router: cache keeper not set (${String(error)})`, { to: 'debug' })
  }
}

/**
 * The keeper's timer: the lead's prompt cache is about to lapse. If the lead
 * is sure to go on, or the person's allowance for this wait is not used up,
 * one small request reads the cache, which starts its life over. See keeper.ts.
 */
async function keepWarm($: EngineInterface, memory: Memory): Promise<void> {
  const k = memory.keeper
  if (k.isPinging || k.isOff) return
  const settings = await read($, settingsAtom)
  if (!settings.enabled || settings.warm <= 0) return
  // The cache belongs to the model the lead last ran on: after a switch there is nothing of this model's to keep.
  const model = await $.session.model()
  if (memory.leadModel && tierOf(memory.leadModel) !== tierOf(model)) return
  const usage = await $.session.usage()
  const cache = usage.promptCache
  const ttlMs = cache?.ttl === '5m' ? TTL_5M_MS : TTL_1H_MS
  const now = await $.clock.now()
  const lapseAt = lapseOf(cache, k)
  if (lapseAt <= now) return
  // A request since the timer was set moved the lapse on: wait for the new time.
  if (lapseAt - now > marginMs(ttlMs) + 5_000) return armKeeper($, memory)

  const context = usage.context.tokens ?? memory.leadContext
  const isSure = memory.isLeadBusy || (await isAnythingRunning($, memory))
  const who = keepFor({ context, isSure, sure: k.sure, user: k.user, userMax: settings.warm })
  if (!who) return

  k.isPinging = true
  try {
    const reply = await $.model.fork({ prompt: KEEP_PROMPT })
    const used = 'usage' in reply ? reply.usage : undefined
    if (!used) return
    const spent = costOf(used, model)
    await update($, statsAtom, s => ({ ...s, pings: s.pings + 1, spentUsd: s.spentUsd + spent, savedUsd: s.savedUsd - spent }))
    if (!isCacheHit(used.cache_read_input_tokens, promptTokensOf(used))) {
      // The engine said the cache was warm and the request did not read it: keeping on would cost a re-write each time.
      k.isOff = true
      $.ui.log(
        `model-router: the cache keeper's request was not served from the prompt cache (about ${formatUsd(spent)}), so the keeper is off for the rest of this session`,
      )
      await saveSession($, memory)
      return
    }
    const isFirst = k.lapseAt === null
    if (isFirst) k.lapseAt = lapseAt
    if (who === 'sure') k.sure += 1
    else k.user += 1
    k.aliveUntil = (await $.clock.now()) + ttlMs
    const why = who === 'sure' ? (memory.isLeadBusy ? 'the lead is mid-turn' : 'helpers are still running') : 'in case you come back soon'
    const line = `♨ model-router read the prompt cache to keep it from lapsing (${kTokens(context)} tokens, about ${formatUsd(spent)}; writing them again would cost about ${formatUsd(rewriteUsd(model, context, memory.leadWrite))}): ${why}`
    $.ui.log(line, isFirst ? undefined : { to: 'debug' })
  } finally {
    k.isPinging = false
  }
  await saveSession($, memory)
  await armKeeper($, memory)
}

/**
 * The lead's first request after a wait the keeper pinged through: if it came
 * after the cache would have lapsed and still read it, a whole-conversation
 * re-write was avoided, and that is what the pings bought.
 */
async function settleKeeper($: EngineInterface, memory: Memory, usage: StepUse): Promise<void> {
  const k = memory.keeper
  const pings = k.sure + k.user
  const lapseAt = k.lapseAt
  k.sure = 0
  k.user = 0
  k.lapseAt = null
  k.aliveUntil = 0
  if (pings === 0 || lapseAt === null) return
  const prompt = promptTokensOf(usage)
  const rates = ratesFor(usage.model, prompt)
  if (!rates || (await $.clock.now()) < lapseAt || !isCacheHit(usage.cache_read_input_tokens, prompt)) return
  const read = usage.cache_read_input_tokens
  const gross = (read * (rates.input * memory.leadWrite - rates.cacheRead)) / 1_000_000
  await update($, statsAtom, s => ({ ...s, kept: s.kept + 1, keptUsd: s.keptUsd + gross, savedUsd: s.savedUsd + gross }))
  $.ui.log(
    `♨ model-router kept the prompt cache through the wait: ${kTokens(read)} tokens read instead of written again, about ${formatUsd(gross)} saved for ${pings} ping${pings === 1 ? '' : 's'}`,
  )
  await saveSession($, memory)
}

/** After each request of the lead's own: how long its conversation is now, and what the keeper's wait came to. */
async function afterLeadStep($: EngineInterface, memory: Memory, usage: StepUse): Promise<void> {
  await settleKeeper($, memory, usage)
  memory.leadContext = promptTokensOf(usage) + usage.output_tokens
  memory.leadModel = usage.model
  const cacheMs = cacheMsOf(usage)
  if (cacheMs !== null) memory.leadWrite = cacheMs > DEFAULT_CACHE_MS ? WRITE_1H : WRITE_5M
  await armKeeper($, memory)
}

/** What handing a run off cost the lead itself: its brief, the report, and the requests around them. Comes off the savings. */
async function chargeHandOff($: EngineInterface, memory: Memory, d: Dispatch, answer: string): Promise<void> {
  if (d.role === 'general') return
  const spent = handOffUsd(
    d.parentModel,
    memory.leadContext,
    EXTRA_LEAD_REQUESTS[d.tier],
    tokensIn(d.task),
    tokensIn(answer),
    memory.leadWrite,
  )
  if (spent <= 0) return
  await update($, statsAtom, s => ({
    ...s,
    savedUsd: s.savedUsd - spent,
    spentUsd: s.spentUsd + spent,
    savedByTier: { ...s.savedByTier, [d.tier]: s.savedByTier[d.tier] - spent },
  }))
}

export const register: Register = on => {
  const memory: Memory = {
    dispatches: new Map(),
    isBackground: false,
    hasHelpers: false,
    lead: null,
    previousLead: null,
    isNextTurnRetry: false,
    suggested: new Set(),
    redirected: new Set(),
    passedOn: new Set(),
    followUps: new Map(),
    firstPrompt: null,
    startedAt: null,
    record: null,
    lastSave: 0,
    dir: undefined,
    otherAsks: new Map(),
    isNextTurnAdvice: false,
    geminiRuns: new Map(),
    geminiAgents: new Map(),
    agyRuns: new Map(),
    geminiExtras: null,
    interrupted: new Map(),
    rerouted: new Set(),
    wrapperCut: new Set(),
    geminiPython: undefined,
    geminiBusy: null,
    card: newCardMemory(),
    leadContext: 0,
    leadModel: null,
    leadWrite: WRITE_1H,
    isLeadBusy: false,
    noted: null,
    briefed: null,
    turnNamesModel: false,
    keepsNamed: false,
    lowered: new Map(),
    keeper: { timer: null, sure: 0, user: 0, lapseAt: null, aliveUntil: 0, isPinging: false, isOff: false },
  }

  on('session.start', async ($, e, next) => {
    const saved = readSettings(await $.store.get(SETTINGS_KEY))
    if (saved) await update($, settingsAtom, () => saved)
    const lessons = pruneLessons(await loadLessons($), await $.clock.now())
    await saveLessons($, lessons)
    await $.command.register({
      name: 'router',
      description: 'Helper subagents: a short summary of this and past sessions, plus settings, lessons and moves up',
      argumentHint: 'status | sessions | moves | usage | ask <question> | on | off | at <n>k|always | warm <n>|off | named on|off | up opus|fable|off | effort lean|balanced|thorough | gemini on|off|check|install|connectors | lessons | forget',
    })
    await $.command.register({
      name: 'router-ask',
      description: 'Ask Haiku why the router moved work to a stronger model, from what it recorded',
      argumentHint: '<question>',
    })
    try {
      await $.tool.register({ name: ASK_NAME, description: ASK_DESCRIPTION, inputSchema: ASK_SCHEMA, isDeferred: false })
    } catch (error) {
      $.ui.log(`model-router: the ask tool is not registered (${String(error)})`, { to: 'debug' })
    }
    memory.startedAt ??= await $.clock.now()
    // A reload starts the module's own record of helpers over, so none counts as running.
    await update($, runningAtom, () => 0)
    await ensureHelpers($, memory)
    // What the last check found stands until this session's own check, in the background, is in.
    const known = await $.store.get(GEMINI_KEY)
    const g = await read($, geminiAtom)
    if (g.status === 'unknown' && isKnownGemini(known)) {
      await setGemini($, s => ({
        ...s,
        status: 'ready',
        path: known.path,
        models: known.models,
        claudeModels: Array.isArray(known.claudeModels) ? known.claudeModels.filter(m => typeof m === 'string') : [],
        mcp: Array.isArray(known.mcp) ? known.mcp.filter(m => typeof m === 'string') : [],
      }))
    }
    if ((await read($, settingsAtom)).gemini && g.status !== 'installing') void checkGemini($, memory)
    await showCard($, memory)
    void writeGeminiCard($).catch(() => undefined)
    void armKeeper($, memory)

    return next(e)
  })

  // A session may not take agent types at its start, so the first prompt tries
  // again. A "still broken" right after a turn marks the next turn as a retry.
  on('prompt.submit', async ($, e, next) => {
    await ensureHelpers($, memory)
    const isOwn = !SKIPPED_ORIGINS.has(e.origin.kind) && e.isMeta !== true && e.command === undefined
    if (!isOwn) return next(e)
    const before = memory.previousLead
    const now = await $.clock.now()
    memory.isNextTurnRetry =
      before !== null && now - before.endedAt < RETRY_WINDOW_MS && RETRY.test(e.text)
    memory.turnNamesModel = MODEL_WORD.test(e.text)
    if (memory.turnNamesModel && SUBAGENT_WORD.test(e.text)) memory.keepsNamed = true
    let notes: string[] = []
    try {
      notes = await leadNotes($, memory, true)
    } catch (error) {
      $.ui.log(`model-router: no note for the lead (${String(error)})`, { to: 'debug' })
    }
    return next(notes.length > 0 ? { ...e, context: [...(e.context ?? []), ...notes] } : e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) memory.isLeadBusy = true
    if (e.agentId !== undefined || e.text.trim() === '') return next(e)
    memory.firstPrompt ??= e.text
    const before = memory.isNextTurnRetry ? memory.previousLead : null
    // Advice the person asked for carries on with the same task, and is no retry.
    const advised = memory.isNextTurnAdvice ? memory.previousLead : null
    memory.isNextTurnRetry = false
    memory.isNextTurnAdvice = false
    memory.lead = {
      turnId: e.turnId,
      task: before?.task ?? advised?.task ?? e.text,
      retries: before ? before.retries + 1 : (advised?.retries ?? 0),
      toolCalls: 0,
      actions: newActionLog(),
      experts: 0,
      asks: 0,
      advice: null,
      isAsking: false,
    }

    // A suggestion the person already followed by switching models goes away.
    const shown = await read($, suggestionAtom)
    const lead = tierOf(await $.session.model())
    if (shown?.kind === 'lead' && lead && rank(lead) >= rank(shown.to)) await clearSuggestion($)

    return next(e)
  })

  // Off means the lead does not see the helpers; the expert shows only when it is above the lead.
  on('agent.offer', async ($, e, next) => {
    if (e.agent === GEMINI_TYPE) {
      const settings = await read($, settingsAtom)
      const isReady = (await read($, geminiAtom)).status === 'ready'
      return settings.enabled && settings.gemini && isReady ? next(e) : { isOffered: false }
    }
    const role = roleOf(e.agent)
    if (!role) return next(e)
    const settings = await read($, settingsAtom)
    if (!settings.enabled) return { isOffered: false }
    if (role !== 'expert') return next(e)
    const lead = tierOf(await $.session.model())
    const isAbove = settings.upTo !== null && lead !== null && rank(settings.upTo) > rank(lead)
    return isAbove ? next(e) : { isOffered: false }
  })

  // Every subagent the lead starts passes here: pick its model, then watch it.
  on('agent.spawn', async ($, e, next) => {
    // A helper continued with a message (the router's follow-up, or the lead's own SendMessage) starts a new run.
    if (e.resume) {
      const resumed = e.resume.agentId
      const result = await next(e)
      const d = memory.dispatches.get(resumed)
      const followUp = memory.followUps.get(resumed)
      memory.followUps.delete(resumed)
      if (d && result.deny === undefined) startRun(d, followUp?.brief ?? e.prompt, await $.clock.now())
      else if (d && followUp) d.endedAt = followUp.endedAt
      await syncRunning($, memory)
      return result
    }

    const settings = await read($, settingsAtom)
    // A task a usage limit cut off before is continued from its partial changes, whichever model takes it now.
    e = continued(memory, e, await $.clock.now())
    if (e.subagentType === GEMINI_TYPE) {
      const sent = await spawnGemini($, memory, e, next)
      if (!isReroute(sent)) return sent
      e = sent.reroute
    }
    const isFromLead = e.parentAgentId === undefined && !e.fork && e.isTeammate !== true
    if (!settings.enabled || !isFromLead || e.workflow) return next(e)

    const parentTier = tierOf(e.parentModel) ?? tierOf(await $.session.model())
    // A general-purpose subagent is sorted by its brief. One the lead names a model for is sorted too, never above
    // that model, unless the brief or the person asked for the model.
    const namedTier = roleOf(e.subagentType) === null ? tierOf(e.model) : null
    const isNamed = roleOf(e.subagentType) === null && e.model !== undefined
    const sortsNamed =
      settings.routeNamed && namedTier !== null && !NEEDS_MODEL.test(e.prompt) && !memory.turnNamesModel && !memory.keepsNamed
    const isGeneral = e.subagentType === 'general-purpose' && settings.routeGeneral && (!isNamed || sortsNamed)
    const role: HelperRole | null = roleOf(e.subagentType) ?? (isGeneral ? 'general' : null)
    if (!parentTier || !role) return next(e)
    // What it would run on untouched, which is also as far as being stuck or a lesson may lift it.
    const base: RouterTier = role === 'general' ? (namedTier ?? parentTier) : parentTier
    const ceiling: RouterTier = role === 'general' && isNamed ? base : ceilingOf(parentTier, settings.upTo)

    let tier: RouterTier
    let reason = 'sent by the lead'
    let isRaised = false
    let isLiftedByLesson = false
    let classifiedKind: TaskKind | undefined
    let classifiedCritical: boolean | undefined
    let isCritical = false

    if (role === 'expert') {
      // Above the lead only with the expert on, a reason, and the reviewer's yes.
      const up = settings.upTo
      if (!up || rank(up) <= rank(parentTier)) {
        return {
          deny: 'The expert helper is off for this session. Do this yourself or with a cheaper helper; the user can turn the expert on with /router up opus or /router up fable.',
        }
      }
      if (memory.lead && memory.lead.experts >= MAX_EXPERTS_PER_TURN) {
        return {
          deny: `${MAX_EXPERTS_PER_TURN} expert runs is the limit for one turn. Do this part yourself, or tell the user why it needs more.`,
        }
      }
      const why = WHY_EXPERT.exec(e.prompt)?.[1]?.trim()
      if (!why) {
        return {
          deny: 'Start the brief with a line "Why expert: <what you tried and what specifically is beyond you>". The expert costs more than you, so it needs a concrete reason.',
        }
      }
      const verdict = await judgeExpert($, parentTier, up, e.prompt, why)
      const expertMove = { task: e.description, from: parentTier, to: up, evidence: [`Why expert: ${clip(why, 300)}`] }
      if (!verdict.isApproved) {
        await update($, statsAtom, s => ({ ...s, refused: s.refused + 1 }))
        await noteMove($, memory, { ...expertMove, at: await $.clock.now(), kind: 'refused', reason: `reviewer refused: ${verdict.reason}` })
        await noteLast($, e.description, up, 'refused', `expert refused: ${verdict.reason}`)
        $.ui.log(`✋ ${LABEL[up]} expert refused for "${clip(e.description, 50)}": ${verdict.reason}`)
        return {
          deny: `The reviewer refused the expert: ${verdict.reason}. Do it yourself or with a cheaper helper, or ask again with a concrete reason.`,
        }
      }
      if (memory.lead) memory.lead.experts += 1
      tier = up
      reason = `reviewer approved: ${verdict.reason}`
      await noteMove($, memory, { ...expertMove, at: await $.clock.now(), kind: 'expert', reason })
    } else {
      const lessons = await loadLessons($)
      let start: RouterTier | null = role === 'general' ? null : (tierOf(e.model) ?? REGISTERED_TIER[role])
      if (role === 'general') {
        const hints: Hint[] = matchLessons(lessons, e.prompt, HINT_SIMILARITY)
          .slice(0, 4)
          .map(m => ({ text: m.lesson.text, minTier: m.lesson.minTier, why: m.lesson.why }))
        const verdict = await classify($, e.prompt, hints)
        classifiedKind = verdict?.kind
        classifiedCritical = verdict?.critical
        // Sorting never sends a general-purpose subagent above the lead, or above the model the lead named.
        if (!verdict || rank(verdict.tier) >= rank(base)) return next(e)
        // Critical work keeps the model the lead chose for it.
        if (isNamed && (verdict.critical ?? isCriticalByRules(e.prompt))) return next(e)
        start = verdict.tier
        reason = verdict.reason
      }
      if (!start) return next(e)
      tier = start
      // Why it starts above where it would: the rule and the facts, for /router-ask.
      const lifts: { reason: string; evidence: string[] }[] = []

      // The same task sent again after a helper finished it, or a brief saying its work was wrong:
      // that helper did not do the job. A brief that only overlaps is a follow-up, not a failure,
      // and so is one the router passed on before and the lead sent again for a fresh helper.
      const now = await $.clock.now()
      const isPassedBefore = memory.redirected.has(keyOf(e.prompt))
      const earlier = isPassedBefore
        ? undefined
        : [...memory.dispatches.values()]
            .filter(
              d =>
                d.endedAt !== null &&
                !d.cutByLimit &&
                now - d.endedAt < RESEND_WINDOW_MS &&
                (d.isClean ? isFailedResend(d.task, e.prompt) : isSameTask(d.task, e.prompt)),
            )
            .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0]
      if (earlier) {
        const wasClean = earlier.isClean
        earlier.isClean = false
        const minTier = nextTier(earlier.struggled ?? earlier.tier)
        if (!earlier.isLearned) {
          earlier.isLearned = true
          await learn($, earlier.task, earlier.tier, minTier, `the lead sent it again after ${LABEL[earlier.tier]}`)
        }
        // One re-send is evidence for the next tier, but not for going above the lead.
        const lifted = lower(minTier, base)
        if (rank(lifted) > rank(tier)) {
          tier = lifted
          reason = 'sent again, so a stronger helper'
          isRaised = true
          const had = earlier.struggled
            ? `a ${LABEL[earlier.struggled]} helper, taken over by ${LABEL[earlier.tier]},`
            : `a ${LABEL[earlier.tier]} helper`
          lifts.push({
            reason: `the lead sent this task again after ${had} had it${isRedo(e.prompt) ? ', saying the earlier work was wrong' : ''}`,
            evidence: [
              `the earlier helper on "${clip(earlier.description, 60)}" ${wasClean ? 'had finished without trouble' : `had trouble${earlier.struggledWhy ? `: ${earlier.struggledWhy}` : ''}`}`,
              `the new brief: "${clip(e.prompt.replace(/\s+/g, ' ').trim(), 200)}"`,
            ],
          })
        }
      }

      // What the router learned sets a floor. Above the lead it must have been learned twice.
      const learned = matchLessons(await loadLessons($), e.prompt, FLOOR_SIMILARITY)[0]?.lesson
      if (learned && rank(learned.minTier) > rank(tier)) {
        const limit = learned.hits >= HITS_ABOVE_LEAD ? ceiling : base
        const lifted = lower(learned.minTier, limit)
        if (rank(lifted) > rank(tier)) {
          tier = lifted
          reason = `learned: a similar task needed ${LABEL[lifted]}`
          isRaised = true
          isLiftedByLesson = true
          lifts.push({
            reason: `a similar task needed ${LABEL[learned.minTier]} before`,
            evidence: [
              `lesson: tasks like "${clip(learned.text, 90)}" need at least ${LABEL[learned.minTier]}, learned ${learned.hits}× because ${learned.why}`,
            ],
          })
        }
      }
      // Critical work goes to the strongest model for it, never balanced onto a cheaper helper (quick fixes are fully specified).
      isCritical = role !== 'quick-fix' && (classifiedCritical ?? isCriticalByRules(e.prompt))
      if (isCritical && rank(base) > rank(tier)) {
        tier = base
        reason = 'critical work: the strongest model'
        isRaised = true
        lifts.push({
          reason: 'critical work goes to the strongest model, not a cheaper one',
          evidence: [`the brief: "${clip(e.prompt.replace(/\s+/g, ' ').trim(), 200)}"`],
        })
      }
      // A cheap helper never goes above the lead on the lead's say-so alone: that is the expert's job.
      tier = lower(tier, isLiftedByLesson ? ceiling : base)
      if (lifts.length > 0 && rank(tier) > rank(start)) {
        await noteMove($, memory, {
          at: now,
          kind: 'raised',
          task: e.description,
          from: start,
          to: tier,
          reason: lifts.map(l => l.reason).join('; '),
          evidence: lifts.flatMap(l => l.evidence),
        })
      }

      // Claude's usage limit for this tier ran out: the Antigravity helper takes it on the Google plan.
      if (!memory.rerouted.has(e.tool_use_id) && isClaudeOut(await loadExhausted($), tier, now)) {
        const g = await read($, geminiAtom)
        if (settings.gemini && g.status === 'ready' && g.path) {
          memory.rerouted.add(e.tool_use_id)
          const kind = classifiedKind ?? kindByRules(e.prompt)
          const sent = await spawnGemini($, memory, { ...e, subagentType: GEMINI_TYPE, model: undefined }, next, {
            tier,
            kind,
            critical: isCritical,
            reason: `Claude ${LABEL[tier]} is out of usage`,
          })
          if (!isReroute(sent)) return sent
        }
      }

      // A follow-up on files a finished helper still has loaded goes to that helper, on the same tier.
      if (memory.isBackground && !isPassedBefore && !isRedo(e.prompt)) {
        const pick = pickHelper(memory.dispatches.values(), pathsOf(e.prompt), tier, now)
        const d = pick ? memory.dispatches.get(pick.agentId) : undefined
        if (pick && d && (await passOn($, memory, d, e.prompt, pick.files))) {
          memory.redirected.add(keyOf(e.prompt))
          memory.passedOn.add(e.tool_use_id)
          await update($, statsAtom, s => ({ ...s, reused: s.reused + 1 }))
          await noteLast($, e.description, d.tier, 'reused', `has ${pick.files.map(shortPath).slice(0, 2).join(', ')} loaded`)
          $.ui.log(reusedLog(d.tier, e.description, pick.files))
          return { deny: passedOnText(d.tier, d.agentId, pick.files) }
        }
      }
    }

    const wouldRun = tierOf(e.model) ?? (role === 'general' ? parentTier : REGISTERED_TIER[role])
    const result = await next(tier !== wouldRun ? { ...e, model: tier } : e)
    if (result.deny !== undefined || result.agentId === undefined) return result

    const ran = tierOf(result.model) ?? tier
    const isLowered = role === 'general' && isNamed && namedTier !== null && rank(ran) < rank(namedTier)
    if (isLowered && namedTier) memory.lowered.set(e.tool_use_id, loweredText(namedTier, ran, reason))
    memory.dispatches.set(result.agentId, {
      agentId: result.agentId,
      role,
      task: e.prompt,
      description: e.description,
      parentModel: e.parentModel,
      parentTier,
      baseModel: role === 'general' ? (e.model ?? e.parentModel) : e.parentModel,
      cap: base,
      ceiling,
      tier: ran,
      struggled: null,
      struggledWhy: null,
      actions: newActionLog(),
      isLiftedByLesson,
      steps: 0,
      isLearned: false,
      startedAt: await $.clock.now(),
      endedAt: null,
      isClean: false,
      loaded: new Set(pathsOf(e.prompt).map(normalPath)),
      changed: new Set(),
      context: 0,
      cacheMs: DEFAULT_CACHE_MS,
      asks: 0,
      advisedOn: null,
      advice: null,
      isAsking: false,
      kind: classifiedKind ?? kindByRules(e.prompt),
      tokens: 0,
      cutByLimit: false,
      basePrompt: null,
      grown: 0,
    })
    await update($, statsAtom, s => ({
      ...s,
      sent: s.sent + 1,
      byTier: { ...s.byTier, [ran]: s.byTier[ran] + 1 },
      raised: s.raised + (isRaised ? 1 : 0),
      lowered: s.lowered + (isLowered ? 1 : 0),
    }))
    await noteLast($, e.description, ran, isRaised ? 'raised' : 'sent', reason)
    const arrow = isRaised || rank(ran) > rank(parentTier) ? '↗' : '↘'
    const effort = effortFor(role, ran, settings.effort)
    const instead = isLowered && namedTier ? `, not the ${LABEL[namedTier]} the lead named` : ''
    $.ui.log(`${arrow} ${LABEL[ran]} helper (${effort} effort) on "${clip(e.description, 50)}": ${reason}${instead}`)
    await syncRunning($, memory)
    await saveSession($, memory)

    return result
  }).catch(($, e, next) => next(e))

  // Each helper step runs at its tier's effort; one that is stuck hands over to the next tier.
  // Running long never does: a big task needs many steps.
  on('turn.step', async function* ($, e, next) {
    const d = e.agentId === undefined ? undefined : memory.dispatches.get(e.agentId)
    if (!d) {
      if (e.agentId !== undefined) return yield* next(e)
      // The lead's own request: how long its conversation is now decides what a hand-off is worth.
      const own = yield* next(e)
      try {
        if (own.usage) await afterLeadStep($, memory, own.usage)
      } catch (error) {
        $.ui.log(`model-router: the lead's request was not measured (${String(error)})`, { to: 'debug' })
      }
      return own
    }

    d.steps += 1
    const stuck = d.struggled === null ? struggleOf(d.actions) : null
    if (stuck) {
      // Stuck earns the lead's tier; above it, only plainly stuck does, and stuck again after a stronger model's advice is.
      const advised = d.advice && d.advisedOn === d.tier ? d.advice : null
      const limit = stuck.isStark || advised ? d.ceiling : d.cap
      if (rank(d.tier) < rank(limit)) {
        const up = lower(nextTier(d.tier), limit)
        const still = advised ? `, still after ${LABEL[advised.tier]}'s advice` : ''
        $.ui.log(
          `↗ ${LABEL[d.tier]} helper is stuck on "${clip(d.description, 50)}" (${stuck.reason}${still}), so ${LABEL[up]} takes over · /router-ask explains`,
        )
        await noteMove($, memory, {
          at: await $.clock.now(),
          kind: 'took-over',
          task: d.description,
          from: d.tier,
          to: up,
          reason: `stuck: ${stuck.reason}${still}`,
          evidence: [
            `${d.steps - 1} step${d.steps === 2 ? '' : 's'} on ${LABEL[d.tier]} before it handed over`,
            ...(advised ? [`the router asked ${LABEL[advised.tier]} first, when ${advised.reason}; the counts below are since that advice`] : []),
            ...factsOf(d.actions),
          ],
        })
        d.struggled = d.tier
        d.struggledWhy = stuck.reason
        d.tier = up
        // The new tier is judged on its own actions.
        d.actions = newActionLog()
        await update($, statsAtom, s => ({ ...s, raised: s.raised + 1 }))
        await noteLast($, d.description, up, 'escalated', stuck.reason)
      }
    }

    const settings = await read($, settingsAtom)
    const effort = effortFor(d.role, d.tier, settings.effort)
    const result = yield* next(d.struggled === null ? { ...e, effort } : { ...e, model: d.tier, effort })

    const usage = result.usage
    if (usage) {
      d.context = contextOf(usage)
      d.cacheMs = cacheMsOf(usage) ?? d.cacheMs
      const ranOn = tierOf(usage.model) ?? d.tier
      const spent = costOf(usage, usage.model)
      // A sorted subagent would have run anyway, on the model it was moved from: the same tokens at that price.
      // A helper did work the lead would have done in its own conversation: its steps at the lead's prices, on top
      // of the lead's context, without the helper's first prompt.
      const prompt = promptTokensOf(usage)
      const grown = d.basePrompt === null ? 0 : Math.max(0, prompt - d.basePrompt)
      if (d.basePrompt === null) d.basePrompt = prompt
      const would =
        d.role === 'general'
          ? costOf(usage, d.baseModel)
          : leadWouldPayUsd(
              d.parentModel,
              memory.leadContext,
              Math.min(d.grown, grown),
              Math.max(0, grown - d.grown),
              usage.output_tokens,
              memory.leadWrite,
            )
      d.grown = grown
      const saved = would - spent
      const tokens = contextOf(usage)
      d.tokens += tokens
      await update($, statsAtom, s => ({
        ...s,
        savedUsd: s.savedUsd + saved,
        spentUsd: s.spentUsd + spent,
        savedByTier: { ...s.savedByTier, [ranOn]: s.savedByTier[ranOn] + saved },
        tokensByTier: { ...s.tokensByTier, [ranOn]: s.tokensByTier[ranOn] + tokens },
      }))
      // While helpers run, other sessions see this one's numbers at most a minute old.
      if ((await $.clock.now()) - memory.lastSave >= SAVE_EVERY_MS) await saveSession($, memory)
    }

    return result
  })

  // The ask tool: a cheaper model asks a stronger one and keeps its task. Answered here, so no permission prompt.
  on('tool.call', { tool: ASK_TOOL }, async ($, e) => ({
    result: await answerAsk($, memory, e as { agentId?: string } & Record<string, unknown>),
  })).catch(() => ({ result: 'The advisor could not be asked. Decide with what you have.' }))

  on('tool.call', async ($, e, next) => {
    if (e.agentId !== undefined && e.tool === 'Bash') await startGeminiCommand($, memory, e.agentId, e)
    const ran = await next(e)
    // A brief the router passed on to a helper answers as an error, but nothing failed.
    const isPassedOn = e.tool === 'Agent' && memory.passedOn.delete(e.tool_use_id)
    noteFile(memory, e, ran.deny === undefined && ran.isError !== true)
    // Only actions that change or run something are judged, and refusals that are not the model's doing never count.
    const action = isPassedOn ? null : actionOf(e, ran)
    if (e.agentId === undefined) {
      if (memory.lead) {
        memory.lead.toolCalls += 1
        if (action) noteAction(memory.lead.actions, action)
      }
    } else {
      const d = memory.dispatches.get(e.agentId)
      if (d && action) noteAction(d.actions, action)
      const stoodFor = memory.geminiRuns.get(e.agentId)
      if (stoodFor && e.tool === 'Bash' && ran.deny === undefined) await noteGeminiRun($, memory, e.agentId, stoodFor, ran.result, e)
    }
    // What the model reads after the result: for the lead, that a model it named was lowered, and the briefing on
    // handing work off once its conversation has grown long in the middle of a turn.
    const notes: string[] = []
    if (e.agentId === undefined && ran.deny === undefined) {
      const lowered = memory.lowered.get(e.tool_use_id)
      if (lowered) {
        memory.lowered.delete(e.tool_use_id)
        notes.push(lowered)
      }
      try {
        notes.push(...(await leadNotes($, memory, false)))
      } catch (error) {
        $.ui.log(`model-router: no note for the lead (${String(error)})`, { to: 'debug' })
      }
    }
    // Stuck for the first time on this tier: ask a stronger model before anything moves up.
    if (action?.isFailure && ran.deny === undefined) {
      try {
        const advice = await adviseIfStuck($, memory, e.agentId)
        if (advice) notes.push(advice)
      } catch (error) {
        $.ui.log(`model-router: could not ask for advice (${String(error)})`, { to: 'debug' })
      }
    }
    return notes.length > 0 ? ({ ...ran, context: [...(ran.context ?? []), ...notes] } as typeof ran) : ran
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      memory.isLeadBusy = false
      await afterLeadTurn($, memory, e.turnId, e.answer)
      await showCard($, memory)
      void armKeeper($, memory)
      return next(e)
    }
    if (memory.geminiAgents.has(e.agentId)) await endGeminiRun($, memory, e.agentId, e.reason, e.answer)
    const d = memory.dispatches.get(e.agentId)
    if (d) {
      await chargeHandOff($, memory, d, e.answer)
      await afterHelperRun($, memory, d, e.answer, e.reason === 'error')
      await syncRunning($, memory)
      await saveSession($, memory)
      await showCard($, memory)
    }
    return next(e)
  })

  // A model call that failed on a usage limit: that Claude tier is out until its reset, and its run is continued elsewhere.
  on('classic.StopFailure', async ($, e, next) => {
    const result = await next(e)
    try {
      const said = `${e.error_details ?? ''}\n${e.last_assistant_message ?? ''}`
      const isLimit = e.error === 'billing_error' || (e.error === 'rate_limit' && isQuotaText(said))
      if (isLimit) {
        const d = e.agent_id ? memory.dispatches.get(e.agent_id) : undefined
        if (e.agent_id && memory.geminiAgents.has(e.agent_id)) {
          memory.wrapperCut.add(e.agent_id)
          await claudeRanOut($, memory, 'haiku', null, said)
        } else if (d) {
          if (!d.cutByLimit) await claudeRanOut($, memory, d.tier, d, said)
        } else if (!e.agent_id) {
          const lead = tierOf(await $.session.model())
          if (lead) await claudeRanOut($, memory, lead, null, said)
        }
      }
    } catch (error) {
      $.ui.log(`model-router: usage limit not recorded (${String(error)})`, { to: 'debug' })
    }
    return result
  })

  // A run stopped or failed in the background may end without a turn of its own ending.
  on('agent.report', async ($, e, next) => {
    const result = await next(e)
    if (memory.geminiAgents.has(e.agentId)) await endGeminiRun($, memory, e.agentId, e.status, e.text)
    const d = memory.dispatches.get(e.agentId)
    if (d && d.endedAt === null && !memory.followUps.has(e.agentId)) {
      d.endedAt = await $.clock.now()
      await syncRunning($, memory)
      await saveSession($, memory)
      await showCard($, memory)
    }
    return result
  }).catch(($, e, next) => next(e))

  // A compaction replaces the conversation with a summary: the notes the lead was given are gone with it, and the
  // conversation is short again, so it is briefed anew only once that pays again.
  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined && e.trigger !== 'precompute' && result.skip === undefined) {
      memory.noted = null
      memory.briefed = null
      memory.leadContext = result.tokensAfter ?? 0
    }
    return result
  }).catch(($, e, next) => next(e))

  // Each request moves the prompt cache's lapse on; the keeper's timer follows it.
  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('promptCache')) void armKeeper($, memory)
    return next(e)
  }).catch(($, e, next) => next(e))

  // The session's file is marked ended; a /clear goes on under a new id, so its numbers start over.
  on('session.end', async ($, e, next) => {
    await saveSession($, memory, true)
    await removeCard($, memory.card)
    if (e.reason === 'clear') {
      await update($, statsAtom, () => EMPTY_STATS)
      await update($, movesAtom, () => [])
      await update($, answerAtom, () => null)
      memory.record = null
      memory.firstPrompt = null
      memory.startedAt = await $.clock.now()
      memory.noted = null
      memory.briefed = null
      memory.leadContext = 0
      memory.keepsNamed = false
    }
    memory.keeper.timer?.cancel()
    memory.keeper.timer = null
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'router-ask' }, async ($, e) => ({
    text: await ask($, memory, e.args),
    isTextDisplayOnly: true,
  }))

  on('command.run', { command: 'router' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase().replace(/\s+/g, ' ')
    if (arg === '') return { text: await summary($, memory), isTextDisplayOnly: true }
    if (arg === 'ask' || arg.startsWith('ask ')) {
      return { text: await ask($, memory, e.args.trim().slice(3)), isTextDisplayOnly: true }
    }
    if (arg === 'sessions') {
      const id = await sessionId($)
      return { text: sessionsText(await allSessions($, memory, id), id, await $.clock.now()), isTextDisplayOnly: true }
    }
    if (arg === 'moves') return { text: await movesList($, memory), isTextDisplayOnly: true }
    if (arg === 'usage') {
      return { text: usageText(await loadLedger($), await $.clock.now(), await loadRouteLessons($)), isTextDisplayOnly: true }
    }
    if (arg === 'gemini' || arg.startsWith('gemini ')) {
      return { text: await geminiCommand($, memory, arg.slice('gemini'.length).trim()), isTextDisplayOnly: true }
    }
    let note = ''
    const at = /^at (always|(\d+(?:\.\d+)?)\s*(k|m)?)$/.exec(arg)
    const warm = /^warm( (on|off|\d+))?$/.exec(arg)
    if (at) {
      const unit = at[3] === 'm' ? 1_000_000 : at[3] === 'k' ? 1_000 : 1
      const briefAt = at[1] === 'always' ? 0 : Math.round(Number(at[2]) * unit)
      await changeSettings($, s => ({ ...s, briefAt }))
      memory.briefed = null
      note =
        briefAt > 0
          ? `The lead is briefed on handing work off once its conversation passes ${kTokens(briefAt)} tokens.`
          : 'The lead is briefed on handing work off from its first prompt, however short its conversation.'
    } else if (warm) {
      const asked = warm[2]
      if (asked !== undefined) {
        const count = asked === 'off' ? 0 : asked === 'on' ? KEEP_USER_DEFAULT : Math.min(KEEP_USER_MAX, Number(asked))
        await changeSettings($, s => ({ ...s, warm: count }))
        if (count === 0) {
          memory.keeper.timer?.cancel()
          memory.keeper.timer = null
        } else void armKeeper($, memory)
      }
      const count = (await read($, settingsAtom)).warm
      note =
        count > 0
          ? `Cache keeper on: shortly before the lead's prompt cache would lapse, one small request reads it, which costs a fortieth or less of writing the conversation again. Always while a helper runs or the lead is mid-turn, and up to ${count} time${count === 1 ? '' : 's'} in a row while the session waits on you.`
          : 'Cache keeper off: the prompt cache lapses when the lead makes no request for its lifetime, and the next request writes the conversation again.'
    }
    // `at` and `warm` take a value, so they are read above; every other option is one of these words.
    switch (at || warm ? 'status' : arg) {
      case 'on':
      case 'off':
        await changeSettings($, s => ({ ...s, enabled: arg === 'on' }))
        note = arg === 'on' ? 'Helpers on: the lead hands small work to cheaper subagents.' : 'Helpers off.'
        break
      case 'up opus':
      case 'up fable': {
        const up = arg === 'up opus' ? 'opus' : 'fable'
        await changeSettings($, s => ({ ...s, upTo: up }))
        note = `Expert on: when your session runs below ${LABEL[up]}, the lead may hand its hardest part to a ${LABEL[up]} expert. Each request needs a concrete reason that a reviewer checks, with at most ${MAX_EXPERTS_PER_TURN} per turn. Expert runs cost more than your session's model.`
        break
      }
      case 'up off':
        await changeSettings($, s => ({ ...s, upTo: null }))
        note = 'Expert off: no helper goes above your session model.'
        break
      case 'advisor':
      case 'advisor on':
      case 'advisor off': {
        const isOn = arg === 'advisor' ? (await read($, settingsAtom)).advisor : arg === 'advisor on'
        if (arg !== 'advisor') await changeSettings($, s => ({ ...s, advisor: isOn }))
        note = isOn
          ? `Advisor on: a helper (or a lead below Opus) that is stuck or unsure asks a stronger model for a decision and keeps its task, at most ${MAX_ASKS} questions per task. A stuck helper hands over only if it is still stuck after the advice. Questions go to your session's model, or the next tier up, never above Opus unless /router up fable.`
          : 'Advisor off: a stuck helper hands over to the next tier straight away, and the ask tool answers that the advisor is off.'
        break
      }
      case 'effort lean':
      case 'effort balanced':
      case 'effort thorough': {
        const effort = arg.slice('effort '.length) as EffortPreset
        await changeSettings($, s => ({ ...s, effort }))
        note = `Helper effort: ${effort}.`
        break
      }
      case 'general on':
      case 'general off':
        await changeSettings($, s => ({ ...s, routeGeneral: arg === 'general on' }))
        note = `Routing of general-purpose subagents ${arg === 'general on' ? 'on' : 'off'}.`
        break
      case 'named on':
      case 'named off':
        await changeSettings($, s => ({ ...s, routeNamed: arg === 'named on' }))
        note =
          arg === 'named on'
            ? 'A general-purpose subagent the lead names a model for is sorted by its brief too, and never runs above that model. A brief that starts with "Needs <model>: <reason>", critical work, and a turn in which you name a model keep the named one.'
            : 'A general-purpose subagent the lead names a model for runs on that model.'
        break
      case 'ai':
      case 'rules':
        await changeSettings($, s => ({ ...s, classifier: arg === 'ai' ? 'ai' : 'rules' }))
        note =
          arg === 'ai'
            ? 'Haiku now sorts general-purpose tasks and reviews expert requests.'
            : 'Keyword rules now sort general-purpose tasks and review expert requests.'
        break
      case 'reset':
        await update($, statsAtom, () => EMPTY_STATS)
        note = 'Session stats reset.'
        break
      case 'lessons':
        return { text: lessonsText(await loadLessons($)), isTextDisplayOnly: true }
      case 'forget':
        await saveLessons($, [])
        note = 'All lessons forgotten.'
        break
      case 'status':
        break
      default:
        note = `Unknown option "${arg}".`
    }

    const settings = await read($, settingsAtom)
    const stats = await read($, statsAtom)
    const lessonCount = await read($, lessonCountAtom)
    const text = [note, statusText(settings, stats, lessonCount)].filter(Boolean).join('\n\n')

    return { text, isTextDisplayOnly: true }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const settings = await read($, settingsAtom)
    const stats = await read($, statsAtom)
    const shown = await read($, suggestionAtom)
    const gemini = await read($, geminiAtom)
    const needsSetup =
      settings.enabled &&
      settings.gemini &&
      !gemini.isDismissed &&
      (gemini.status === 'missing' || gemini.status === 'installing' || gemini.status === 'failed' || gemini.status === 'signed-out')
    if (settings.enabled && stats.sent === 0 && gemini.runs === 0 && shown === null && !needsSetup) return next(e)
    // The overlay's Model router card says the same; only a suggestion or the Gemini setup, which need an answer, stay.
    if (shown === null && !needsSetup && (await isCardShowing($, memory.card))) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)

    if (needsSetup && shown === null) {
      const text =
        gemini.status === 'installing'
          ? 'Installing the Antigravity CLI for Gemini helpers…'
          : gemini.status === 'failed'
            ? `Antigravity CLI install failed: ${clip(gemini.error ?? 'unknown error', 80)}`
            : gemini.status === 'signed-out'
              ? 'Antigravity CLI is installed but lists no Gemini models: run `agy` once in a terminal to sign in.'
              : 'Gemini helpers need the Antigravity CLI (agy), which is not installed.'
      return (
        <Box>
          <Text dimColor>{text} </Text>
          {(gemini.status === 'missing' || gemini.status === 'failed') && (
            <Button key="router-gemini-install" variant="primary" label="Install" onPress={() => installGemini($, memory)} />
          )}
          {gemini.status === 'signed-out' && (
            <Button key="router-gemini-check" variant="primary" label="Check again" onPress={() => checkGemini($, memory)} />
          )}
          {gemini.status !== 'installing' && (
            <Button key="router-gemini-later" label="Not now" onPress={() => setGemini($, g => ({ ...g, isDismissed: true }))} />
          )}
          {gemini.status !== 'installing' && (
            <Button key="router-gemini-off" label="Turn off Gemini" onPress={() => changeSettings($, s => ({ ...s, gemini: false }))} />
          )}
        </Box>
      )
    }

    if (!settings.enabled) {
      return (
        <Box>
          <Text dimColor>Helpers are off </Text>
          <Button
            key="router-on"
            label="Turn on"
            onPress={() => changeSettings($, s => ({ ...s, enabled: true }))}
          />
        </Box>
      )
    }

    if (shown) {
      const answer = await read($, answerAtom)
      const who = shown.kind === 'lead' ? LABEL[shown.from] : `The ${LABEL[shown.from]} helper`
      const to = shown.to
      const advisor = shown.kind === 'lead' && settings.advisor ? advisorTier(shown.from, shown.from, settings.upTo) : null
      return (
        <Box flexDirection="column">
          <Text>
            ⚠ {who} looks stuck on "{clip(shown.task.replace(/\s+/g, ' ').trim(), 50)}": {shown.evidence.join(', ')}.
          </Text>
          {answer && <Text dimColor>{answer.text ?? 'Asking Haiku why…'}</Text>}
          {shown.kind === 'lead' && memory.leadContext >= 50_000 && (
            <Text dimColor>
              Switching models writes this conversation into the new model's cache once: {kTokens(memory.leadContext)} tokens, about{' '}
              {formatUsd(rewriteUsd(to, memory.leadContext, memory.leadWrite))} on {LABEL[to]}.
              {advisor ? ` Asking ${LABEL[advisor]} first costs a few cents.` : ''}
            </Text>
          )}
          <Box>
            {shown.kind === 'lead' && (
              <Button key="router-switch" variant="primary" label={`Switch to ${LABEL[to]}`} onPress={() => switchModel($, to)} />
            )}
            {(to === 'opus' || to === 'fable') && (
              <Button key="router-expert" label={`Use ${LABEL[to]} expert`} onPress={() => allowExpert($, to)} />
            )}
            {advisor && !answer && (
              <Button key="router-ask-first" label={`Ask ${LABEL[advisor]} first`} onPress={() => askFromSuggestion($, memory)} />
            )}
            {!answer && <Button key="router-why" label="Why?" onPress={() => explainSuggestion($, memory)} />}
            <Button key="router-dismiss" label="Dismiss" onPress={() => clearSuggestion($)} />
          </Box>
        </Box>
      )
    }

    const lessonCount = await read($, lessonCountAtom)
    const last = await read($, lastAtom)
    const running = await read($, runningAtom)

    return (
      <Box>
        <Text dimColor>{bandText(stats, lessonCount, last, running, gemini.runs)} </Text>
        <Button
          key="router-off"
          label="Off"
          onPress={() => changeSettings($, s => ({ ...s, enabled: false }))}
        />
      </Box>
    )
  })
}

/** At the end of a lead turn: is there enough evidence to suggest a stronger model? */
async function afterLeadTurn($: EngineInterface, memory: Memory, turnId: string, answer: string): Promise<void> {
  const lead = memory.lead
  if (!lead || lead.turnId !== turnId) return
  memory.lead = null
  memory.previousLead = { ...lead, endedAt: await $.clock.now() }

  const settings = await read($, settingsAtom)
  const tier = tierOf(await $.session.model())
  if (!settings.enabled || !tier || tier === 'fable' || memory.suggested.has(keyOf(lead.task))) return

  // Stuck again after a stronger model's advice is plainly stuck.
  const found = struggleOf(lead.actions)
  const stuck = found && lead.advice ? { ...found, reason: `${found.reason}, even after ${LABEL[lead.advice.tier]}'s advice`, isStark: true } : found
  const { score, evidence } = leadEvidence({ ...lead, stuck, answer })
  if (score < SUGGEST_SCORE) {
    if (evidence.length > 0) $.ui.log(`model-router: not enough to suggest a stronger model (${evidence.join('; ')})`, { to: 'debug' })
    return
  }
  const facts = [
    `${lead.toolCalls} tool call${lead.toolCalls === 1 ? '' : 's'} this turn${lead.retries > 0 ? `; the person said it was still not right ${lead.retries}×` : ''}`,
    ...(lead.advice ? [`the router asked ${LABEL[lead.advice.tier]} first, when ${lead.advice.reason}; the counts below are since that advice`] : []),
    ...(stuck ? [`stuck: ${stuck.reason}`] : []),
    ...factsOf(lead.actions),
  ]
  await suggest($, memory, { kind: 'lead', from: tier, to: nextTier(tier), task: lead.task, evidence }, facts)
}

/** At the end of a helper run: learn from a struggle, credit a clean run, suggest going higher when nothing higher is allowed. */
async function afterHelperRun(
  $: EngineInterface,
  memory: Memory,
  d: Dispatch,
  answer: string,
  isError: boolean,
): Promise<void> {
  d.endedAt = await $.clock.now()
  // Cut off by a Claude usage limit: not the model's failure. Counted, no lesson, and the next spawn continues it.
  if (d.cutByLimit || (isError && isQuotaText(answer))) {
    if (!d.cutByLimit) await claudeRanOut($, memory, d.tier, d, answer)
    d.isClean = false
    d.isLearned = true
    await recordRun($, routeOfClaude(d.tier), d.kind, null, d.tokens)
    d.tokens = 0
    return
  }
  const handoff = handoffOf(answer)
  const signals: string[] = []
  // Stuck on the tier it finished on: the same failure again and again, or most actions failing.
  const stuck = struggleOf(d.actions)
  if (d.struggled) signals.push(`${LABEL[d.struggled]} got stuck: ${d.struggledWhy ?? 'its actions kept failing'}`)
  if (handoff) signals.push(`${LABEL[d.tier]} handed it back: ${clip(handoff, 50)}`)
  if (isError) signals.push(`${LABEL[d.tier]} hit an error`)
  if (stuck) signals.push(`${LABEL[d.tier]} got stuck: ${stuck.reason}`)
  d.isClean = signals.length === 0 && d.struggled === null
  await recordRun($, routeOfClaude(d.tier), d.kind, d.isClean, d.tokens)
  d.tokens = 0

  if (signals.length === 0) {
    // A lifted task that ran cleanly and quickly counts toward lowering its lesson.
    if (d.isLiftedByLesson && d.steps <= QUICK_RUN_STEPS[d.tier] && d.actions.failures <= 1) {
      await saveLessons($, noteCleanRun(await loadLessons($), d.task))
    }
    return
  }
  if (d.isLearned) return
  d.isLearned = true

  const struggled = d.struggled ?? d.tier
  const why = signals[0] ?? 'struggled'
  const hits = await learn($, d.task, struggled, nextTier(struggled), why)
  if (!d.struggled) await noteLast($, d.description, d.tier, handoff ? 'handed-back' : 'struggled', why)

  // It failed at the highest tier it may use: say so, if the evidence holds up.
  const finalFailed = Boolean(handoff) || isError || stuck !== null
  const target = nextTier(d.tier)
  const isAtTop = rank(d.tier) >= rank(d.ceiling) && target !== d.tier
  const score = signals.length + (hits >= 2 ? 1 : 0)
  if (finalFailed && isAtTop && score >= SUGGEST_SCORE && !memory.suggested.has(keyOf(d.task))) {
    await suggest($, memory, {
      kind: 'helper',
      from: d.tier,
      to: target,
      task: d.task,
      evidence: hits >= 2 ? [...signals, 'it failed at this before'] : signals,
    }, [`${d.steps} step${d.steps === 1 ? '' : 's'} on ${LABEL[d.tier]}`, ...factsOf(d.actions)])
  }
}

/** A helper continued with a new message starts a run of its own: fresh counts, the new brief. */
function startRun(d: Dispatch, brief: string, now: number): void {
  if (brief.trim()) {
    d.task = brief
    for (const p of pathsOf(brief)) d.loaded.add(normalPath(p))
  }
  d.steps = 0
  d.startedAt = now
  d.actions = newActionLog()
  d.asks = 0
  d.advisedOn = null
  d.advice = null
  d.isLearned = false
  d.isClean = false
  d.endedAt = null
  d.changed.clear()
}

/** Sends a follow-up to a finished helper; resolves whether it was delivered. */
async function passOn(
  $: EngineInterface,
  memory: Memory,
  d: Dispatch,
  brief: string,
  files: readonly string[],
): Promise<boolean> {
  const endedAt = d.endedAt
  const changed = [...d.changed]
  // Busy from now, so a second follow-up in the same message does not go to it too.
  d.endedAt = null
  memory.followUps.set(d.agentId, { brief, endedAt })
  try {
    const sent = await $.session.send({ to: { agentId: d.agentId }, text: followUpText(brief, files, changed) })
    if (sent.isDelivered) return true
    $.ui.log(`model-router: could not pass a follow-up to ${d.agentId} (${sent.reason})`, { to: 'debug' })
  } catch (error) {
    $.ui.log(`model-router: could not pass a follow-up to ${d.agentId} (${String(error)})`, { to: 'debug' })
  }
  d.endedAt = endedAt
  memory.followUps.delete(d.agentId)
  return false
}

/** Which files each helper has loaded, and which of those someone else has edited since. */
function noteFile(memory: Memory, e: { tool: string; agentId?: string }, isDone: boolean): void {
  const touch = isDone ? touchOf(e as { tool: string } & Record<string, unknown>) : null
  if (!touch) return
  if (e.agentId !== undefined) memory.dispatches.get(e.agentId)?.loaded.add(touch.path)
  if (!touch.isEdit) return
  for (const d of memory.dispatches.values()) {
    if (d.agentId !== e.agentId && hasPath(d.loaded, touch.path)) d.changed.add(touch.path)
  }
}

// ---------------------------------------------------------------- Gemini (Antigravity CLI)

function isKnownGemini(v: unknown): v is { path: string; models: string[]; claudeModels?: unknown[]; mcp?: unknown[] } {
  if (typeof v !== 'object' || v === null) return false
  const o = v as Record<string, unknown>
  return typeof o.path === 'string' && Array.isArray(o.models) && o.models.every(m => typeof m === 'string') && o.models.length > 0
}

async function setGemini($: EngineInterface, change: (g: GeminiState) => GeminiState): Promise<void> {
  await update($, geminiAtom, change)
}

/** Looks for `agy` and the Gemini models this account lists. One check at a time. */
function checkGemini($: EngineInterface, memory: Memory): Promise<void> {
  if (memory.geminiBusy) return memory.geminiBusy
  const run = (async () => {
    try {
      await setGemini($, g => ({ ...g, status: g.status === 'unknown' ? 'checking' : g.status }))
      const found = await $.process.run(findAgyArgv((await $.session.machine()).sysname), { timeoutMs: 15_000 })
      const path = found.stdout.trim().split('\n').pop()?.trim() ?? ''
      if (found.exitCode !== 0 || path === '') {
        await setGemini($, g => ({ ...g, status: 'missing', path: null, models: [], error: null }))
        await $.store.set(GEMINI_KEY, null)
        return
      }
      const listed = await $.process.run([path, 'models'], { timeoutMs: 60_000 })
      const models = parseModels(listed.stdout)
      const claudeModels = parseAgyClaude(listed.stdout)
      const error = listed.exitCode === 0 ? null : (listed.stderr || listed.stdout).trim().slice(-300) || null
      const mcp = models.length > 0 ? await agyMcpServers($, path) : []
      await setGemini($, g => ({
        ...g,
        status: models.length > 0 ? 'ready' : 'signed-out',
        path,
        models,
        claudeModels,
        mcp,
        error,
      }))
      await $.store.set(GEMINI_KEY, models.length > 0 ? { path, models, claudeModels, mcp } : null)
      if (models.length > 0) $.ui.log(`model-router: Gemini helper ready (${models.length} Gemini models via ${path})`, { to: 'debug' })
    } catch (error) {
      // The module may be unloading: then nothing is left to tell.
      await setGemini($, g => ({ ...g, status: g.path ? 'signed-out' : 'missing', error: String(error).slice(0, 300) })).catch(
        () => undefined,
      )
    }
  })()
  memory.geminiBusy = run.finally(() => {
    memory.geminiBusy = null
  })
  return memory.geminiBusy
}

/** Runs Google's official installer, then checks again. Started only by the person: the Install button or /router gemini install. */
async function installGemini($: EngineInterface, memory: Memory): Promise<string> {
  if (memory.geminiBusy) await memory.geminiBusy
  const argv = installArgv((await $.session.machine()).sysname)
  if (!argv) return `No installer for this system. See https://antigravity.google/docs/cli/install`
  await setGemini($, g => ({ ...g, status: 'installing', error: null, isDismissed: false }))
  $.ui.toast('Installing the Antigravity CLI…')
  try {
    const ran = await $.process.run(argv, { timeoutMs: 300_000 })
    if (ran.exitCode !== 0) {
      const error = (ran.stderr || ran.stdout).trim().slice(-300) || `installer exited with ${ran.exitCode}`
      await setGemini($, g => ({ ...g, status: 'failed', error }))
      return `Install failed: ${error}\nInstall by hand: ${INSTALL_COMMAND}`
    }
  } catch (error) {
    await setGemini($, g => ({ ...g, status: 'failed', error: String(error).slice(0, 300) }))
    return `Install failed: ${String(error)}\nInstall by hand: ${INSTALL_COMMAND}`
  }
  await checkGemini($, memory)
  const g = await read($, geminiAtom)
  const done =
    g.status === 'ready'
      ? `Antigravity CLI installed: Gemini helpers are ready (${g.models.map(labelOf).join(', ')}).`
      : 'Antigravity CLI installed. Run `agy` once in a terminal to sign in with your Google account, then /router gemini check.'
  $.ui.toast(done)
  return done
}

/** The Gemini helper's spawn: off or not set up refuses; otherwise pick the model, write the brief to a file, and run it on Haiku. */
/** What the router already knows about a brief moved here from a Claude helper: no second Haiku call. */
type Known = { tier: RouterTier; kind: TaskKind; critical: boolean; reason: string }

/** A Gemini spawn that the Google plan's quota cannot take: run it as this Claude helper spawn instead. */
type Reroute = { reroute: AgentSpawnInput }

const isReroute = (r: AgentSpawnResult | Reroute): r is Reroute => 'reroute' in r

async function spawnGemini(
  $: EngineInterface,
  memory: Memory,
  e: AgentSpawnInput,
  next: (e: AgentSpawnInput) => Promise<AgentSpawnResult>,
  known: Known | null = null,
): Promise<AgentSpawnResult | Reroute> {
  const settings = await read($, settingsAtom)
  const g = await read($, geminiAtom)
  const refuse = (deny: string): AgentSpawnResult => ({ deny })
  if (!settings.enabled || !settings.gemini) {
    return refuse('The Gemini helper is off (/router gemini on turns it on). Use a Claude helper or do it yourself.')
  }
  if (g.status !== 'ready' || !g.path) {
    return refuse(`The Gemini helper is not set up: ${geminiStatusText(g, true).split('\n')[1] ?? 'not checked yet'} Use a Claude helper meanwhile.`)
  }

  // The kind of task, how hard and how critical it is pick the model, from the strengths sheet and what failed before.
  const verdict = known ? null : await classify($, e.prompt, [])
  const tier: RouterTier = known?.tier ?? verdict?.tier ?? 'sonnet'
  const kind: TaskKind = known?.kind ?? verdict?.kind ?? kindByRules(e.prompt)
  const critical = known?.critical ?? verdict?.critical ?? isCriticalByRules(e.prompt)
  const now = await $.clock.now()
  // The same task sent again after an Antigravity run finished it: that model did not do the job.
  const earlier = [...memory.agyRuns.values()]
    .filter(
      r =>
        r.endedAt !== null &&
        !r.quotaCut &&
        !r.isUnjudged &&
        now - r.endedAt < RESEND_WINDOW_MS &&
        (r.isOk ? isFailedResend(r.task, e.prompt) : isSameTask(r.task, e.prompt)),
    )
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0]
  if (earlier && !earlier.isLearned) {
    earlier.isLearned = true
    await saveRouteLessons($, addRouteLesson(await loadRouteLessons($), earlier.task, earlier.kind, familyOf(earlier.model), 'the lead sent it again', now))
  }
  // The Google quota is one pool for every model agy serves: when it is out, the best fitting Claude helper takes the task.
  if (isGoogleOut(await loadExhausted($), now) && !memory.rerouted.has(e.tool_use_id)) {
    memory.rerouted.add(e.tool_use_id)
    const parentTier = tierOf(e.parentModel) ?? tierOf(await $.session.model()) ?? 'opus'
    const onClaude = bestClaudeTier(tier, kind, critical, parentTier)
    const helper = claudeHelperFor(onClaude)
    $.ui.log(`↪ "${clip(e.description, 50)}" runs on Claude ${LABEL[onClaude]} instead: the Google plan's quota is out (${kind}${critical ? ', critical' : ''})`)
    await noteLast($, e.description, onClaude, 'sent', `Google quota out: ${LABEL[onClaude]} instead`)
    return {
      reroute: {
        ...e,
        subagentType: helper === 'quick-fix' ? QUICK_FIX_TYPE : WORKER_TYPE,
        model: onClaude,
      },
    }
  }
  const claudeModels = isThirdPartyOut(await loadExhausted($), now) ? [] : (g.claudeModels ?? [])
  const pick = pickAgyModel(tier, kind, [...g.models, ...claudeModels], { lessons: await loadRouteLessons($), task: e.prompt, critical })
  if (!pick) return refuse('No Gemini model is available on this account. Use a Claude helper.')
  const model = pick.model

  const dir = await geminiDir($)
  const runKey = `${(await $.clock.now()).toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const briefPath = `${dir}/brief-${runKey}.md`
  await $.fs.write(briefPath, e.prompt)

  // With the claude-overlay running here, the run shows in its panel, live where a python3 can filter agy's stream.
  const overlay = await overlayDir($)
  const agentsFile = overlay ? `${overlay}/agents/${agentFileName(runKey)}` : null
  const python = agentsFile ? await geminiPython($, memory) : null
  const stream = agentsFile && python ? { python, script: `${$.plugin.root}/scripts/agy_stream.py`, agentsFile } : null

  // Headless agy denies whatever it would ask about: this run's settings let it edit the project and run commands.
  const settingsPath = `${dir}/settings-${runKey}.json`
  await $.fs.write(settingsPath, agyRunSettings(await agyUserSettings($), await $.session.cwd()))

  const result = await next({ ...e, model: 'haiku', prompt: wrapBrief(agyCommand(g.path, model, briefPath, stream, settingsPath), model, e.prompt) })
  if (result.deny !== undefined || result.agentId === undefined) return result
  memory.geminiRuns.set(result.agentId, tier)
  memory.agyRuns.set(result.agentId, { task: e.prompt, kind, model, endedAt: null, isOk: null, isLearned: false, quotaCut: false })
  const sessionId = await $.session.id()
  const record = newRecord(sessionId, runKey, result.agentId, e.description || clip(e.prompt, 60), model, tier, await $.clock.now())
  const run: GeminiRun = { record, file: agentsFile, briefPath, run: null, counted: false }
  memory.geminiAgents.set(result.agentId, run)
  await writeAgent($, run)
  await setGemini($, s => ({ ...s, runs: s.runs + 1 }))
  await noteLast($, e.description, tier, 'sent', `Gemini: ${labelOf(model)}`)
  $.ui.log(`↘ ${labelOf(model)} (Antigravity CLI) on "${clip(e.description, 50)}": ${kind}, ${known ? `${known.reason}; ` : ''}${pick.why}`)
  return result
}

/** A Gemini run's tokens, priced at the Claude tier it stood in for: Claude usage not spent. */
const savedBy = (run: AgyRun, tier: RouterTier): number =>
  costOf({ input_tokens: run.tokensIn, output_tokens: run.tokensOut, cache_read_input_tokens: run.cached, cache_creation_input_tokens: 0 }, tier)

/** A helper's Bash call ended: when it was the agy run, count its tokens and show where it stands. */
async function noteGeminiRun(
  $: EngineInterface,
  memory: Memory,
  agentId: string,
  tier: RouterTier,
  result: unknown,
  e: Record<string, unknown>,
): Promise<void> {
  const out = result as { stdout?: string; stderr?: string; backgroundTaskId?: string } | undefined
  const stdout = out?.stdout ?? ''
  const run = parseAgyRun(stdout)
  const tracked = memory.geminiAgents.get(agentId)
  const isAgy = run !== null || (tracked !== undefined && isAgyCall(tracked, e))
  if (!isAgy) return
  // Its command went on in the background: nothing to judge yet. The result comes beside its brief.
  const isEmpty = stdout.trim() === '' && (out?.stderr ?? '').trim() === ''
  if (!run && tracked && (isEmpty || e.run_in_background === true || typeof out?.backgroundTaskId === 'string')) {
    tracked.isAway = true
    return
  }
  if (run && !tracked?.run) await setGemini($, g => ({ ...g, savedUsd: g.savedUsd + savedBy(run, tier) }))
  if (!tracked) return
  // Nothing is lost: agy's result is kept beside its brief, whatever happens to the helper next.
  try {
    await $.fs.write(resultPathOf(tracked.briefPath), stdout || (out?.stderr ?? ''))
  } catch {
    // the result still reaches the helper
  }
  // The Google quota ran out mid-run: that model is out until its reset, and the next spawn of the task continues it.
  const a = memory.agyRuns.get(agentId)
  const details = agyDetails(stdout)
  const said = `${details.response}\n${out?.stderr ?? ''}${run ? '' : `\n${stdout}`}`
  if (a && run?.status !== 'SUCCESS' && isQuotaText(said)) {
    const now = await $.clock.now()
    a.quotaCut = true
    await saveExhausted($, markGoogle(await loadExhausted($), outUntil(said, now)))
    memory.interrupted.set(keyOf(a.task), {
      task: a.task,
      plan: 'google',
      model: labelOf(a.model),
      progress: details.response,
      conversationId: details.conversationId,
      at: now,
    })
    $.ui.log(`⏸ The Google plan's quota ran out mid-run (${labelOf(a.model)}); its changes stay in the working tree and the best fitting Claude helper continues them`)
  }
  await noteThirdParty($, run)
  tracked.run = run ?? tracked.run
  const r = tracked.record
  if (run) r.tokens = tokensOf(run)
  r.activity = !run
    ? 'Gemini gave no result'
    : run.status === 'SUCCESS'
      ? 'Gemini finished: checking its work'
      : `Gemini ended: ${run.status}`
  r.updated = (await $.clock.now()) / 1000
  await writeAgent($, tracked)
}

/** agy's limit on the Claude models it serves: those are out until it resets, its Gemini models are not. */
async function noteThirdParty($: EngineInterface, run: AgyRun | null): Promise<void> {
  if (!run?.error || !isThirdPartyLimit(run.error)) return
  await saveExhausted($, markThirdParty(await loadExhausted($), outUntil(run.error, await $.clock.now())))
}

/** The result a run in the background left beside its brief; null while it still works. */
async function resultOf($: EngineInterface, tracked: GeminiRun): Promise<AgyRun | null> {
  try {
    return parseAgyRun(await $.fs.read(resultPathOf(tracked.briefPath)))
  } catch {
    return null
  }
}

const isAgyCall = (tracked: GeminiRun, e: Record<string, unknown>): boolean =>
  typeof e.command === 'string' && e.command.includes(tracked.briefPath)

/** The helper starts the agy command: its row says Gemini is at work (the live filter takes over from there). */
async function startGeminiCommand($: EngineInterface, memory: Memory, agentId: string, e: Record<string, unknown>): Promise<void> {
  const tracked = memory.geminiAgents.get(agentId)
  if (!tracked || !isAgyCall(tracked, e)) return
  tracked.record.activity = `${tracked.record.model_label} is working`
  tracked.record.updated = (await $.clock.now()) / 1000
  await writeAgent($, tracked)
}

/** The helper's run ended (its turn, or a report of a run stopped or failed): final status, and the totals. */
async function endGeminiRun(
  $: EngineInterface,
  memory: Memory,
  agentId: string,
  how: Parameters<typeof finalStatus>[1],
  answer: string,
): Promise<void> {
  const tracked = memory.geminiAgents.get(agentId)
  if (!tracked || tracked.counted) return
  const r = tracked.record
  if (tracked.isAway && !tracked.run) {
    const run = await resultOf($, tracked)
    // The helper only waits for its command: its turn ended, the run did not.
    if (!run && (how === 'answer' || how === 'completed') && handoffOf(answer) === null) return
    if (run) {
      tracked.run = run
      r.tokens = tokensOf(run)
      await noteThirdParty($, run)
      await setGemini($, g => ({ ...g, savedUsd: g.savedUsd + savedBy(run, r.tier) }))
    }
  }
  tracked.counted = true
  r.status = finalStatus(tracked.run, how, answer)
  r.activity = finalActivity(r.status, tracked.run, answer)
  const now = await $.clock.now()
  r.updated = now / 1000
  await writeAgent($, tracked)
  // The Haiku helper checking Gemini's work hit a Claude usage limit: Gemini's own result decides, and it is kept.
  const isWrapperCut = memory.wrapperCut.has(agentId) || (how === 'error' && isQuotaText(answer))
  if (isWrapperCut) {
    memory.wrapperCut.delete(agentId)
    const finished = tracked.run?.status === 'SUCCESS'
    if (finished) {
      r.status = 'done'
      r.activity = 'Gemini finished; Claude ran out before checking it'
      await writeAgent($, tracked)
      $.ui.toast(`Gemini finished "${clip(r.name, 40)}", but Claude hit its usage limit before checking it. The changes are in the working tree; agy's result is in ${tracked.briefPath.replace(/\.md$/, '.result.json')}.`)
    }
    await learnFromAgyRun($, memory, agentId, finished ? true : null, tracked.run, now, r.activity)
  } else {
    await learnFromAgyRun($, memory, agentId, r.status === 'stopped' ? null : r.status === 'done', tracked.run, now, r.activity)
  }
  try {
    await addUsage($, r.session_id, now, tracked.run, tracked.run ? savedBy(tracked.run, r.tier) : 0, r.status === 'failed')
    await writeGeminiCard($)
  } catch (error) {
    $.ui.log(`model-router: Gemini totals not written (${String(error)})`, { to: 'debug' })
  }
}

/** An Antigravity run ended: into the usage record, and a lesson for its model when it failed. Never fails the run. */
async function learnFromAgyRun(
  $: EngineInterface,
  memory: Memory,
  agentId: string,
  isOk: boolean | null,
  run: AgyRun | null,
  now: number,
  why: string,
): Promise<void> {
  const a = memory.agyRuns.get(agentId)
  if (!a || isOk === null) return
  try {
    a.endedAt = now
    a.isOk = isOk
    // A run the quota cut off says nothing about the model: counted, but neither a success nor a lesson.
    if (a.quotaCut) {
      await recordRun($, routeOfAgy(a.model), a.kind, null, run ? run.tokensIn + run.tokensOut : 0)
      return
    }
    // Nor does one without a result, or one that another limit or the clock stopped.
    if (!isOk && (run === null || isCutOff(run.error ?? '') || isQuotaText(why))) {
      a.isUnjudged = true
      await recordRun($, routeOfAgy(a.model), a.kind, null, run ? run.tokensIn + run.tokensOut : 0)
      return
    }
    await recordRun($, routeOfAgy(a.model), a.kind, isOk, run ? run.tokensIn + run.tokensOut : 0)
    const lessons = await loadRouteLessons($)
    if (isOk) {
      await saveRouteLessons($, noteRouteSuccess(lessons, a.task, a.kind, familyOf(a.model)))
    } else if (!a.isLearned) {
      a.isLearned = true
      await saveRouteLessons($, addRouteLesson(lessons, a.task, a.kind, familyOf(a.model), clip(why, 60), now))
      $.ui.log(`model-router learned: ${labelOf(a.model)} failed at ${a.kind} work like "${clip(a.task.replace(/\s+/g, ' ').trim(), 60)}"`, { to: 'debug' })
    }
  } catch (error) {
    $.ui.log(`model-router: Antigravity run not recorded (${String(error)})`, { to: 'debug' })
  }
}

async function loadExhausted($: EngineInterface): Promise<Exhausted> {
  return pruneExhausted(readExhausted(await $.store.get(EXHAUSTED_KEY)), await $.clock.now())
}

async function saveExhausted($: EngineInterface, ex: Exhausted): Promise<void> {
  await $.store.set(EXHAUSTED_KEY, ex)
}

/** A Claude usage limit hit `tier`: out until its reset, and the helper's run (when there is one) is continued by the next model. */
async function claudeRanOut($: EngineInterface, memory: Memory, tier: RouterTier, d: Dispatch | null, said: string): Promise<void> {
  const now = await $.clock.now()
  await saveExhausted($, markClaude(await loadExhausted($), tier, outUntil(said, now)))
  if (d) {
    d.cutByLimit = true
    memory.interrupted.set(keyOf(d.task), { task: d.task, plan: 'claude', model: LABEL[d.tier], progress: said, conversationId: null, at: now })
  }
  $.ui.log(`⏸ Claude ${LABEL[tier]} hit its usage limit${d ? `; "${clip(d.description, 40)}" is continued by the next model from its partial changes` : ''}`)
}

/** A brief for a task a usage limit cut off gets the note to continue from the partial changes, once. */
function continued(memory: Memory, e: AgentSpawnInput, now: number): AgentSpawnInput {
  for (const [key, i] of memory.interrupted) {
    if (now - i.at > INTERRUPTED_MS) {
      memory.interrupted.delete(key)
      continue
    }
    if (key === keyOf(e.prompt) || isSameTask(i.task, e.prompt)) {
      memory.interrupted.delete(key)
      return { ...e, prompt: `${continueNote(i)}${e.prompt}` }
    }
  }
  return e
}

async function loadLedger($: EngineInterface): Promise<Ledger> {
  return readLedger(await $.store.get(LEDGER_KEY))
}

/** One finished helper run into the usage record across sessions. Never fails the run. */
async function recordRun($: EngineInterface, route: string, kind: TaskKind, isOk: boolean | null, tokens: number): Promise<void> {
  try {
    await $.store.set(LEDGER_KEY, addToLedger(await loadLedger($), await $.clock.now(), route, kind, isOk, tokens))
  } catch (error) {
    $.ui.log(`model-router: usage not recorded (${String(error)})`, { to: 'debug' })
  }
}

async function loadRouteLessons($: EngineInterface): Promise<RouteLesson[]> {
  const stored = await $.store.get(ROUTE_LESSONS_KEY)
  return Array.isArray(stored) ? stored.filter(isRouteLesson).filter(isFairLesson) : []
}

async function saveRouteLessons($: EngineInterface, lessons: RouteLesson[]): Promise<void> {
  await $.store.set(ROUTE_LESSONS_KEY, lessons)
}

/** The MCP servers configured in agy; none when it cannot say. */
async function agyMcpServers($: EngineInterface, path: string): Promise<string[]> {
  try {
    const listed = await $.process.run([path, 'mcp', 'list'], { timeoutMs: 20_000 })
    return listed.exitCode === 0 ? parseMcpList(listed.stdout) : []
  } catch {
    return []
  }
}

/** The home folder: HOME, or USERPROFILE on Windows. */
async function homeDir($: EngineInterface): Promise<string | null> {
  return (await $.env.get('HOME')) || (await $.env.get('USERPROFILE')) || null
}

/** Where the Gemini helper keeps its briefs and totals. */
async function geminiDir($: EngineInterface): Promise<string> {
  return `${(await $.env.get('CLAUDE_CONFIG_DIR')) || `${await homeDir($)}/.claude`}/model-router/gemini`
}

/** The claude-overlay's folder (always under the home folder), or null when the overlay is not installed. */
async function overlayDir($: EngineInterface): Promise<string | null> {
  const home = await homeDir($)
  if (!home) return null
  const dir = `${home}/.claude/overlay`
  try {
    return (await $.fs.exists(dir)) ? dir : null
  } catch {
    return null
  }
}

/** A python3 for the live filter, looked for once per session; null on Windows or when there is none. */
async function geminiPython($: EngineInterface, memory: Memory): Promise<string | null> {
  if (memory.geminiPython !== undefined) return memory.geminiPython
  memory.geminiPython = null
  try {
    if (canStream((await $.session.machine()).sysname)) {
      const found = await $.process.run(FIND_PYTHON, { timeoutMs: 10_000 })
      const path = found.stdout.trim().split('\n').pop()?.trim() ?? ''
      if (found.exitCode === 0 && path.startsWith('/')) memory.geminiPython = path
    }
  } catch {
    // no python: the run shows without live steps
  }
  return memory.geminiPython
}

/** Writes the run's file for the overlay. Never fails the run. */
async function writeAgent($: EngineInterface, run: GeminiRun): Promise<void> {
  if (!run.file) return
  try {
    await $.fs.write(run.file, JSON.stringify(run.record))
  } catch (error) {
    $.ui.log(`model-router: overlay file not written (${String(error)})`, { to: 'debug' })
  }
}

/** One more run in this session's totals file. */
async function addUsage(
  $: EngineInterface,
  sessionId: string,
  now: number,
  run: AgyRun | null,
  savedUsd: number,
  isFailed: boolean,
): Promise<void> {
  const path = `${await geminiDir($)}/usage/${sessionId.replace(/[^A-Za-z0-9_-]/g, '-')}.json`
  let file: UsageFile | null = null
  try {
    file = readUsage(await $.fs.read(path))
  } catch {
    file = null
  }
  await $.fs.write(path, JSON.stringify(addRun(file, sessionId, dayOf(now), now, run, savedUsd, isFailed)))
}

/** The overlay's "Gemini" card from every session's totals of the last 30 days; nothing without the overlay or runs. */
async function writeGeminiCard($: EngineInterface): Promise<void> {
  const overlay = await overlayDir($)
  if (!overlay) return
  const dir = `${await geminiDir($)}/usage`
  const now = await $.clock.now()
  let entries: Awaited<ReturnType<EngineInterface['fs']['list']>> = []
  try {
    entries = await $.fs.list(dir)
  } catch {
    return
  }
  const files: UsageFile[] = []
  for (const f of entries) {
    if (f.kind !== 'file' || !f.name.endsWith('.json') || now - (f.mtimeMs || now) > 31 * 86_400_000) continue
    try {
      const u = readUsage(await $.fs.read(`${dir}/${f.name}`))
      if (u) files.push(u)
    } catch {
      // a file being written: next time
    }
  }
  const card = buildUsageCard(files, await $.session.id(), now)
  if (card) await $.fs.write(`${overlay}/addons/${CARD_ID}.json`, JSON.stringify(card))
}

/** Adds one of the recipes that need no account to agy, then lists agy's servers again. Started only by the person. */
async function addConnector($: EngineInterface, memory: Memory, name: string): Promise<string> {
  const g = await read($, geminiAtom)
  const recipe = MCP_RECIPES.find(r => r.name === name)
  if (!recipe) return `No recipe called "${name}". ${connectorsText(g)}`
  if (!recipe.args) return `${recipe.name} needs ${recipe.needs}, so add it yourself: ${recipe.manual}`
  if (!g.path) return 'The Antigravity CLI is not set up: /router gemini check first.'
  const ran = await $.process.run([g.path, ...recipe.args], { timeoutMs: 60_000 })
  if (ran.exitCode !== 0) return `agy could not add ${recipe.name}: ${(ran.stderr || ran.stdout).trim().slice(-300)}`
  const allowed = await allowAgyMcp($, recipe.name)
  const mcp = await agyMcpServers($, g.path)
  await setGemini($, s => ({ ...s, mcp }))
  await $.store.set(GEMINI_KEY, { path: g.path, models: g.models, claudeModels: g.claudeModels ?? [], mcp })
  return `Added ${recipe.name} to agy${allowed}. The Antigravity helper can use it from the next session (the lead is told in its instructions).\n\n${connectorsText({ ...g, mcp })}`
}

/** The person's own agy settings file, or null when there is none or it cannot be read. */
async function agyUserSettings($: EngineInterface): Promise<string | null> {
  const home = await homeDir($)
  if (!home) return null
  const path = `${home}/.gemini/antigravity-cli/settings.json`
  try {
    return (await $.fs.exists(path)) ? await $.fs.read(path) : null
  } catch {
    return null
  }
}

/** Lets headless agy runs use one MCP server's tools; says what it did, for the reply. */
async function allowAgyMcp($: EngineInterface, server: string): Promise<string> {
  const home = await homeDir($)
  if (!home) return ''
  const path = `${home}/.gemini/antigravity-cli/settings.json`
  try {
    const text = (await $.fs.exists(path)) ? await $.fs.read(path) : null
    const next = withMcpAllow(text, server)
    if (next === null) return ''
    await $.fs.write(path, next)
    return `, and allowed its tools in headless runs (\`mcp(${server}/*)\` in ${path})`
  } catch {
    return `; allow its tools yourself with \`mcp(${server}/*)\` under permissions.allow in ${path}, or headless runs cannot use it`
  }
}

async function geminiCommand($: EngineInterface, memory: Memory, sub: string): Promise<string> {
  if (sub.startsWith('connectors add ')) return addConnector($, memory, sub.slice('connectors add '.length).trim())
  let note = ''
  switch (sub) {
    case 'on':
      await changeSettings($, s => ({ ...s, gemini: true }))
      await checkGemini($, memory)
      note = 'Gemini helper on.'
      break
    case 'off':
      await changeSettings($, s => ({ ...s, gemini: false }))
      note = 'Gemini helper off: the lead no longer sees it.'
      break
    case 'check':
      await checkGemini($, memory)
      break
    case 'install':
      note = await installGemini($, memory)
      break
    case 'connectors':
      return connectorsText(await read($, geminiAtom))
    case '':
      break
    default:
      note = `Unknown option "gemini ${sub}".`
  }
  const settings = await read($, settingsAtom)
  return [note, geminiStatusText(await read($, geminiAtom), settings.gemini)].filter(Boolean).join('\n\n')
}
