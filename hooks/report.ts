import type { RouterMove, RouterSessionRecord, RouterSettings, RouterStats, RouterTier, TierNumbers } from '../types'
import { LABEL, clip } from './classify'
import { formatUsd } from './pricing'

/**
 * What `/router` shows: this session, the subagents running now and every
 * session with helpers, in a few lines like /usage. Each session keeps its
 * totals in a file of its own, so sessions running at once never overwrite
 * each other's numbers.
 */

export const TIERS = ['haiku', 'sonnet', 'opus', 'fable'] as const

export const emptyTiers = (): TierNumbers => ({ haiku: 0, sonnet: 0, opus: 0, fable: 0 })

/** How recently a session must have written for its helpers to count as running. */
export const LIVE_MS = 10 * 60 * 1000

/** How often a session with helpers running writes its file, at most. */
export const SAVE_EVERY_MS = 60 * 1000

/** Session files read: the newest. */
export const MAX_SESSIONS = 500

/** Moves kept per session. */
export const MAX_MOVES = 20

const BAR_CELLS = 16
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function bar(share: number): string {
  const filled = Math.min(BAR_CELLS, Math.max(share > 0 ? 1 : 0, Math.round(share * BAR_CELLS)))
  return `${'█'.repeat(filled)}${'░'.repeat(BAR_CELLS - filled)}`
}

