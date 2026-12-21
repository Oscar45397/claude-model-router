import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { RouterSettings, RouterStats } from '../types'
import { LINE_CHARS, MAX_BARS, SETTINGS, applyOverlay, buildCard, hidesBand, overlayValues } from '../hooks/card'

const OPUS = 'claude-opus-5-5'
const QUICK = 'model-router:quick-fix'
const WORKER = 'model-router:worker'
const HOME = '/home/test'
const BASE = `${HOME}/.claude/overlay`
const CARD = `${BASE}/addons/model-router.json`
const SETTINGS_FILE = `${BASE}/addons/model-router.settings.json`
const STATE = `${BASE}/state.json`

const BY_HAND = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } } as const

const tiers = (haiku = 0, sonnet = 0, opus = 0, fable = 0) => ({ haiku, sonnet, opus, fable })
const stats = (over: Partial<RouterStats> = {}): RouterStats => ({
  sent: 0,
  byTier: tiers(),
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
  savedByTier: tiers(),
  tokensByTier: tiers(),
  ...over,
})
const settings = (over: Partial<RouterSettings> = {}): RouterSettings => ({
  enabled: true,
  routeGeneral: true,
  classifier: 'ai',
  upTo: null,
  effort: 'balanced',
  advisor: true,
  gemini: true,
  briefAt: 100_000,
  routeNamed: true,
  warm: 3,
  ...over,
})
const textOf = (l: string | { text: string }): string => (typeof l === 'string' ? l : l.text)

describe('the card', () => {
  const busy = stats({ sent: 5, byTier: tiers(3, 2), raised: 1, reused: 1, savedUsd: 0.28, spentUsd: 0.1 })

  test('shows the helpers, what they saved and how they split across models', () => {
    const card = buildCard({ isOn: true, stats: busy, running: 1, others: null })
    expect(card.title).toBe('Model router')
    expect(card.lines).toEqual([
      { text: '5 helpers · 1 running', color: 'fg' },
      { text: 'Saved ~$0.280 · helpers cost $0.100', color: 'green' },
      '1 moved up · 1 reused',
    ])
    expect(card.bars).toEqual([
      { label: 'Haiku', percent: 60, color: 'green' },
      { label: 'Sonnet', percent: 40, color: 'claude' },
    ])
  })

  test('a quiet session says so, and so do off and no savings', () => {
    expect(buildCard({ isOn: true, stats: stats(), running: 0, others: null }).lines.map(textOf)).toEqual([
      'No helpers yet',
      'Small tasks go to Haiku and Sonnet helpers',
    ])
    expect(buildCard({ isOn: false, stats: stats(), running: 0, others: null }).lines).toEqual([{ text: 'Helpers are off', color: 'orange' }])
    const flat = buildCard({ isOn: true, stats: stats({ sent: 1, byTier: tiers(0, 1), spentUsd: 0.5 }), running: 0, others: null })
    expect(flat.lines[1]).toBe('No savings yet · helpers cost $0.500')
  })

  test('adds the other sessions of the last day', () => {
    const card = buildCard({ isOn: true, stats: busy, running: 0, others: { sessions: 2, sent: 10, savedUsd: 1.5 } })
    expect(card.lines.at(-1)).toBe('Other sessions, 24h: 10 helpers · saved $1.50')
  })

  test('never has more than 3 bars even with every tier in use', () => {
    const card = buildCard({ isOn: true, stats: stats({ sent: 10, byTier: tiers(4, 3, 2, 1) }), running: 0, others: null })
    expect(card.bars.map(b => b.label)).toEqual(['Haiku', 'Sonnet', 'Opus'])
    expect(card.bars.length).toBeLessThanOrEqual(MAX_BARS)
  })

  test('stays within the overlay limits', () => {
    const card = buildCard({ isOn: true, stats: busy, running: 3, others: { sessions: 9, sent: 99, savedUsd: 123.456 } })
    expect(card.lines.length).toBeLessThanOrEqual(6)
    for (const l of card.lines) expect(textOf(l).length).toBeLessThanOrEqual(LINE_CHARS)
    expect(card.title.length).toBeLessThanOrEqual(40)
    expect(card.description.length).toBeLessThanOrEqual(160)
    expect(SETTINGS.length).toBeLessThanOrEqual(4)
    for (const s of SETTINGS) {
      expect(s.choices.length).toBeGreaterThanOrEqual(2)
      expect(s.choices.length).toBeLessThanOrEqual(5)
      for (const [, label] of s.choices) expect(label.length).toBeLessThanOrEqual(14)
      expect(s.choices.some(([v]) => v === s.default)).toBe(true)
    }
  })
})

