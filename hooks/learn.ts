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
    typeof v.at === 'number'
  )
}
