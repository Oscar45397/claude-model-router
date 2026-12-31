import type { RouterTier } from '../types'
import type { AgyRun } from './gemini'
import { labelOf } from './gemini'
import { handoffOf } from './helpers'

/**
 * Gemini runs in the claude-overlay panel, from local files only (no model
 * calls, no network). Each run is one file in `~/.claude/overlay/agents/`
 * (the overlay's docs/ADDONS.md, Contract 4), so the panel draws it under its
 * session like a Claude subagent. The running totals go in one file per session
 * under `model-router/gemini/usage/`, and a "Gemini" add-on card
 * (`~/.claude/overlay/addons/gemini.json`) shows them. None of it is written
 * when the overlay's folder is not there.
 */

export type AgentStatus = 'working' | 'done' | 'failed' | 'stopped'

/** One run, as the overlay reads it. */
export type AgentRecord = {
  api: 1
  session_id: string
  id: string
  /** The Claude helper (Haiku) that runs agy: the overlay shows the run in its row. */
  agent_id: string
  name: string
  model: string
  model_label: string
  provider: 'gemini'
  /** The Claude tier the run stands in for (not part of the overlay's contract; the overlay ignores it). */
  tier: RouterTier
  status: AgentStatus
  started: number
  updated: number
  activity: string
  progress: null
  tokens: { input: number; cache_read: number; output: number }
}

/** A Gemini run while it is tracked: its record, where it goes, and the brief its command reads. isAway: its command went on in the background, so its outcome comes later. */
export type GeminiRun = { record: AgentRecord; file: string | null; briefPath: string; run: AgyRun | null; counted: boolean; isAway?: boolean }

const safeId = (s: string): string => s.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 60)

/** The overlay's agents file for a run, named before the run's helper exists. */
export const agentFileName = (runKey: string): string => `gemini-${safeId(runKey)}.json`

export function newRecord(
  sessionId: string,
  runKey: string,
  agentId: string,
  name: string,
  model: string,
  tier: RouterTier,
  nowMs: number,
): AgentRecord {
  const now = nowMs / 1000
  return {
    api: 1,
    session_id: sessionId,
    id: `gemini-${safeId(runKey)}`,
    agent_id: agentId,
    name: name.replace(/\s+/g, ' ').trim().slice(0, 120) || 'Gemini task',
    model,
    model_label: labelOf(model),
    provider: 'gemini',
    tier,
    status: 'working',
    started: now,
    updated: now,
    activity: `Starting ${labelOf(model)}`,
    progress: null,
    tokens: { input: 0, cache_read: 0, output: 0 },
  }
}

export const tokensOf = (run: AgyRun): AgentRecord['tokens'] => ({ input: run.tokensIn, cache_read: run.cached, output: run.tokensOut })

/** How a helper's whole run ended: its agy run, and how its turn or report ended. */
export function finalStatus(run: AgyRun | null, how: 'answer' | 'aborted' | 'refusal' | 'error' | 'completed' | 'failed' | 'stopped', answer: string): AgentStatus {
  if (how === 'aborted' || how === 'stopped') return 'stopped'
  if (how === 'error' || how === 'refusal' || how === 'failed') return 'failed'
  if (!run || run.status !== 'SUCCESS') return 'failed'
  return handoffOf(answer) !== null ? 'failed' : 'done'
}

/** The last line a finished helper leaves on its row. */
export function finalActivity(status: AgentStatus, run: AgyRun | null, answer: string): string {
  const handoff = handoffOf(answer)
  if (handoff) return `Handed back: ${handoff}`.slice(0, 160)
  if (status === 'done') return 'Done: Gemini finished and the work was checked'
  if (status === 'stopped') return 'Stopped'
  if (!run) return 'Gemini gave no result'
  return run.status === 'SUCCESS' ? 'The check after Gemini failed' : `Gemini ended: ${run.status}`
}

// ---------------------------------------------------------------- running totals

export type Totals = { runs: number; failed: number; input: number; cache_read: number; output: number; saved_usd: number }

/** One session's Gemini runs, by local day (YYYY-MM-DD). */
export type UsageFile = { api: 1; session_id: string; updated: number; days: Record<string, Totals> }

export const ZERO: Totals = { runs: 0, failed: 0, input: 0, cache_read: 0, output: 0, saved_usd: 0 }

const pad = (n: number): string => String(n).padStart(2, '0')