describe('overlay choices for the router settings', () => {
  test('advisor and gemini fold into one row without loss', () => {
    for (const advisor of [true, false]) {
      for (const gemini of [true, false]) {
        const back = applyOverlay(settings({ advisor: !advisor, gemini: !gemini }), overlayValues(settings({ advisor, gemini })), {}).next
        expect([back.advisor, back.gemini]).toEqual([advisor, gemini])
      }
    }
  })

  test('the overlay shows the router settings as one of its choices', () => {
    expect(overlayValues(settings())).toEqual({ helpers: 'all-ai', effort: 'balanced', up: 'off', extras: 'both' })
    expect(overlayValues(settings({ enabled: false }))).toMatchObject({ helpers: 'off' })
    expect(overlayValues(settings({ classifier: 'rules', upTo: 'fable', effort: 'lean' }))).toEqual({
      helpers: 'all-rules',
      effort: 'lean',
      up: 'fable',
      extras: 'both',
    })
  })

  test('every combination the router can have round-trips through the overlay', () => {
    for (const enabled of [true, false]) {
      for (const routeGeneral of [true, false]) {
        for (const classifier of ['ai', 'rules'] as const) {
          const s = settings({ enabled, routeGeneral, classifier })
          const back = applyOverlay(settings({ routeGeneral: !routeGeneral, classifier: classifier === 'ai' ? 'rules' : 'ai' }), overlayValues(s), {}).next
          expect(back.enabled).toBe(enabled)
          if (enabled) expect([back.routeGeneral, back.classifier]).toEqual([routeGeneral, classifier])
        }
      }
    }
  })

  test('only a choice that differs from the one seen is taken', () => {
    const first = applyOverlay(settings(), { helpers: 'all-rules', effort: 'thorough', up: 'opus' }, {})
    expect(first.next).toEqual(settings({ classifier: 'rules', effort: 'thorough', upTo: 'opus' }))
    // /router effort lean afterwards: the file still says thorough, which was already seen
    const later = applyOverlay(settings({ effort: 'lean' }), { effort: 'thorough' }, first.seen)
    expect(later.next.effort).toBe('lean')
  })

  test('values that are not choices are ignored', () => {
    const s = settings()
    expect(applyOverlay(s, { helpers: 'maybe', effort: 'max', up: 'sonnet' }, {})).toEqual({ next: s, seen: {} })
    expect(applyOverlay(s, null, {}).next).toBe(s)
    expect(hidesBand({})).toBe(true)
    expect(hidesBand({ band: 'show' })).toBe(false)
    expect(hidesBand('x')).toBe(true)
  })
})

type Seen = { writes: string[]; files: Record<string, string>; agents: number; clock: ReturnType<typeof mock.clock> }

