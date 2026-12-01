import type { EffortPreset, RouterSettings, RouterStats, RouterTier } from '../types'
import { LABEL, clip } from './classify'
import { formatUsd } from './pricing'

/**
 * The overlay add-on card: how this session's helpers split across models and
 * what that saved. The claude-overlay desktop panel shows it under its own rows
 * (see its docs/ADDONS.md). Pure functions only; hooks/overlay.tsx reads and writes the files.
 */

export const CARD_ID = 'model-router'
export const CARD_TITLE = 'Model router'
export const CARD_ORDER = 40
/** Seconds the overlay shows the card after the file was last written. */
export const CARD_TTL = 1800
export const DESCRIPTION = 'Which models your helper subagents run on, and what handing small work to them saved.'

/** Overlay limits (docs/ADDONS.md): 6 lines of 80 characters, 3 bars. */
export const LINE_CHARS = 80
export const MAX_BARS = 3

export const BAR_COLORS: Record<RouterTier, string> = { haiku: 'green', sonnet: 'claude', opus: 'orange', fable: 'red' }

/**
 * The settings the overlay shows under Settings > Add-ons: 4 rows at most, 5 choices a row.
 * They are the router's own settings, the ones /router changes, folded to fit: `helpers` is
 * on/off, general-purpose routing and the classifier, `extras` is the advisor and Gemini.
 * Not a row, but read from the same file: `band: "show"` keeps the summary above the prompt
 * while the card shows (see hidesBand).
 */
export const SETTINGS = [
  {
    id: 'helpers',
    label: 'Helpers',
    choices: [
      ['off', 'Off'],
      ['own-ai', 'Own, AI'],
      ['own-rules', 'Own, rules'],
      ['all-ai', 'All, AI'],
      ['all-rules', 'All, rules'],
    ],
    default: 'all-ai',
  },
  {
    id: 'effort',
    label: 'Helper effort',
    choices: [
      ['lean', 'Lean'],
      ['balanced', 'Balanced'],
      ['thorough', 'Thorough'],
    ],
    default: 'balanced',
  },
  {
    id: 'up',
    label: 'Expert above lead',
    choices: [
      ['off', 'Off'],
      ['opus', 'Opus'],
      ['fable', 'Fable'],
    ],
    default: 'off',
  },
  {
    id: 'extras',
    label: 'Advisor and Gemini',
    choices: [
      ['both', 'Both'],
      ['advisor', 'Advisor only'],
      ['gemini', 'Gemini only'],
      ['neither', 'Neither'],
    ],
    default: 'both',
  },
] as const

/** Whether the helper summary above the prompt hides while the card shows (the default; `band: "show"` in the settings file turns it off). */
export const hidesBand = (saved: unknown): boolean =>
  !(typeof saved === 'object' && saved !== null && (saved as Record<string, unknown>).band === 'show')

// ---- the router's settings, as the overlay shows them

const HELPERS = new Set(['off', 'own-ai', 'own-rules', 'all-ai', 'all-rules'])
const EFFORTS = new Set(['lean', 'balanced', 'thorough'])
const UPS = new Set(['off', 'opus', 'fable'])
const EXTRAS = new Set(['both', 'advisor', 'gemini', 'neither'])

/** How the overlay shows the router's settings now. */
export function overlayValues(s: RouterSettings): { helpers: string; effort: EffortPreset; up: string; extras: string } {
  return {
    helpers: s.enabled ? `${s.routeGeneral ? 'all' : 'own'}-${s.classifier === 'rules' ? 'rules' : 'ai'}` : 'off',
    effort: s.effort,
    up: s.upTo ?? 'off',
    extras: s.advisor ? (s.gemini ? 'both' : 'advisor') : s.gemini ? 'gemini' : 'neither',
  }
}

/**
 * Takes the overlay's saved choices into the router's settings. A choice counts only when it
 * differs from the one seen at the last update, so the latest change wins, whether it was
 * made in the overlay or with /router. `seen` is what the overlay's file held last time.
 */