/** The local calendar day of a time. */
export function dayOf(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function addTotals(a: Totals, b: Totals): Totals {
  return {
    runs: a.runs + b.runs,
    failed: a.failed + b.failed,
    input: a.input + b.input,
    cache_read: a.cache_read + b.cache_read,
    output: a.output + b.output,
    saved_usd: a.saved_usd + b.saved_usd,
  }
}

/** A parsed usage file, or null when it is not one. */
export function readUsage(text: string): UsageFile | null {
  try {
    const v = JSON.parse(text) as Partial<UsageFile>
    if (typeof v !== 'object' || v === null || typeof v.session_id !== 'string' || typeof v.days !== 'object' || v.days === null) return null
    const days: Record<string, Totals> = {}
    for (const [day, t] of Object.entries(v.days)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || typeof t !== 'object' || t === null) continue
      const n = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0)
      const o = t as Record<string, unknown>
      days[day] = { runs: n(o.runs), failed: n(o.failed), input: n(o.input), cache_read: n(o.cache_read), output: n(o.output), saved_usd: n(o.saved_usd) }
    }
    return { api: 1, session_id: v.session_id, updated: typeof v.updated === 'number' ? v.updated : 0, days }
  } catch {
    return null
  }
}

/** The session's file with one more run on `day`. */
export function addRun(file: UsageFile | null, sessionId: string, day: string, nowMs: number, run: AgyRun | null, savedUsd: number, isFailed: boolean): UsageFile {
  const days = { ...(file?.days ?? {}) }
  days[day] = addTotals(days[day] ?? ZERO, {
    runs: 1,
    failed: isFailed ? 1 : 0,
    input: run?.tokensIn ?? 0,
    cache_read: run?.cached ?? 0,
    output: run?.tokensOut ?? 0,
    saved_usd: savedUsd,
  })
  return { api: 1, session_id: sessionId, updated: nowMs, days }
}

const sumDays = (f: UsageFile, keep: (day: string) => boolean): Totals =>
  Object.entries(f.days)
    .filter(([day]) => keep(day))
    .reduce((acc, [, t]) => addTotals(acc, t), ZERO)

export function shortCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`
  return String(Math.round(n))
}

const runsText = (n: number): string => `${n} run${n === 1 ? '' : 's'}`
const tokensText = (t: Totals): string => `${shortCount(t.input + t.cache_read + t.output)} tokens`

/** Seconds the overlay shows the card after it was written; it is rewritten at each session start and run. */
export const CARD_TTL = 6 * 3600
export const CARD_ID = 'gemini'

/** The overlay card (its add-on Contract 2): today's, this session's and the last 30 days' Gemini runs. */
export function buildUsageCard(files: readonly UsageFile[], sessionId: string, nowMs: number): Record<string, unknown> | null {
  const today = dayOf(nowMs)
  const since = dayOf(nowMs - 29 * 86_400_000)
  const day = files.reduce((acc, f) => addTotals(acc, sumDays(f, d => d === today)), ZERO)
  const month = files.reduce((acc, f) => addTotals(acc, sumDays(f, d => d >= since && d <= today)), ZERO)
  const mine = files.filter(f => f.session_id === sessionId).reduce((acc, f) => addTotals(acc, sumDays(f, () => true)), ZERO)
  if (month.runs === 0 && mine.runs === 0) return null
  const failed = (t: Totals): string => (t.failed > 0 ? ` (${t.failed} failed)` : '')
  return {
    title: 'Gemini',
    lines: [
      `Today: ${runsText(day.runs)}${failed(day)} · ${tokensText(day)}`,
      { text: `≈ $${day.saved_usd.toFixed(2)} of Claude usage not spent today`, color: day.runs > 0 ? 'green' : 'muted' },
      `This session: ${runsText(mine.runs)} · ${tokensText(mine)} · ≈ $${mine.saved_usd.toFixed(2)}`,
      `Last 30 days: ${runsText(month.runs)} · ${tokensText(month)} · ≈ $${month.saved_usd.toFixed(2)}`,
      { text: 'Counted on this computer: not your Google plan quota %', color: 'muted' },
    ],
    order: 30,
    ttl: CARD_TTL,
    description:
      "Gemini runs by model-router's Gemini helper (Antigravity CLI), counted on this computer, and the Claude usage they saved at the Claude tier each stood in for. Google does not expose the plan's quota locally, so this is not a quota percentage.",
  }
}