function engine(on: On, files: Record<string, string> = {}, env: Record<string, string> = { HOME }): Seen {
  const seen: Seen = { writes: [], files: { ...files }, agents: 0, clock: undefined as never }
  mock.store(on, {})
  seen.clock = mock.clock(on)
  on('command.register', () => ({ value: { command: 'router' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.model', () => ({ value: OPUS }))
  on('agent.limits', () => ({ value: { concurrent: 10, depth: 1, isBackgroundEnabled: true } }))
  on('agent.register', (_, e) => ({ value: { agent: `model-router:${e.name}` } }))
  on('agent.offer', () => ({ isOffered: true }))
  on('agent.spawn', (_, e) => {
    seen.agents += 1
    const own = e.subagentType === QUICK ? 'claude-haiku-5-5' : 'claude-sonnet-5-5'
    return { model: e.model ?? own, agentId: `agent-${seen.agents}` }
  })
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'base prompt', scope: 'shared' }] }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('env.get', (_, e) => ({ value: env[e.name] }))
  on('session.id', () => ({ value: 'session-1' }))
  on('session.cwd', () => ({ value: `${HOME}/projects/demo` }))
  on('agent.list', () => ({ value: [] as never }))
  on('fs.write', (_, e) => {
    seen.files[e.path] = e.text
    seen.writes.push(e.path)
    return { value: undefined }
  })
  on('fs.exists', (_, e) => ({ value: Object.keys(seen.files).some(f => f === e.path || f.startsWith(`${e.path}/`)) }))
  on('fs.read', (_, e) => {
    const text = seen.files[e.path]
    if (text === undefined) throw new Error(`ENOENT: ${e.path}`)
    return { value: text }
  })
  on('fs.list', (_, e) => ({
    value: Object.keys(seen.files)
      .filter(f => f.startsWith(`${e.path}/`))
      .map(f => ({ name: f.slice(e.path.length + 1), kind: 'file' as const, size: 1, mtimeMs: seen.clock.now(), isLink: false })),
  }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn',
      usage: { input_tokens: 2_000, output_tokens: 400, cache_read_input_tokens: 15_000, cache_creation_input_tokens: 0, model: e.model },
    }
  })
  on('tool.call', () => ({ result: {} }))
  // The Antigravity CLI is installed and signed in, so the band shows no Gemini setup.
  on('process.run', (_, e) => {
    const done = (exitCode: number, stdout = '') => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (e.argv.join(' ').includes('command -v agy')) return done(0, '/home/test/.local/bin/agy\n')
    if (e.argv[1] === 'models') return done(0, 'gemini-4-neon-high\tGemini 4 Neon (High)\n')
    return done(127)
  })
  on('session.machine', () => ({ value: { sysname: 'Darwin', release: '25.0.0', machine: 'arm64', packageManagers: [], runtimes: [] } }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  return seen
}

const fresh = (seen: Seen, ageS = 1) => JSON.stringify({ api: 1, updated: seen.clock.now() / 1000 - ageS, sessions: [] })
const start = ($: Engine) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
const card = (seen: Seen) => JSON.parse(seen.files[CARD] ?? '{}')
const saved = (seen: Seen) => JSON.parse(seen.files[SETTINGS_FILE] ?? '{}')
const status = async ($: Engine) => (await $.command.run({ command: 'router', args: 'status', ...BY_HAND })).text ?? ''

let turns = 0
/** The lead starts a helper and it runs one step and finishes. */
async function helper($: Engine, type: string, model: string, prompt: string): Promise<void> {
  const spawned = await $.agent.spawn({
    tool_use_id: `call-${(turns += 1)}`,
    subagentType: type,
    prompt,
    description: prompt.slice(0, 30),
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: OPUS,
    background: true,
    fork: false,
  })
  const agentId = spawned.agentId as string
  const turnId = `t-${(turns += 1)}`
  await $.turn.start({ text: 'brief', turnId, agentId })
  const stream = $.turn.step({ turnId, index: 0, model, messageCount: 2, agentId })
  for await (const _ of stream) {
    // the stand-in yields no chunks
  }
  await stream.result
  await $.turn.complete({ turnId, agentId, answer: 'Fixed.', durationMs: 500, isAborted: false, reason: 'answer' })
}

describe('the hooks', () => {
  test('write the card when the session starts and after each helper, if the overlay folder exists', async ($, on) => {
    const seen = engine(on, { [STATE]: '{}' })
    await start($)
    expect(card(seen).title).toBe('Model router')
    expect(card(seen).lines.map(textOf)[0]).toBe('No helpers yet')

    await helper($, QUICK, 'claude-haiku-5-5', 'Fix the typo in README.md')
    await helper($, WORKER, 'claude-sonnet-5-5', 'Add a retry to the uploader')
    expect(card(seen).lines.map(textOf)[0]).toBe('2 helpers')
    expect(card(seen).bars).toEqual([
      { label: 'Haiku', percent: 50, color: 'green' },
      { label: 'Sonnet', percent: 50, color: 'claude' },
    ])
    expect(card(seen).ttl).toBe(1800)
  })

  test('do nothing at all without the overlay folder', async ($, on) => {
    const seen = engine(on)
    await start($)
    await helper($, QUICK, 'claude-haiku-5-5', 'Fix the typo in README.md')
    expect(Object.keys(seen.files).filter(f => f.includes('/overlay/'))).toEqual([])
  })

  test('add up the other sessions of the last day', async ($, on) => {
    const other = { v: 1, id: 'session-0', folder: 'web', title: '', lead: 'opus', startedAt: 1, updatedAt: 1, endedAt: 2, running: 0, stats: stats({ sent: 4, savedUsd: 0.5 }), moves: [] }
    const seen = engine(on, { [STATE]: '{}', [`${HOME}/.claude/model-router/sessions/session-0.json`]: JSON.stringify(other) })
    await start($)
    expect(card(seen).lines.map(textOf)).toContain('Other sessions, 24h: 4 helpers · saved $0.500')
  })

  test('on Windows, with only USERPROFILE set, session totals are read and written', async ($, on) => {
    const other = { v: 1, id: 'session-0', folder: 'web', title: '', lead: 'opus', startedAt: 1, updatedAt: 1, endedAt: 2, running: 0, stats: stats({ sent: 4, savedUsd: 0.5 }), moves: [] }
    const seen = engine(on, { [STATE]: '{}', [`${HOME}/.claude/model-router/sessions/session-0.json`]: JSON.stringify(other) }, { USERPROFILE: HOME })
    await start($)
    expect(card(seen).lines.map(textOf)).toContain('Other sessions, 24h: 4 helpers · saved $0.500')
    await helper($, QUICK, 'claude-haiku-5-5', 'Fix the typo in README.md')
    expect(seen.writes).toContain(`${HOME}/.claude/model-router/sessions/session-1.json`)
  })

  test('a broken session file or settings file does not stop the card', async ($, on) => {
    const seen = engine(on, { [STATE]: '{}', [`${HOME}/.claude/model-router/sessions/x.json`]: '{nope', [SETTINGS_FILE]: '{nope' })
    await start($)
    expect(card(seen).title).toBe('Model router')
  })

  test('an unchanged card is not rewritten on every turn', async ($, on) => {
    const seen = engine(on, { [STATE]: '{}' })
    await start($)
    await $.prompt.submit({ text: 'hi', wait: false, origin: { kind: 'composer' } })
    await $.turn.start({ text: 'hi', turnId: 'lead-1' })
    await $.turn.complete({ turnId: 'lead-1', answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' })
    await $.turn.start({ text: 'hi', turnId: 'lead-2' })
    await $.turn.complete({ turnId: 'lead-2', answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' })
    expect(seen.writes.filter(p => p === CARD)).toHaveLength(1)
  })

  test('the card goes away when the session ends (an empty file has no title, so the overlay skips it)', async ($, on) => {
    const seen = engine(on, { [STATE]: '{}' })
    await start($)
    await $.session.end({ reason: 'other', sessionId: 'session-1' } as Parameters<Engine['session']['end']>[0])
    expect(seen.files[CARD]).toBe('{}')
  })
})

describe('settings from the overlay', () => {
  test('choices made in the overlay are applied while it runs, and /router changes are written back', async ($, on) => {
    const seen = engine(on)
    seen.files[STATE] = fresh(seen)
    seen.files[SETTINGS_FILE] = '{"helpers":"all-rules","effort":"thorough","up":"opus","band":"show"}'
    await start($)
    const first = await status($)
    expect(first).toMatch(/helper effort: thorough/)
    expect(first).toMatch(/expert above your model: up to Opus/)
    expect(saved(seen)).toEqual({ helpers: 'all-rules', effort: 'thorough', up: 'opus', band: 'show', extras: 'both' })

    await $.command.run({ command: 'router', args: 'effort lean', ...BY_HAND })
    await $.command.run({ command: 'router', args: 'up off', ...BY_HAND })
    await $.command.run({ command: 'router', args: 'ai', ...BY_HAND })
    await helper($, QUICK, 'claude-haiku-5-5', 'Fix the typo in README.md')
    expect(saved(seen)).toEqual({ helpers: 'all-ai', effort: 'lean', up: 'off', band: 'show', extras: 'both' })

    seen.files[SETTINGS_FILE] = JSON.stringify({ ...saved(seen), helpers: 'off' })
    await helper($, QUICK, 'claude-haiku-5-5', 'Fix another typo in README.md')
    expect(await status($)).toMatch(/^Helpers: off/)
    expect(card(seen).lines.map(textOf)[0]).toMatch(/· off$/)
  })

  test('the Advisor and Gemini row maps to both settings and back', async ($, on) => {
    const seen = engine(on)
    seen.files[STATE] = fresh(seen)
    seen.files[SETTINGS_FILE] = '{"extras":"gemini"}'
    await start($)
    expect(await status($)).toMatch(/advisor: off/i)
    await $.command.run({ command: 'router', args: 'advisor on', ...BY_HAND })
    await helper($, QUICK, 'claude-haiku-5-5', 'Fix the typo in README.md')
    expect(saved(seen).extras).toBe('both')
  })

  const closed: [string, (seen: Seen) => string | null][] = [
    ['old', seen => fresh(seen, 1000)],
    ['empty', () => ''],
    ['broken', () => '{broken'],
    ['not an object', () => '[]'],
    ['missing', () => null],
  ]
  for (const [why, state] of closed) {
    test(`with the overlay closed (state.json ${why}) its saved choices are ignored`, async ($, on) => {
      const seen = engine(on, { [SETTINGS_FILE]: '{"helpers":"off","effort":"lean"}' })
      const body = state(seen)
      if (body !== null) seen.files[STATE] = body
      await start($)
      const text = await status($)
      expect(text).toMatch(/helper effort: balanced/)
      expect(saved(seen)).toEqual({ helpers: 'off', effort: 'lean' })
    })
  }
})

describe('the helper summary above the prompt', () => {
  const BAND = {
    plugin: 'model-router',
    component: 'AbovePrompt',
    surface: 'desktop',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 120, scroll: { offset: 0, bodyRows: 10 }, view: {} },
  } as const

  async function bandShown($: Engine): Promise<boolean> {
    const ui = await $.ui.mount(BAND as never)
    const found = await ui.find({ type: 'Text', text: /Helpers: Haiku 1/ }).catch(() => undefined)
    await ui.unmount()
    return found !== undefined
  }

  const ran = async ($: Engine) => helper($, QUICK, 'claude-haiku-5-5', 'Fix the typo in README.md')

  test('is drawn without the overlay', async ($, on) => {
    engine(on)
    await start($)
    await ran($)
    expect(await bandShown($)).toBe(true)
  })

  test('stays away while the overlay is running and its card is written', async ($, on) => {
    const seen = engine(on)
    seen.files[STATE] = fresh(seen)
    await start($)
    await ran($)
    expect(seen.files[CARD]).toBeDefined()
    expect(await bandShown($)).toBe(false)
  })

  test('comes back when the overlay closes (state.json goes stale), and when its file goes bad or missing', async ($, on) => {
    const seen = engine(on)
    seen.files[STATE] = fresh(seen)
    await start($)
    await ran($)
    expect(await bandShown($)).toBe(false)
    for (const state of [JSON.stringify({ updated: -1000 }), '{broken', null]) {
      if (state === null) delete seen.files[STATE]
      else seen.files[STATE] = state
      await seen.clock.advance(6000)
      expect(await bandShown($)).toBe(true)
    }
  })

  test('comes back when the add-on setting says show', async ($, on) => {
    const seen = engine(on)
    seen.files[STATE] = fresh(seen)
    await start($)
    await ran($)
    expect(await bandShown($)).toBe(false)
    seen.files[SETTINGS_FILE] = '{"band":"show"}'
    await seen.clock.advance(6000)
    expect(await bandShown($)).toBe(true)
  })
})
