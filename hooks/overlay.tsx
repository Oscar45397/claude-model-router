import type { EngineInterface } from 'claude-code'

import type { RouterSettings, RouterStats } from '../types'
import { CARD_ID, CARD_TTL, applyOverlay, buildCard, hidesBand, overlayValues } from './card'
import type { OtherSessions } from './card'
import { readRecord } from './report'

/**
 * The overlay add-on: a "Model router" card under the claude-overlay panel.
 * It writes ~/.claude/overlay/addons/model-router.json, reads model-router.settings.json
 * for the user's choices and state.json to know the overlay is running (docs/ADDONS.md).
 * It does nothing when the overlay's folder is not there.
 */

export type CardMemory = {
  last: string
  at: number
  /** The overlay's saved choices as seen at the last update (see applyOverlay). */
  seen: Record<string, unknown>
  /** When the band check last ran, and what it found. */
  checkedAt: number
  isShowing: boolean
}

export const newCardMemory = (): CardMemory => ({ last: '', at: 0, seen: {}, checkedAt: 0, isShowing: false })

/** The card is rewritten at least this often while its content stands, well inside its ttl. */
const REFRESH_MS = (CARD_TTL / 6) * 1000

/** The overlay rewrites state.json when something changes; one older than this is taken to be a closed overlay. */
export const STATE_STALE_S = 120

/** How long a band check stands: the band is drawn often, the files are read rarely. */
const CHECK_MS = 5000

const DAY_MS = 24 * 60 * 60 * 1000

/** Other sessions' files read for the day's total: the newest. */
const MAX_OTHERS = 40

async function overlayDir($: EngineInterface): Promise<string | null> {
  try {
    const home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE'))
    return home ? `${home}/.claude/overlay` : null
  } catch {
    return null
  }
}

/** Whether the overlay is running: its state.json is there, parses, and was written recently. False on any doubt. */
async function isOverlayRunning($: EngineInterface, base: string): Promise<boolean> {
  try {
    const raw = await $.fs.read(`${base}/state.json`)
    const updated = (JSON.parse(typeof raw === 'string' ? raw : '') as { updated?: unknown }).updated
    if (typeof updated !== 'number' || !Number.isFinite(updated)) return false
    return (await $.clock.now()) / 1000 - updated <= STATE_STALE_S
  } catch {
    return false
  }
}

async function text($: EngineInterface, path: string): Promise<string | null> {
  try {
    if (!(await $.fs.exists(path))) return null
    const t = await $.fs.read(path)
    return typeof t === 'string' ? t : null
  } catch {
    return null
  }
}

function parse(raw: string | null): Record<string, unknown> {
  try {
    const v = raw ? JSON.parse(raw) : {}
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    // A settings file mid-write or hand-edited wrongly reads as the defaults.
    return {}
  }
}

/** What the router's session files say the other sessions did in the last day. */
async function othersOf($: EngineInterface, ownId: string): Promise<OtherSessions | null> {
  try {
    const home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE'))
    const config = (await $.env.get('CLAUDE_CONFIG_DIR')) || (home ? `${home}/.claude` : '')
    const dir = config ? `${config}/model-router/sessions` : ''
    if (!dir || !(await $.fs.exists(dir))) return null
    const now = await $.clock.now()
    const files = (await $.fs.list(dir))
      .filter(f => f.kind === 'file' && f.name.endsWith('.json') && now - (f.mtimeMs ?? now) <= DAY_MS)
      .sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0))
      .slice(0, MAX_OTHERS)
    const total: OtherSessions = { sessions: 0, sent: 0, savedUsd: 0 }
    for (const f of files) {
      const record = readRecord(parse(await text($, `${dir}/${f.name}`)))
      if (!record || record.id === ownId || now - record.updatedAt > DAY_MS || record.stats.sent === 0) continue
      total.sessions += 1
      total.sent += record.stats.sent
      total.savedUsd += record.stats.savedUsd
    }
    return total.sessions > 0 ? total : null
  } catch {
    return null
  }
}

/**
 * Writes the card when its content changed or it is getting old, and takes the overlay's
 * choices for the router's own settings (`change` applies and stores them). Never throws.
 */
export async function refreshCard(
  $: EngineInterface,
  memory: CardMemory,
  now: { settings: RouterSettings; stats: RouterStats; running: number; sessionId: string; geminiRuns: number },
  change: (next: RouterSettings) => Promise<unknown>,
): Promise<void> {
  try {
    const base = await overlayDir($)
    if (!base || !(await $.fs.exists(base))) return
    const settingsPath = `${base}/addons/${CARD_ID}.settings.json`
    let { settings } = now
    let saved = parse(await text($, settingsPath))
    if (await isOverlayRunning($, base)) {
      // The overlay is open, so its choices count. The latest change wins: one made in the overlay is
      // taken here, one made with /router is written back to the overlay's file.
      const applied = applyOverlay(settings, saved, memory.seen)
      if (applied.next !== settings) {
        await change(applied.next)
        settings = applied.next
      }
      const shown = overlayValues(settings)
      const synced = { ...saved, ...shown }
      if (JSON.stringify(synced) !== JSON.stringify(saved)) {
        await $.fs.write(settingsPath, JSON.stringify(synced))
        saved = synced
      }
      memory.seen = applyOverlay(settings, saved, {}).seen
    }
    const card = buildCard({
      isOn: settings.enabled,
      stats: now.stats,
      running: now.running,
      geminiRuns: now.geminiRuns,
      others: await othersOf($, now.sessionId),
    })
    const body = JSON.stringify(card)
    const at = await $.clock.now()
    if (body === memory.last && at - memory.at < REFRESH_MS) return
    await $.fs.write(`${base}/addons/${CARD_ID}.json`, body)
    memory.last = body
    memory.at = at
  } catch (error) {
    $.ui.log(`model-router: the overlay card was not written (${String(error)})`, { to: 'debug' })
  }
}

/**
 * Whether the overlay is showing the card, so the helper summary above the prompt can stay away:
 * the card was written, the overlay is running, and the "Prompt band" setting is on its default
 * (hide). Any doubt (a missing or broken file, an old state.json) says no, and the summary is drawn.
 * Checked every few seconds.
 */
export async function isCardShowing($: EngineInterface, memory: CardMemory): Promise<boolean> {
  try {
    const at = await $.clock.now()
    if (at - memory.checkedAt < CHECK_MS && memory.checkedAt > 0) return memory.isShowing
    memory.checkedAt = at
    memory.isShowing = false
    if (memory.last === '') return false
    const base = await overlayDir($)
    if (!base || !(await isOverlayRunning($, base))) return false
    if (!(await $.fs.exists(`${base}/addons/${CARD_ID}.json`))) return false
    memory.isShowing = hidesBand(parse(await text($, `${base}/addons/${CARD_ID}.settings.json`)))
    return memory.isShowing
  } catch {
    return false
  }
}

/** Takes the card down (the session ended). Never throws. */
export async function removeCard($: EngineInterface, memory: CardMemory): Promise<void> {
  try {
    const base = await overlayDir($)
    const path = base ? `${base}/addons/${CARD_ID}.json` : null
    // An empty card file has no title, so the overlay skips it: that is how a card goes away from here.
    if (path && (await $.fs.exists(path))) await $.fs.write(path, '{}')
    memory.last = ''
    memory.isShowing = false
  } catch {
    // Nothing to take down.
  }
}