export function applyOverlay(
  current: RouterSettings,
  saved: unknown,
  seen: Record<string, unknown>,
): { next: RouterSettings; seen: Record<string, unknown> } {
  const v = typeof saved === 'object' && saved !== null ? (saved as Record<string, unknown>) : {}
  const nowSeen: Record<string, unknown> = {}
  let next = current
  if (typeof v.helpers === 'string' && HELPERS.has(v.helpers)) {
    nowSeen.helpers = v.helpers
    if (v.helpers !== seen.helpers) {
      next =
        v.helpers === 'off'
          ? { ...next, enabled: false }
          : {
              ...next,
              enabled: true,
              routeGeneral: v.helpers.startsWith('all'),
              classifier: v.helpers.endsWith('rules') ? 'rules' : 'ai',
            }
    }
  }
  if (typeof v.effort === 'string' && EFFORTS.has(v.effort)) {
    nowSeen.effort = v.effort
    if (v.effort !== seen.effort) next = { ...next, effort: v.effort as EffortPreset }
  }
  if (typeof v.up === 'string' && UPS.has(v.up)) {
    nowSeen.up = v.up
    if (v.up !== seen.up) next = { ...next, upTo: v.up === 'off' ? null : (v.up as 'opus' | 'fable') }
  }
  if (typeof v.extras === 'string' && EXTRAS.has(v.extras)) {
    nowSeen.extras = v.extras
    if (v.extras !== seen.extras) next = { ...next, advisor: v.extras === 'both' || v.extras === 'advisor', gemini: v.extras === 'both' || v.extras === 'gemini' }
  }
  return { next, seen: nowSeen }
}

// ---- the card

/** What the other sessions of the last day did, summed. */
export type OtherSessions = { sessions: number; sent: number; savedUsd: number }

export type CardInput = {
  isOn: boolean
  stats: RouterStats
  running: number
  others: OtherSessions | null
  /** Gemini helper runs this session (they are not in the per-model bars). */
  geminiRuns?: number
}

export type Card = {
  title: string
  lines: ({ text: string; color: string } | string)[]
  bars: { label: string; percent: number; color: string }[]
  order: number
  ttl: number
  description: string
  settings: typeof SETTINGS
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

export function buildCard(input: CardInput): Card {
  const { stats, running, others, isOn, geminiRuns = 0 } = input
  const lines: Card['lines'] = []
  const bars: Card['bars'] = []
  if (!isOn && stats.sent === 0) {
    lines.push({ text: 'Helpers are off', color: 'orange' })
  } else if (stats.sent === 0) {
    lines.push({ text: 'No helpers yet', color: 'fg' })
    lines.push('Small tasks go to Haiku and Sonnet helpers')
  } else {
    lines.push({ text: `${plural(stats.sent, 'helper')}${running > 0 ? ` · ${running} running` : ''}${isOn ? '' : ' · off'}`, color: 'fg' })
    lines.push(
      stats.savedUsd > 0
        ? { text: `Saved ~${formatUsd(stats.savedUsd)} · helpers cost ${formatUsd(stats.spentUsd)}`, color: 'green' }
        : `No savings yet · helpers cost ${formatUsd(stats.spentUsd)}`,
    )
    const notes = [
      stats.raised > 0 ? `${stats.raised} moved up` : '',
      stats.reused > 0 ? `${stats.reused} reused` : '',
      stats.refused > 0 ? `${stats.refused} expert refused` : '',
      stats.advised > 0 ? `${stats.advised} asked up` : '',
      geminiRuns > 0 ? `${geminiRuns} on Gemini` : '',
    ].filter(Boolean)
    if (notes.length) lines.push(notes.join(' · '))
    const total = (Object.values(stats.byTier) as number[]).reduce((a, b) => a + b, 0)
    if (total > 0) {
      const ranked = (Object.keys(stats.byTier) as RouterTier[])
        .filter(t => stats.byTier[t] > 0)
        .sort((a, b) => stats.byTier[b] - stats.byTier[a])
      for (const t of ranked.slice(0, MAX_BARS)) {
        bars.push({ label: LABEL[t], percent: Math.round((100 * stats.byTier[t]) / total), color: BAR_COLORS[t] })
      }
    }
  }
  if (others && others.sent > 0) {
    lines.push(clip(`Other sessions, 24h: ${plural(others.sent, 'helper')} · saved ${formatUsd(others.savedUsd)}`, LINE_CHARS))
  }
  return { title: CARD_TITLE, lines, bars, order: CARD_ORDER, ttl: CARD_TTL, description: DESCRIPTION, settings: SETTINGS }
}
