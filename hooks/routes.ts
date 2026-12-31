import type { RouterTier } from '../types'
import { similarity, wordsOf } from './learn'
import type { TaskKind } from './kinds'
import { isQuotaText } from './fallback'
import { NO_HANDOFF } from './helpers'
import { KINDS, KIND_LABEL, isKind } from './kinds'

export type { TaskKind } from './kinds'

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max)}…`)

/**
 * Routing by strength. Haiku names the kind of work a brief is and how hard it
 * is; the strengths sheet below says which model does that kind of work best
 * at that level. Lessons per model and kind correct the sheet from real runs,
 * and a usage record across sessions says how the work splits between the
 * Claude subscription and the Google AI plan.
 */

// ---------------------------------------------------------------- the strengths sheet

/**
 * Which model the Antigravity helper runs, per kind and level, in order of
 * preference. Ids are those `agy models` lists: Gemini 4 models, and Claude
 * Opus and Sonnet as Antigravity serves them on the Google AI plan. A kind
 * not listed for a level uses DEFAULT_PICKS, which ranks by the Artificial
 * Analysis Intelligence Index (docs/gemini-models.md). Sources for each row
 * are in docs/strengths.md.
 */
export const DEFAULT_PICKS: Record<RouterTier, readonly string[]> = {
  haiku: ['gemini-4-hydrogen-low', 'gemini-4-hydrogen-medium'],
  sonnet: ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-xhigh'],
  opus: ['gemini-4-neon-high', 'gemini-4-carbon-high', 'gemini-4-hydrogen-xhigh', 'gemini-4-hydrogen-high'],
  fable: ['gemini-4-neon-xhigh', 'gemini-4-neon-high', 'gemini-4-carbon-high', 'gemini-4-hydrogen-xhigh'],
}

export const KIND_PICKS: Partial<Record<TaskKind, Partial<Record<RouterTier, readonly string[]>>>> = {
  // WebDev Arena (Nov 2026): Opus 1820, Sonnet xhigh 1773, Carbon 1769, Neon 1765, Hydrogen 1701.
  ui: {
    sonnet: ['gemini-4-neon-medium', 'claude-sonnet-5-5-high', 'gemini-4-hydrogen-high'],
    opus: ['claude-opus-5-5-high', 'gemini-4-neon-high'],
    fable: ['claude-opus-5-5-high', 'gemini-4-neon-xhigh'],
  },
  // Vals Code Migration: Sonnet 86.9, Opus 81.0; FrontierCode: Opus ahead of Carbon and Neon.
  refactor: {
    sonnet: ['claude-sonnet-5-5-high', 'gemini-4-hydrogen-high'],
    opus: ['claude-opus-5-5-high', 'gemini-4-neon-high'],
    fable: ['claude-opus-5-5-high', 'gemini-4-neon-xhigh'],
  },
  // SWE-bench Multimodal: Opus 70.2, Sonnet 58.3; Gemini 4 not run (Google's own claim aside).
  debug: {
    sonnet: ['claude-sonnet-5-5-high', 'gemini-4-hydrogen-high'],
    opus: ['claude-opus-5-5-high', 'gemini-4-neon-high'],
    fable: ['claude-opus-5-5-high', 'gemini-4-neon-xhigh'],
  },
  // GDPval-AA and AA-Briefcase: Opus and Sonnet ahead of Neon, Carbon behind.
  docs: {
    sonnet: ['claude-sonnet-5-5-medium', 'gemini-4-hydrogen-high'],
    opus: ['claude-opus-5-5-high', 'gemini-4-neon-high'],
    fable: ['claude-opus-5-5-high', 'gemini-4-neon-xhigh'],
  },
  // AA-Omniscience: Carbon and Neon hallucinate far less than Opus (11-14% vs 50%).
  research: {
    opus: ['gemini-4-neon-high', 'gemini-4-carbon-high', 'claude-opus-5-5-high'],
    fable: ['gemini-4-neon-xhigh', 'gemini-4-carbon-high', 'claude-opus-5-5-high'],
  },
  // GraphWalks 256K-1M: Carbon 96.2, Neon 95.2, Opus 66.8.
  long: {
    sonnet: ['gemini-4-neon-medium', 'gemini-4-hydrogen-high'],
    opus: ['gemini-4-neon-high', 'gemini-4-carbon-high'],
    fable: ['gemini-4-neon-xhigh', 'gemini-4-carbon-high'],
  },
  // structured: no benchmark found; feature and tests: all within a few points (Vibe Code Bench);
  // script: Opus, Sonnet, Carbon and Neon within 4 points (Terminal-Bench); mechanical: cheapest wins.
  // These follow DEFAULT_PICKS, and lessons correct them from real runs.
}

/** Where a model runs and who pays: a route key such as `agy:gemini-4-neon` or `claude:sonnet`. */
export type Route = string

/** The model family of an agy id, without its thinking level: `gemini-4-neon-high` → `gemini-4-neon`. */
export function familyOf(id: string): string {
  return id.replace(/-(low|medium|high|xhigh|max)$/, '')
}

export const routeOfAgy = (id: string): Route => `agy:${familyOf(id)}`
export const routeOfClaude = (tier: RouterTier): Route => `claude:${tier}`
export const isGoogleRoute = (route: Route): boolean => route.startsWith('agy:')

/** One model a lesson says failed at a kind of task, for a brief like `text`. */
export type RouteLesson = {
  text: string
  words: string[]
  kind: TaskKind
  /** The model family that failed, e.g. `gemini-4-hydrogen`. */
  family: string
  why: string
  hits: number
  /** Clean runs of a similar task on that family since: enough of them drop the lesson. */
  cleanRuns: number
  at: number
}

export const MAX_ROUTE_LESSONS = 100
export const ROUTE_LESSON_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const ROUTE_SIMILARITY = 0.35
export const ROUTE_CLEAN_RUNS = 3

export function isRouteLesson(v: unknown): v is RouteLesson {
  if (typeof v !== 'object' || v === null) return false
  const o = v as Record<string, unknown>
  return typeof o.text === 'string' && Array.isArray(o.words) && isKind(o.kind) && typeof o.family === 'string' && typeof o.hits === 'number'
}

/**
 * Up to 0.11.5 a model was also blamed for runs that went well ("HANDOFF: none needed"), that were still
 * going in the background ("no result"), or that a limit or the clock cut off. Those lessons do not count.
 */
export function isFairLesson({ why }: Pick<RouteLesson, 'why'>): boolean {
  if (typeof why !== 'string') return true
  if (/^Gemini (gave no result|ended: ERROR)/.test(why) || isQuotaText(why)) return false
  if (/print[ _-]?time-?out|\bGemini('s run)? (hit the (9|nine|time)|timed out|was cut off)\b|\bnot finished yet\b|\b(moved to|in) the background\b/i.test(why)) return false
  return !NO_HANDOFF.test(why.replace(/^Handed back:\s*/, ''))
}

/** Lessons that apply to a brief of `kind`: the same kind and a similar brief. */
export function matchRouteLessons(lessons: readonly RouteLesson[], kind: TaskKind, task: string): RouteLesson[] {
  const words = wordsOf(task)
  return lessons.filter(l => l.kind === kind && similarity(l.words, words) >= ROUTE_SIMILARITY)
}

/** Records that `family` failed at a brief of `kind`; a repeat adds a hit. Oldest go first, unconfirmed ones expire. */
export function addRouteLesson(
  lessons: readonly RouteLesson[],
  task: string,
  kind: TaskKind,
  family: string,
  why: string,
  now: number,
): RouteLesson[] {
  const words = wordsOf(task)
  const kept = lessons.filter(l => l.hits >= 2 || now - l.at < ROUTE_LESSON_TTL_MS)
  const same = kept.find(l => l.kind === kind && l.family === family && similarity(l.words, words) >= 0.7)
  if (same) {
    return kept.map(l => (l === same ? { ...l, hits: l.hits + 1, cleanRuns: 0, why, at: now } : l))
  }
  const lesson: RouteLesson = { text: clip(task.replace(/\s+/g, ' ').trim(), 300), words, kind, family, why, hits: 1, cleanRuns: 0, at: now }
  return [...kept, lesson].slice(-MAX_ROUTE_LESSONS)
}

/** A similar brief of `kind` went well on `family`: lessons against that family count it, and drop after enough. */
export function noteRouteSuccess(lessons: readonly RouteLesson[], task: string, kind: TaskKind, family: string): RouteLesson[] {
  const words = wordsOf(task)
  return lessons
    .map(l =>
      l.kind === kind && l.family === family && similarity(l.words, words) >= ROUTE_SIMILARITY ? { ...l, cleanRuns: l.cleanRuns + 1 } : l,
    )
    .filter(l => l.cleanRuns < ROUTE_CLEAN_RUNS)
}

export type AgyPick = {
  model: string
  why: string
  /** Families passed over because a lesson said they failed at a similar task. */
  avoided: string[]
  /** Nothing about as strong was left, so this is weaker than the model it stands in for. */
  isWeaker: boolean
}

export type PickOptions = {
  lessons?: readonly RouteLesson[]
  task?: string
  /** Critical work: the strongest model for its kind, at least the hard-work level. */
  critical?: boolean
}

const TIER_ORDER: readonly RouterTier[] = ['haiku', 'sonnet', 'opus', 'fable']

/**
 * The model the Antigravity helper runs for a brief: the strengths sheet's
 * first choice for its kind and level that the account lists, skipping any
 * family a lesson says failed at a similar brief or whose quota is out, for
 * one about as strong. Critical work starts at the hard-work level. Falls back
 * to the difficulty-only picks, then to the strongest model left. Null when
 * nothing fits.
 */
export function pickAgyModel(
  tier: RouterTier,
  kind: TaskKind | null,
  available: readonly string[],
  { lessons = [], task = '', critical = false }: PickOptions = {},
): AgyPick | null {
  const level = critical && TIER_ORDER.indexOf(tier) < TIER_ORDER.indexOf('opus') ? 'opus' : tier
  const have = new Set(available)
  const failed = kind ? new Set(matchRouteLessons(lessons, kind, task).map(l => l.family)) : new Set<string>()
  const byKind = kind ? (KIND_PICKS[kind]?.[level] ?? []) : []
  const order = [...byKind, ...DEFAULT_PICKS[level], ...stronger(level)]
  const avoided: string[] = []
  // A model passed over gives way to one about as strong, never a clearly weaker one.
  let floor = 0
  const note = (): string => (avoided.length > 0 ? `${avoided.map(familyLabel).join(', ')} failed at a similar task` : '')
  const reason = (why: string): string => [critical ? 'critical' : '', why, note()].filter(Boolean).join('; ')
  for (const id of order) {
    if (!have.has(id)) continue
    const family = familyOf(id)
    if (failed.has(family)) {
      if (!avoided.includes(family)) avoided.push(family)
      floor = Math.max(floor, strengthOf(id) - STRENGTH_SLACK)
      continue
    }
    if (strengthOf(id) < floor) continue
    const why = byKind.includes(id) && kind ? `strongest for ${KIND_LABEL[kind]}` : 'by how hard it is'
    return { model: id, why: reason(why), avoided, isWeaker: false }
  }
  // Nothing as strong is left: the strongest model nothing ruled out.
  const left = available
    .filter(id => (id.startsWith('gemini-4-') || id.startsWith('claude-')) && !failed.has(familyOf(id)))
    .sort((a, b) => strengthOf(b) - strengthOf(a) || levelRank(b) - levelRank(a))
  const best = avoided.length > 0 ? left[0] : (available.find(id => id.startsWith('gemini-4-hydrogen')) ?? left[0])
  if (!best) return null
  return {
    model: best,
    why: reason(avoided.length > 0 ? 'the strongest left' : 'the only model available'),
    avoided,
    isWeaker: avoided.length > 0,
  }
}

/**
 * The Claude tier that best fits a brief when the Google plan is out: the
 * first Claude model in its kind's row at its level, else the tier its
 * difficulty names. Critical work gets the strongest the lead allows. Never
 * above the lead's own model.
 */
export function bestClaudeTier(tier: RouterTier, kind: TaskKind | null, critical: boolean, lead: RouterTier): RouterTier {
  const cap = (t: RouterTier): RouterTier => (TIER_ORDER.indexOf(t) <= TIER_ORDER.indexOf(lead) ? t : lead)
  if (critical) return lead
  const level = tier === 'fable' ? 'opus' : tier
  const row = kind ? (KIND_PICKS[kind]?.[tier] ?? []) : []
  const claude = row.find(id => id.startsWith('claude-'))
  if (claude) return cap(claude.startsWith('claude-opus') ? 'opus' : claude.startsWith('claude-sonnet') ? 'sonnet' : level)
  return cap(level)
}

/**
 * How strong each family is overall: the Artificial Analysis Intelligence
 * Index at its highest level (docs/gemini-models.md). Used only to keep a
 * fallback from being clearly weaker than the model a lesson ruled out.
 */
export const STRENGTH: Record<string, number> = {
  'gemini-4-neon': 62,
  'gemini-4-carbon': 60,
  'claude-opus-5-5': 59,
  'claude-sonnet-5-5': 55,
  'gemini-4-hydrogen': 54,
}
const STRENGTH_SLACK = 3
const strengthOf = (id: string): number => STRENGTH[familyOf(id)] ?? 0
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
const levelRank = (id: string): number => LEVELS.indexOf(/-([a-z]+)$/.exec(id)?.[1] ?? '')

/** The levels above `tier`, so a lesson that rules out every pick at this level moves up instead of down. */
function stronger(tier: RouterTier): string[] {
  const order: RouterTier[] = ['haiku', 'sonnet', 'opus', 'fable']
  return order.slice(order.indexOf(tier) + 1).flatMap(t => DEFAULT_PICKS[t])
}

/**
 * What the lead is told about strengths: per kind with its own row, the
 * strongest model for hard work of that kind that the account lists. Stable
 * for a session, so the prompt cache holds.
 */
export function strengthsText(available: readonly string[]): string | null {
  const have = new Set(available)
  const lines: string[] = []
  for (const kind of KINDS) {
    const top = (KIND_PICKS[kind]?.opus ?? []).find(id => have.has(id))
    if (top) lines.push(`- ${KIND_LABEL[kind]}: ${familyLabel(top)}`)
  }
  if (lines.length === 0) return null
  return `The Antigravity helper picks its model by the kind of task, from published benchmarks and what failed before. Strongest for hard work, on the Google plan:
${lines.join('\n')}
Critical work (security, money, production data, data loss, privacy) goes to the strongest model for its kind, whichever plan pays: never send it to a cheaper helper to balance usage.`
}

/** A model family's name for people: `gemini-4-neon` → `Gemini 4 Neon`, `claude-opus-5-5` → `Claude Opus 5.5`. */
export function familyLabel(id: string): string {
  const f = familyOf(id)
  const claude = /^claude-(opus|sonnet|haiku)-(\d+)-(\d+)$/.exec(f)
  if (claude) return `Claude ${claude[1]![0]!.toUpperCase()}${claude[1]!.slice(1)} ${claude[2]}.${claude[3]}`
  const gemini = /^gemini-(\d+)-([a-z]+)$/.exec(f)
  if (gemini) return `Gemini ${gemini[1]} ${gemini[2]![0]!.toUpperCase()}${gemini[2]!.slice(1)}`
  return f
}

// ---------------------------------------------------------------- the usage record

/** One route's runs on one day. */
export type RouteDay = { runs: number; ok: number; failed: number; tokens: number; kinds: Partial<Record<TaskKind, number>> }

/** Helper runs across sessions, by day (YYYY-MM-DD) and route. Kept 30 days. */
export type Ledger = { v: 1; days: Record<string, Record<Route, RouteDay>> }

export const EMPTY_LEDGER: Ledger = { v: 1, days: {} }
export const LEDGER_DAYS = 30

export function readLedger(v: unknown): Ledger {
  if (typeof v !== 'object' || v === null) return EMPTY_LEDGER
  const o = v as Record<string, unknown>
  if (o.v !== 1 || typeof o.days !== 'object' || o.days === null) return EMPTY_LEDGER
  return { v: 1, days: o.days as Ledger['days'] }
}

export const dayKey = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

/** One finished helper run added to the record; days older than 30 are dropped. */
export function addToLedger(
  ledger: Ledger,
  now: number,
  route: Route,
  kind: TaskKind,
  /** Null for a run a usage limit cut off: it counts, but neither as a success nor a failure. */
  isOk: boolean | null,
  tokens: number,
): Ledger {
  const day = dayKey(now)
  const oldest = dayKey(now - LEDGER_DAYS * 86_400_000)
  const days: Ledger['days'] = {}
  for (const [d, routes] of Object.entries(ledger.days)) if (d >= oldest) days[d] = routes
  const routes = { ...(days[day] ?? {}) }
  const was = routes[route] ?? { runs: 0, ok: 0, failed: 0, tokens: 0, kinds: {} }
  routes[route] = {
    runs: was.runs + 1,
    ok: was.ok + (isOk === true ? 1 : 0),
    failed: was.failed + (isOk === false ? 1 : 0),
    tokens: was.tokens + Math.max(0, tokens),
    kinds: { ...was.kinds, [kind]: (was.kinds[kind] ?? 0) + 1 },
  }
  days[day] = routes
  return { v: 1, days }
}

export type RouteTotals = RouteDay & { route: Route }

/** Each route's totals over the last `days` days, most used first. */
export function totals(ledger: Ledger, now: number, days: number): RouteTotals[] {
  const from = dayKey(now - (days - 1) * 86_400_000)
  const sum = new Map<Route, RouteTotals>()
  for (const [d, routes] of Object.entries(ledger.days)) {
    if (d < from) continue
    for (const [route, r] of Object.entries(routes)) {
      const t = sum.get(route) ?? { route, runs: 0, ok: 0, failed: 0, tokens: 0, kinds: {} }
      t.runs += r.runs
      t.ok += r.ok
      t.failed += r.failed
      t.tokens += r.tokens
      for (const [k, n] of Object.entries(r.kinds)) t.kinds[k as TaskKind] = (t.kinds[k as TaskKind] ?? 0) + (n ?? 0)
      sum.set(route, t)
    }
  }
  return [...sum.values()].sort((a, b) => b.runs - a.runs)
}

/** The share of helper runs on the Google plan over the last `days` days, and how many runs that is out of. */
export function googleShare(ledger: Ledger, now: number, days = 7): { share: number; runs: number } {
  const all = totals(ledger, now, days)
  const runs = all.reduce((n, t) => n + t.runs, 0)
  const google = all.filter(t => isGoogleRoute(t.route)).reduce((n, t) => n + t.runs, 0)
  return { share: runs === 0 ? 0 : google / runs, runs }
}

/** Below this share of helper runs on the Google plan, the lead is nudged toward the Antigravity helper. */
export const NUDGE_BELOW = 0.3
/** Runs the last week needs before a share means anything. */
export const NUDGE_MIN_RUNS = 6

/**
 * The nudge: when Claude helpers have done nearly all the work lately, the
 * lead is told to lean on the Antigravity helper for borderline tasks. Null
 * when the split is fine or there is too little to go on.
 */
export function nudgeText(ledger: Ledger, now: number): string | null {
  const { share, runs } = googleShare(ledger, now)
  if (runs < NUDGE_MIN_RUNS || share >= NUDGE_BELOW) return null
  return `Over the last 7 days the Google plan took only ${Math.round(share * 100)}% of ${runs} helper runs and Claude helpers the rest. When a self-contained task could go either way, send it to the Antigravity helper. Critical work is the exception: it goes to the strongest model for it, whichever plan pays.`
}

/** `/router usage`: what each route did lately, and the split between the two plans. */
export function usageText(ledger: Ledger, now: number, lessons: readonly RouteLesson[]): string {
  const week = totals(ledger, now, 7)
  const month = totals(ledger, now, LEDGER_DAYS)
  if (month.length === 0) return 'No helper runs recorded yet. The router records every helper run (Claude and Antigravity) from now on.'
  const row = (t: RouteTotals): string => {
    const kinds = Object.entries(t.kinds)
      .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
      .slice(0, 3)
      .map(([k, n]) => `${k} ${n}`)
      .join(', ')
    const judged = t.ok + t.failed
    const ok = judged > 0 ? Math.round((t.ok / judged) * 100) : 0
    return `  ${routeName(t.route).padEnd(26)} ${String(t.runs).padStart(4)} runs · ${ok}% ok${t.tokens > 0 ? ` · ${formatTokens(t.tokens)} tokens` : ''}${kinds ? ` · ${kinds}` : ''}`
  }
  const split = (all: RouteTotals[]): string => {
    const runs = all.reduce((n, t) => n + t.runs, 0)
    const google = all.filter(t => isGoogleRoute(t.route)).reduce((n, t) => n + t.runs, 0)
    return runs === 0 ? 'no runs' : `Google plan ${Math.round((google / runs) * 100)}% · Claude ${Math.round(((runs - google) / runs) * 100)}% of ${runs} runs`
  }
  const nudge = nudgeText(ledger, now)
  const parts = [
    `Last 7 days: ${split(week)}`,
    ...week.map(row),
    '',
    `Last 30 days: ${split(month)}`,
    ...month.map(row),
  ]
  if (nudge) parts.push('', `Nudge on: ${nudge}`)
  if (lessons.length > 0) {
    parts.push('', 'Learned per model:')
    for (const l of lessons.slice(-8)) {
      parts.push(`  ${familyLabel(l.family)} failed at ${KIND_LABEL[l.kind]} like "${clip(l.text, 60)}" (${l.why}, ${l.hits}×)`)
    }
  }
  return parts.join('\n')
}

export function routeName(route: Route): string {
  if (route.startsWith('claude:')) {
    const tier = route.slice(7)
    return `Claude ${tier[0]?.toUpperCase() ?? ''}${tier.slice(1)} helper`
  }
  if (route.startsWith('agy:')) return `${familyLabel(route.slice(4))} (Google plan)`
  return route
}

const formatTokens = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n))
