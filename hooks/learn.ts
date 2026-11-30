import type { RouterLesson, RouterTier } from '../types'
import { TIERS, rank } from './classify'

/** How many lessons are kept; the oldest go first. */
export const MAX_LESSONS = 100

/** How alike a new task must be to a lesson for the lesson to set a floor. */
export const FLOOR_SIMILARITY = 0.4

/** How alike a lesson must be to be shown to the classifier as a hint. */
export const HINT_SIMILARITY = 0.15

/** Failed tool calls in one helper run that count as struggling. */
export const STRUGGLE_ERRORS = 3

/** How alike two briefs must be for the second to count as the same task sent again. */
export const RESEND_SIMILARITY = 0.6

/** How long after a helper finished a re-sent brief still points back at it. */
export const RESEND_WINDOW_MS = 30 * 60 * 1000

/** Clean, quick runs of a task a lesson lifted before the lesson drops a tier again. */
export const CLEAN_RUNS_TO_LOWER = 3

/** A lesson seen once is dropped after this long; one confirmed twice stays. */
export const LESSON_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** Times a lesson must be learned before it may lift a helper above the lead's model. */
export const HITS_ABOVE_LEAD = 2

/** Failed tool calls a helper also needs before running long lifts it above the lead's model. */
export const ERRORS_ABOVE_LEAD = 3

/** Evidence points a "go stronger?" suggestion needs. */
export const SUGGEST_SCORE = 2

/** Tool calls a lead turn needs before its own "this is beyond me" counts as a real attempt. */
export const REAL_ATTEMPT_CALLS = 5

/** How long after a turn a "still broken" still points back at it. */
export const RETRY_WINDOW_MS = 30 * 60 * 1000