export function kTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`
  return String(Math.round(n))
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

export function dayOf(ms: number): string {
  const d = new Date(ms)
  return `${d.getDate()} ${MONTHS[d.getMonth()] ?? ''}`
}

/** How long ago, in a word or two. */
export function ago(ms: number, now: number): string {
  const s = Math.max(0, now - ms) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`
  const days = Math.floor(s / 86_400)
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days ago`
  return dayOf(ms)
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

/** A session's folder as the summary names it: its last part, or `no folder` for the desktop app's scratch folders. */
export function folderLabel(cwd: string): string {
  const trimmed = cwd.trim().replace(/\/+$/, '')
  if (!trimmed || trimmed.includes('/scratch-workspaces/')) return 'no folder'
  return trimmed.split('/').pop() || 'no folder'
}

/** A session id as a file name. */
export const fileOf = (id: string): string => `${id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)}.json`

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

function tiersOf(v: unknown): TierNumbers {
  const t = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
  return { haiku: num(t.haiku), sonnet: num(t.sonnet), opus: num(t.opus), fable: num(t.fable) }
}

const isTier = (v: unknown): v is RouterTier => v === 'haiku' || v === 'sonnet' || v === 'opus' || v === 'fable'

export function readStats(v: unknown): RouterStats {
  const s = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
  return {
    sent: num(s.sent),
    byTier: tiersOf(s.byTier),
    raised: num(s.raised),
    refused: num(s.refused),
    reused: num(s.reused),
    advised: num(s.advised),
    savedUsd: num(s.savedUsd),
    spentUsd: num(s.spentUsd),
    pings: num(s.pings),
    kept: num(s.kept),
    keptUsd: num(s.keptUsd),
    lowered: num(s.lowered),
    savedByTier: tiersOf(s.savedByTier),
    tokensByTier: tiersOf(s.tokensByTier),
  }
}

const MOVE_KINDS = new Set(['took-over', 'raised', 'suggested', 'expert', 'refused', 'advised'])

function readMove(v: unknown): RouterMove | null {
  if (typeof v !== 'object' || v === null) return null
  const m = v as Record<string, unknown>
  if (typeof m.kind !== 'string' || !MOVE_KINDS.has(m.kind) || !isTier(m.to)) return null
  return {
    at: num(m.at),
    kind: m.kind as RouterMove['kind'],
    task: typeof m.task === 'string' ? m.task : '',
    from: isTier(m.from) ? m.from : null,
    to: m.to,
    reason: typeof m.reason === 'string' ? m.reason : '',
    evidence: Array.isArray(m.evidence) ? m.evidence.filter((e): e is string => typeof e === 'string') : [],
  }
}

/** A session file's contents, or null when it is not one. */
export function readRecord(v: unknown): RouterSessionRecord | null {
  if (typeof v !== 'object' || v === null) return null
  const r = v as Record<string, unknown>
  if (r.v !== 1 || typeof r.id !== 'string' || !r.id) return null
  return {
    v: 1,
    id: r.id,
    folder: typeof r.folder === 'string' ? r.folder : 'no folder',
    title: typeof r.title === 'string' ? r.title : '',
    lead: isTier(r.lead) ? r.lead : null,
    startedAt: num(r.startedAt),
    updatedAt: num(r.updatedAt),
    endedAt: typeof r.endedAt === 'number' ? r.endedAt : null,
    running: num(r.running),
    stats: readStats(r.stats),
    moves: Array.isArray(r.moves) ? r.moves.map(readMove).filter((m): m is RouterMove => m !== null) : [],
  }
}

/** Whether a session had helpers running at its last write, and wrote recently enough for that to hold. */
export const isHelping = (r: RouterSessionRecord, now: number): boolean =>
  r.endedAt === null && r.running > 0 && now - r.updatedAt < LIVE_MS

/** One subagent running now. */
export type RunningRow = {
  /** The helper's tier, or another subagent's type and tier. */
  label: string
  task: string
  elapsedMs: number
  /** Requests it made, for the router's own helpers. */
  steps: number | null
}

function tierCounts(byTier: TierNumbers, joiner = ', '): string {
  return TIERS.filter(t => byTier[t] > 0)
    .map(t => `${LABEL[t]} ${byTier[t]}`)
    .join(joiner)
}

function moneyLine(stats: RouterStats, lead: RouterTier | null): string | null {
  if (stats.spentUsd === 0 && stats.savedUsd === 0) return null
  const would = stats.savedUsd + stats.spentUsd
  const on = lead ? LABEL[lead] : 'your model'
  if (stats.savedUsd >= 0) {
    return `Est. saved ${formatUsd(stats.savedUsd)} net: the router cost ${formatUsd(stats.spentUsd)} (helpers, hand-offs, its own calls) where ${on} alone would have spent ~${formatUsd(would)}`
  }
  return `Est. ${formatUsd(-stats.savedUsd)} more than ${on} alone: the router cost ${formatUsd(stats.spentUsd)} (helpers, hand-offs, its own calls), ${on} alone ~${formatUsd(Math.max(0, would))}`
}

/** What the cache keeper did: pings made, and whole-conversation re-writes they avoided. */
function keeperLine(stats: RouterStats): string | null {
  if (stats.pings === 0) return null
  const kept =
    stats.kept > 0
      ? `${plural(stats.kept, 're-write')} of the conversation avoided (~${formatUsd(stats.keptUsd)})`
      : 'no re-write avoided yet'
  return `Prompt cache kept warm: ${plural(stats.pings, 'ping')} · ${kept}`
}

function tierRows(stats: RouterStats): string[] {
  const used = TIERS.filter(t => stats.byTier[t] > 0)
  if (used.length === 0) return []
  const positive = used.reduce((n, t) => n + Math.max(0, stats.savedByTier[t]), 0)
  const width = Math.max(...used.map(t => LABEL[t].length))
  return used.map(t => {
    const saved = stats.savedByTier[t]
    const detail = `${plural(stats.byTier[t], 'helper')} · ~${kTokens(stats.tokensByTier[t])} tokens`
    const money = saved >= 0 ? `saved ${formatUsd(saved)}` : `cost ${formatUsd(-saved)} more`
    if (positive <= 0) return `  ${LABEL[t].padEnd(width)}  ${money} · ${detail}`
    const share = Math.max(0, saved) / positive
    return `  ${LABEL[t].padEnd(width)}  ${bar(share)} ${`${Math.round(share * 100)}%`.padStart(4)}  ${money} · ${detail}`
  })
}

function runningRows(rows: readonly RunningRow[]): string[] {
  const shown = rows.slice(0, 5)
  const width = Math.max(...shown.map(r => r.label.length))
  const lines = shown.map(r => {
    const steps = r.steps === null ? '' : `${plural(r.steps, 'step')} · `
    return `  ${r.label.padEnd(width)}  ${clip(r.task.replace(/\s+/g, ' ').trim(), 40).padEnd(40)}  ${steps}${duration(r.elapsedMs)}`
  })
  if (rows.length > shown.length) lines.push(`  + ${rows.length - shown.length} more`)
  return lines
}

/** A session's numbers in one short row. */
function sessionRow(r: RouterSessionRecord, isThis: boolean, now: number, withTitle: boolean): string {
  const mark = (isThis ? r.running > 0 : isHelping(r, now)) ? '●' : ' '
  const when = isThis ? 'this session' : ago(r.updatedAt, now)
  const parts = [r.folder]
  if (withTitle && r.title) parts.push(`"${clip(r.title, 32)}"`)
  if (withTitle && r.lead) parts.push(`${LABEL[r.lead]} lead`)
  const tiers = tierCounts(r.stats.byTier)
  parts.push(`${plural(r.stats.sent, 'helper')}${withTitle && tiers ? ` (${tiers})` : ''}`)
  if (withTitle && r.stats.raised > 0) parts.push(`${r.stats.raised} moved up`)
  if (withTitle && r.stats.advised > 0) parts.push(`${plural(r.stats.advised, 'question')} to a stronger model`)
  parts.push(r.stats.savedUsd >= 0 ? `saved ${formatUsd(r.stats.savedUsd)}` : `cost ${formatUsd(-r.stats.savedUsd)} more`)
  if (mark === '●') parts.push(`${r.running} running`)
  return `  ${mark} ${when.padEnd(13)} ${parts.join(' · ')}`
}

/** This session first, then sessions with helpers running, then the newest. */
function ordered(sessions: readonly RouterSessionRecord[], thisId: string, now: number): RouterSessionRecord[] {
  const self = sessions.filter(r => r.id === thisId)
  const others = sessions.filter(r => r.id !== thisId)
  const helping = others.filter(r => isHelping(r, now)).sort((a, b) => b.updatedAt - a.updatedAt)
  const rest = others.filter(r => !isHelping(r, now)).sort((a, b) => b.updatedAt - a.updatedAt)
  return [...self, ...helping, ...rest]
}

function allLine(sessions: readonly RouterSessionRecord[]): string {
  const helpers = sessions.reduce((n, r) => n + r.stats.sent, 0)
  const saved = sessions.reduce((n, r) => n + r.stats.savedUsd, 0)
  const spent = sessions.reduce((n, r) => n + r.stats.spentUsd, 0)
  const since = Math.min(...sessions.map(r => r.startedAt || r.updatedAt))
  const net = saved >= 0 ? `est. saved ${formatUsd(saved)} net` : `est. ${formatUsd(-saved)} more than without it`
  return `All ${plural(sessions.length, 'session')} since ${dayOf(since)}: ${plural(helpers, 'helper')} · ${net} (the router cost ${formatUsd(spent)})`
}

export type SummaryInput = {
  settings: RouterSettings
  stats: RouterStats
  lessonCount: number
  lead: RouterTier | null
  /** The router's own helpers running in this session. */
  helpersRunning: number
  /** Every subagent of this session running now. */
  running: readonly RunningRow[]
  /** Every session with helpers, this one included when it has any. */
  sessions: readonly RouterSessionRecord[]
  thisId: string
  now: number
}

/** `/router`: the session and the sessions before it in a few lines. */
export function summaryText(i: SummaryInput): string {
  const s = i.stats
  const counts =
    s.sent === 0
      ? ['none started yet']
      : [
          `${s.sent} started`,
          ...(i.helpersRunning > 0 ? [`${i.helpersRunning} running`] : []),
          ...(s.reused > 0 ? [`${plural(s.reused, 'follow-up')} reused`] : []),
          ...(s.raised > 0 ? [`${s.raised} moved up`] : []),
        ]
  if (s.advised > 0) counts.push(`${plural(s.advised, 'question')} to a stronger model`)
  const lines = [`Helpers this session: ${counts.join(' · ')}`]
  const money = moneyLine(s, i.lead)
  if (money) lines.push(money)
  const keeper = keeperLine(s)
  if (keeper) lines.push(keeper)

  const tiers = tierRows(s)
  if (tiers.length > 0) lines.push('', 'Where the savings went', ...tiers)
  if (i.running.length > 0) lines.push('', 'Running now', ...runningRows(i.running))

  const others = i.sessions.filter(r => r.id !== i.thisId)
  if (others.length > 0) {
    const all = ordered(i.sessions, i.thisId, i.now)
    const shown = all.slice(0, 4)
    lines.push('', 'Sessions', ...shown.map(r => sessionRow(r, r.id === i.thisId, i.now, false)))
    const more = all.length - shown.length
    lines.push(`  ${allLine(i.sessions)}${more > 0 ? ` · ${more} more in /router sessions` : ''}`)
  }

  const st = i.settings
  lines.push(
    '',
    `Helpers ${st.enabled ? 'on' : 'off'}${i.lead ? ` (${LABEL[i.lead]} lead)` : ''} · briefing ${st.briefAt > 0 ? `from ${kTokens(st.briefAt)} tokens` : 'always'} · cache keeper ${st.warm > 0 ? `on (${st.warm})` : 'off'} · expert ${st.upTo ? `up to ${LABEL[st.upTo]}` : 'off'} · advisor ${st.advisor ? 'on' : 'off'} · effort ${st.effort} · ${plural(i.lessonCount, 'lesson')} learned`,
    '/router sessions · /router moves · /router-ask <question> about a move up · /router status for settings',
  )
  return lines.join('\n')
}

/** `/router sessions`: every session with helpers, newest first. */
export function sessionsText(sessions: readonly RouterSessionRecord[], thisId: string, now: number): string {
  if (sessions.length === 0) return 'No session has started a helper yet.'
  const all = ordered(sessions, thisId, now)
  const shown = all.slice(0, 25)
  const lines = ['Sessions with helpers (● has helpers running)', ...shown.map(r => sessionRow(r, r.id === thisId, now, true))]
  if (all.length > shown.length) lines.push(`  + ${all.length - shown.length} older`)
  lines.push('', allLine(sessions))
  return lines.join('\n')
}