/** Words that say the last turn did not do the job. */
export const RETRY =
  /\b(still (not|doesn'?t|don'?t|isn'?t|broken|fail\w*|wrong|the same|happening|there|getting)|didn'?t (work|fix|help|change)|doesn'?t work|not (fixed|working)|try again|same (error|issue|problem|bug)|that'?s (wrong|not (it|right))|wrong again|it'?s (still )?broken|you broke|made it worse|that broke)\b/i

/** The line the lead ends a message with when, after a real attempt, part of the work is beyond it. */
export const STRONGER = /^\s*Stronger model suggested:\s*(.+)$/im

/** Steps a helper on each tier gets before the next tier up takes over. */
export const STEP_CAP: Record<RouterTier, number> = {
  haiku: 15,
  sonnet: 35,
  opus: Number.POSITIVE_INFINITY,
  fable: Number.POSITIVE_INFINITY,
}

const STOP = new Set(
  `the and for that this with from have has are was were you your can could would should please just make
  then them they there here into onto when what which while also some more less very really need needs want
  wants like get got does did done doing its it's not but all any our out about over under use using used
  file files code line lines thing things way still again let lets now one two fix fixes fixed add adds
  added bug bugs error errors change changes changed update updates updated work works working broken issue
  issues problem problems help try see look check run runs running app new old task brief report reply`.split(
    /\s+/,
  ),
)

/** The content words of a brief: lowercase, three letters or more, no stopwords. */
export function wordsOf(text: string): string[] {
  const found = text.toLowerCase().match(/[a-z0-9_][a-z0-9_.\-/]*[a-z0-9_]/g) ?? []
  const words = new Set<string>()
  for (const raw of found) {
    const word = raw.replace(/^[./-]+|[./-]+$/g, '')
    if (word.length >= 3 && !STOP.has(word)) words.add(word)
  }
  return [...words].slice(0, 40)
}

/**
 * Overlap of two word lists, from 0 to 1: shared words over the shorter
 * list, so a short brief can match a longer lesson. One shared word is
 * never enough.
 */
export function similarity(a: readonly string[], b: readonly string[]): number {
  const setA = new Set(a)
  const setB = new Set(b)
  let shared = 0
  for (const word of setA) if (setB.has(word)) shared += 1
  if (shared < 2) return 0
  return shared / Math.min(setA.size, setB.size)
}

/** File paths a brief names (anything with a slash or a file extension). */
export function pathsOf(text: string): string[] {
  const found = text.match(/[\w@~.-]*(?:\/[\w@.-]+)+|[\w-]+\.[a-z][a-z0-9]{0,5}\b/gi) ?? []
  return [...new Set(found.map(p => p.toLowerCase().replace(/^\.\//, '')))]
}

/**
 * Whether `later` is the same task as `earlier` sent again: alike in words,
 * and not about different files (the same edit to another file is a new task).
 */
export function isSameTask(earlier: string, later: string): boolean {
  if (similarity(wordsOf(earlier), wordsOf(later)) < RESEND_SIMILARITY) return false
  const a = pathsOf(earlier)
  const b = pathsOf(later)
  if (a.length > 0 && b.length > 0 && !a.some(p => b.includes(p))) return false
  return true
}

export const higher = (a: RouterTier | null, b: RouterTier | null): RouterTier | null => {
  if (a === null) return b
  if (b === null) return a
  return rank(a) >= rank(b) ? a : b
}

/** The tier above `tier`, or `tier` itself at the top. */
export const nextTier = (tier: RouterTier): RouterTier =>
  TIERS[Math.min(rank(tier) + 1, TIERS.length - 1)] ?? tier

export type LessonMatch = { lesson: RouterLesson; score: number }

/** The lessons most like `text`, best first, down to `min` similarity. */
export function matchLessons(lessons: readonly RouterLesson[], text: string, min: number): LessonMatch[] {
  const words = wordsOf(text)
  return lessons
    .map(lesson => ({ lesson, score: similarity(words, lesson.words) }))
    .filter(m => m.score >= min)
    .sort((x, y) => y.score - x.score || rank(y.lesson.minTier) - rank(x.lesson.minTier))
}

/**
 * Records that a task needed at least `minTier` because `struggled` did not
 * manage it. A lesson about the same task is raised and counted again, never
 * lowered.
 */
export function addLesson(
  lessons: readonly RouterLesson[],
  text: string,
  struggled: RouterTier,
  minTier: RouterTier,
  why: string,
  at: number,
): RouterLesson[] {
  const words = wordsOf(text)
  if (words.length === 0) return [...lessons]

  const same = lessons.findIndex(l => similarity(words, l.words) >= 0.7)
  const old = same >= 0 ? lessons[same] : undefined
  if (old) {
    const raised: RouterLesson = {
      ...old,
      minTier: higher(old.minTier, minTier) ?? minTier,
      struggled: higher(old.struggled, struggled) ?? struggled,
      hits: old.hits + 1,
      cleanRuns: 0,
      why,
      at,
    }
    return [...lessons.slice(0, same), raised, ...lessons.slice(same + 1)].sort((x, y) => y.at - x.at)
  }

  const fresh: RouterLesson = {
    text: text.replace(/\s+/g, ' ').trim().slice(0, 160),
    words,
    struggled,
    minTier,
    why,
    hits: 1,
    at,
  }
  return [...lessons, fresh].sort((x, y) => y.at - x.at).slice(0, MAX_LESSONS)
}

/**
 * A task a lesson lifted ran cleanly: count it, and after enough clean runs
 * lower the lesson a tier, or drop it once it is back at the tier that
 * struggled. Lessons that only ever ratchet up would put everything on the
 * dearest model in the end.
 */
export function noteCleanRun(lessons: readonly RouterLesson[], text: string): RouterLesson[] {
  const match = matchLessons(lessons, text, FLOOR_SIMILARITY)[0]?.lesson
  if (!match) return [...lessons]
  const cleanRuns = (match.cleanRuns ?? 0) + 1
  if (cleanRuns < CLEAN_RUNS_TO_LOWER) {
    return lessons.map(l => (l === match ? { ...l, cleanRuns } : l))
  }
  const down = TIERS[rank(match.minTier) - 1]
  if (!down || rank(down) <= rank(match.struggled)) return lessons.filter(l => l !== match)
  return lessons.map(l => (l === match ? { ...l, minTier: down, cleanRuns: 0 } : l))
}

/** Drops lessons seen only once that are older than LESSON_TTL_MS. */
export function pruneLessons(lessons: readonly RouterLesson[], now: number): RouterLesson[] {
  return lessons.filter(l => l.hits >= 2 || now - l.at < LESSON_TTL_MS)
}

export type LeadTurnFacts = {
  toolCalls: number
  toolErrors: number
  /** How many times the person said the same task still did not work. */
  retries: number
  answer: string
}

/**
 * Whether a lead turn shows enough evidence that its model is out of its depth,
 * and that evidence in plain words. A lead's own "this is beyond me" counts only
 * after a real attempt, and never suffices alone.
 */
export function leadEvidence(t: LeadTurnFacts): { score: number; evidence: string[] } {
  let score = 0
  const evidence: string[] = []
  if (t.toolErrors >= 6) {
    score += 2
    evidence.push(`${t.toolErrors} failed tool calls`)
  } else if (t.toolErrors >= 3) {
    score += 1
    evidence.push(`${t.toolErrors} failed tool calls`)
  }
  if (t.retries >= 2) {
    score += 2
    evidence.push(`you said ${t.retries} times it still did not work`)
  } else if (t.retries === 1) {
    score += 1
    evidence.push('you said it still did not work')
  }
  const said = STRONGER.exec(t.answer)?.[1]?.trim()
  if (said && t.toolCalls >= REAL_ATTEMPT_CALLS) {
    score += 1
    evidence.push(`it said: ${said.length > 80 ? `${said.slice(0, 80)}…` : said}`)
  }
  return { score, evidence }
}

export function isLesson(value: unknown): value is RouterLesson {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.text === 'string' &&
    Array.isArray(v.words) &&
    v.words.every(w => typeof w === 'string') &&
    TIERS.includes(v.minTier as RouterTier) &&
    TIERS.includes(v.struggled as RouterTier) &&
    typeof v.why === 'string' &&
    typeof v.hits === 'number' &&
    (v.cleanRuns === undefined || typeof v.cleanRuns === 'number') &&
    typeof v.at === 'number'
  )
}
