import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { ASK_TOOL, advisorTier } from '../hooks/advise'
import { classifyByRules, judgeByRules, parseJudgement, parseVerdict, tierOf } from '../hooks/classify'
import { NEEDS_MODEL, briefingText, handoffOf, leadNoteText, loweredText, reminderText } from '../hooks/helpers'
import type { NoteInput } from '../hooks/helpers'
import { breakEvenSteps, handOffUsd, leadStepUsd, leadWouldPayUsd, rewriteUsd } from '../hooks/economics'
import { KEEP_MIN_TOKENS, KEEP_SURE_MAX, isCacheHit, keepFor, marginMs } from '../hooks/keeper'
import { agyCommand, agyRunSettings, canStream, findAgyArgv, installArgv, labelOf, parseAgyClaude, parseAgyRun, parseMcpList, parseModels, pickGeminiModel, withMcpAllow } from '../hooks/gemini'
import { kindByRules } from '../hooks/kinds'
import { NOT_EXHAUSTED, isCriticalByRules, isGoogleOut, isQuotaText, markGoogle, outUntil, readExhausted } from '../hooks/fallback'
import { addRouteLesson, addToLedger, bestClaudeTier, EMPTY_LEDGER, googleShare, isFairLesson, nudgeText, noteRouteSuccess, pickAgyModel, strengthsText, usageText } from '../hooks/routes'
import { addRun, buildUsageCard, dayOf, finalActivity, finalStatus, readUsage } from '../hooks/gemini-overlay'
import {
  addLesson,
  isSameTask,
  leadEvidence,
  matchLessons,
  noteCleanRun,
  pathsOf,
  pruneLessons,
  similarity,
  wordsOf,
} from '../hooks/learn'
import { costOf } from '../hooks/pricing'
import { isFailedResend, pickHelper, samePath, touchOf } from '../hooks/reuse'
import { actionOf, commandKey, errorSignature, failuresOf, newActionLog, noteAction, struggleOf } from '../hooks/struggle'
import type { ReuseCandidate } from '../hooks/reuse'

const OPUS = 'claude-opus-5-5'
const SONNET = 'claude-sonnet-5-5'
const QUICK = 'model-router:quick-fix'
const WORKER = 'model-router:worker'
const EXPERT = 'model-router:expert'
const GEMINI = 'model-router:gemini'

type Spawned = { subagentType: string; model: string | undefined; prompt: string }

type Seen = {
  lead: string
  /** What Haiku answers when it sorts a general-purpose task. */
  reply: string
  registered: { name: string; model?: string; background?: true }[]
  spawns: Spawned[]
  stepModels: string[]
  stepEfforts: (string | number | undefined)[]
  logs: string[]
  toasts: string[]
  modelSwitches: string[]
  /** Messages the router sent to helpers, and whether the engine takes them. */
  sends: { to: string; text: string }[]
  isSendRefused: boolean
  /** Helpers continued with a message. */
  resumes: string[]
  /** What each helper step carries besides its 15K cached prompt, and the cache it writes. */
  stepInput: number
  cacheWrite: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number }
  /** Files the mod wrote or a test put there, by path. */
  files: Record<string, string>
  sessionId: string
  /** What the engine lists as the session's agents. */
  agents: Record<string, unknown>[]
  /** What Haiku is asked when it explains, and what it answers. */
  explained: { system: string; prompt: string }[]
  explainReply: string
  /** What the advisor is asked, on which model, and what it answers. */
  advised: { model: string; prompt: string }[]
  adviceReply: string
  /** Tools the mod registered, and prompts it submitted. */
  tools: string[]
  prompts: string[]
  /** What `agy` looks like on this machine. */
  agy: 'ready' | 'missing' | 'signed-out' | 'neon-less' | 'slow'
  /** What an `agy -p` run prints. */
  agyStdout: string
  /** Commands the mod ran on the host. */
  ran: string[][]
  /** Whether a python3 is found for agy's live filter. */
  python: boolean
  /** What `agy mcp list` prints. */
  mcpList?: string
  /** Tokens the engine reports in the lead's conversation, and what one of its own requests reads from the cache. */
  context: number
  leadRead: number
  /** The lead's prompt cache as the engine reports it; null before its first response. */
  cache: { expiresAt: number; ttl: '5m' | '1h' } | null
  /** What each prompt carried for the model beside its text. */
  contexts: string[][]
  /** The cache keeper's requests, and what each reads from the cache (the whole conversation unless set). */
  forks: string[]
  forkRead: number | null
  /** What a compaction leaves of the conversation. */
  tokensAfter: number
}

const BY_HAND = {
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 100 },
} as const

/** Stored settings: the takeover tests run with the advisor off, the advisor's own tests turn it on. */
const SETTINGS = { enabled: true, routeGeneral: true, classifier: 'ai', upTo: null, effort: 'balanced', advisor: false, gemini: true }
const WITH_ADVISOR = { settings: { ...SETTINGS, advisor: true } }

/** Hooks beneath the mod that stand for the engine. */
function engine(on: On, lead = OPUS, reply = 'haiku | one-line edit', stored: Record<string, unknown> = {}): Seen {
  const seen: Seen = {
    lead,
    reply,
    registered: [],
    spawns: [],
    stepModels: [],
    stepEfforts: [],
    logs: [],
    toasts: [],
    modelSwitches: [],
    sends: [],
    isSendRefused: false,
    resumes: [],
    stepInput: 2_000,
    cacheWrite: {},
    files: {},
    sessionId: 'session-1',
    agents: [],
    explained: [],
    explainReply: 'Needed: `npm test fail` failed the same way 3 times with nothing working in between.',
    advised: [],
    adviceReply: 'The format string uses MM for minutes; use mm. Then rerun npm test.',
    tools: [],
    prompts: [],
    agy: 'ready',
    agyStdout: '',
    ran: [],
    python: false,
    context: 0,
    leadRead: 15_000,
    cache: null,
    contexts: [],
    forks: [],
    forkRead: null,
    tokensAfter: 30_000,
  }
  let agents = 0
  mock.store(on, { settings: SETTINGS, ...stored })
  clock = mock.clock(on)
  on('command.register', () => ({ value: { command: 'router' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.model', () => ({ value: seen.lead }))
  on('agent.limits', () => ({ value: { concurrent: 10, depth: 1, isBackgroundEnabled: true } }))
  on('agent.register', (_, e) => {
    seen.registered.push({ name: e.name, model: e.model, background: e.background })
    return { value: { agent: `model-router:${e.name}` } }
  })
  on('agent.offer', () => ({ isOffered: true }))
  on('agent.spawn', (_, e) => {
    if (e.resume) {
      seen.resumes.push(e.resume.agentId)
      return { model: e.model ?? 'claude-haiku-5-5', agentId: e.resume.agentId }
    }
    seen.spawns.push({ subagentType: e.subagentType, model: e.model, prompt: e.prompt })
    agents += 1
    const own =
      e.subagentType === QUICK
        ? 'claude-haiku-5-5'
        : e.subagentType === WORKER
          ? SONNET
          : e.subagentType === EXPERT
            ? OPUS
            : seen.lead
    return { model: e.model ?? own, agentId: `agent-${agents}` }
  })
  on('session.send', (_, e) => {
    seen.sends.push({ to: JSON.stringify(e.to), text: e.text })
    return seen.isSendRefused ? { isDelivered: false as const, reason: 'nobody by that name' } : { isDelivered: true as const }
  })
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'base prompt', scope: 'shared' }] }))
  on('ui.log', (_, e) => {
    seen.logs.push(e.text)
    return { value: undefined }
  })
  on('ui.toast', (_, e) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  on('command.run', { command: 'model' }, (_, e) => {
    seen.modelSwitches.push(e.args)
    return { text: `Model set to ${e.args}` }
  })
  on('prompt.submit', (_, e) => {
    if (e.origin.kind === 'plugin') seen.prompts.push(e.text)
    seen.contexts.push([...(e.context ?? [])])
    return { text: e.text, context: e.context }
  })
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: seen.context, window: 1_000_000 },
      rateLimits: [],
      ...(seen.cache ? { promptCache: { isWarm: clock.now() < seen.cache.expiresAt, expiresAt: seen.cache.expiresAt, ttl: seen.cache.ttl } } : {}),
    },
  }))
  on('model.fork', (_, e) => {
    seen.forks.push(e.prompt)
    const read = seen.forkRead ?? seen.context
    return {
      value: {
        isAnswered: true as const,
        text: 'ok',
        usage: { input_tokens: 40, output_tokens: 5, cache_read_input_tokens: read, cache_creation_input_tokens: seen.context - read },
      },
    }
  })
  on('session.compact', () => ({ messages: [{ role: 'user' as const, text: 'summary of the conversation so far', toolUses: [] }], tokensBefore: seen.context, tokensAfter: seen.tokensAfter }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/test' : undefined }))
  on('session.id', () => ({ value: seen.sessionId }))
  on('session.cwd', () => ({ value: '/home/test/projects/demo' }))
  on('agent.list', () => ({ value: seen.agents as never }))
  on('fs.write', (_, e) => {
    seen.files[e.path] = e.text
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
      .map((f, i) => ({ name: f.slice(e.path.length + 1), kind: 'file' as const, size: 1, mtimeMs: i, isLink: false })),
  }))
  on('model.complete', (_, e) => {
    const isExplain = typeof e.system === 'string' && e.system.startsWith('You explain')
    const isAdvice = typeof e.system === 'string' && e.system.startsWith('You advise')
    if (isExplain) seen.explained.push({ system: String(e.system), prompt: String(e.prompt) })
    if (isAdvice) seen.advised.push({ model: e.model, prompt: String(e.prompt) })
    return {
      value: {
        isAnswered: true,
        text: isExplain ? seen.explainReply : isAdvice ? seen.adviceReply : seen.reply,
        usage: isAdvice
          ? { input_tokens: 3_000, output_tokens: 800, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
          : { input_tokens: 400, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    }
  })
  on('tool.register', (_, e) => {
    seen.tools.push(e.name)
    return { value: { tool: `mcp__model-router__${e.name}` } }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    seen.stepModels.push(e.model)
    seen.stepEfforts.push(e.effort)
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn',
      usage: {
        input_tokens: seen.stepInput,
        output_tokens: 400,
        cache_read_input_tokens: e.agentId === undefined ? seen.leadRead : 15_000,
        cache_creation_input_tokens: 0,
        ...seen.cacheWrite,
        model: e.model,
      },
    }
  })
  on('tool.call', (_, e) => {
    const call = JSON.stringify(e)
    if (call.includes('agy -p')) return { result: { stdout: seen.agyStdout, stderr: '' } as never }
    if (call.includes('guarded')) {
      const text = 'This agent is isolated in the worktree /w, but this command is too complex to verify'
      return { result: text, text, isError: true as const }
    }
    if (call.includes('lookup-missing')) return { result: 'Exit code 2', text: 'Exit code 2', isError: true as const, isReadOnly: true as const }
    return call.includes('fail') ? { result: 'error: build failed', text: 'error: build failed', isError: true as const } : { result: {} }
  })
  on('process.run', (_, e) => {
    seen.ran.push([...e.argv])
    if (seen.agy === 'slow') return new Promise(() => undefined)
    const done = (exitCode: number, stdout = '', stderr = '') => ({
      value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
    })
    const script = e.argv.join(' ')
    if (script.includes('command -v python3')) return seen.python ? done(0, '/usr/bin/python3\n') : done(1)
    if (script.includes('command -v agy')) return seen.agy === 'missing' ? done(1) : done(0, '/home/test/.local/bin/agy\n')
    if (script.includes('install.sh')) {
      seen.agy = 'ready'
      return done(0, 'installed')
    }
    if (e.argv[1] === 'mcp' && e.argv[2] === 'add') {
      seen.mcpList = `${seen.mcpList ?? ''}${e.argv[3]}: ${e.argv.slice(4).join(' ')}\n`
      return done(0, `Added ${e.argv[3]}`)
    }
    if (e.argv[1] === 'mcp') return done(0, seen.mcpList ?? 'No MCP servers configured.\n')
    if (e.argv[1] === 'models') {
      if (seen.agy === 'signed-out') return done(1, '', 'not signed in')
      const neon = seen.agy === 'neon-less' ? '' : 'gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-xhigh\tGemini 4 Neon (XHigh)\n'
      return done(0, `Fetching available models...\n${neon}gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\ngemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\n`)
    }
    return done(127, '', 'not found')
  })
  on('session.machine', () => ({ value: { sysname: 'Darwin', release: '25.0.0', machine: 'arm64', packageManagers: [], runtimes: [] } }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('agent.report', (_, e) => ({ text: e.text }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('classic.StopFailure', () => ({}) as never)

  return seen
}

async function start($: Engine): Promise<void> {
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
}

let calls = 0
let clock: ReturnType<typeof mock.clock>

/** The engine continuing a finished helper with a message, as SendMessage does. */
async function resume($: Engine, agentId: string, lead = OPUS): Promise<void> {
  await $.agent.spawn({
    tool_use_id: '',
    subagentType: QUICK,
    prompt: 'follow-up message',
    description: 'follow-up',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: lead,
    background: true,
    fork: false,
    resume: { agentId },
  })
}

/** The lead (on `lead`) starts a subagent; resolves the agent's id. */
async function spawnAs($: Engine, lead: string, subagentType: string, prompt: string): Promise<string> {
  calls += 1
  const result = await $.agent.spawn({
    tool_use_id: `call-${calls}`,
    subagentType,
    prompt,
    description: prompt.slice(0, 30),
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: lead,
    background: true,
    fork: false,
  })
  if (result.deny !== undefined || result.agentId === undefined) throw new Error('spawn refused')
  return result.agentId
}

/** Like spawnAs, but resolves the refusal instead of throwing. */
async function trySpawn($: Engine, lead: string, subagentType: string, prompt: string) {
  calls += 1
  return $.agent.spawn({
    tool_use_id: `call-${calls}`,
    subagentType,
    prompt,
    description: prompt.slice(0, 30),
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: lead,
    background: true,
    fork: false,
  })
}

let turns = 0

/**
 * Runs one helper's loop: `steps` requests, `failedTools` failing tool calls,
 * then its report. `failedFirst` fail before the first step, `failedAfter`
 * after that many steps; `calls(index)` makes a step's own tool calls.
 */
async function runHelper(
  $: Engine,
  agentId: string,
  model: string,
  {
    steps = 2,
    failedTools = 0,
    failedFirst = 0,
    failedAfter = 0,
    failedMid = 0,
    calls = (_index: number): Record<string, unknown>[] => [],
    answer = 'Fixed README.md line 3.',
  } = {},
): Promise<void> {
  turns += 1
  const turnId = `t-${turns}`
  await $.turn.start({ text: 'brief', turnId, agentId })
  for (let i = 0; i < failedFirst; i += 1) await $.tool.call({ tool: 'Bash', command: 'npm test fail', agentId })
  for (let index = 0; index < steps; index += 1) {
    if (index === failedAfter) {
      for (let i = 0; i < failedMid; i += 1) await $.tool.call({ tool: 'Bash', command: 'npm test fail', agentId })
    }
    for (const call of calls(index)) await $.tool.call({ tool: 'Bash', ...call, agentId } as Parameters<Engine['tool']['call']>[0])
    const stream = $.turn.step({ turnId, index, model, messageCount: 2, agentId })
    for await (const _ of stream) {
      // the stand-in yields no chunks
    }
    await stream.result
  }
  for (let i = 0; i < failedTools; i += 1) await $.tool.call({ tool: 'Bash', command: 'npm test fail', agentId })
  await $.turn.complete({ turnId, agentId, answer, durationMs: 500, isAborted: false, reason: 'answer' })
}

/** One turn of the lead itself: the prompt, `calls` tool calls of which `failed` fail, then its answer. */
async function leadTurn(
  $: Engine,
  text: string,
  { calls: count = 2, failed = 0, answer = 'Done.' } = {},
): Promise<string> {
  await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })
  turns += 1
  const turnId = `lead-${turns}`
  await $.turn.start({ text, turnId })
  for (let i = 0; i < count; i += 1) {
    await $.tool.call({ tool: 'Bash', command: i < failed ? 'npm test fail' : 'ls' })
  }
  await $.turn.complete({ turnId, answer, durationMs: 500, isAborted: false, reason: 'answer' })
  return turnId
}

const BAND = {
  plugin: 'model-router',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const spawnFor =
  (seen: Seen) =>
  ($: Engine, subagentType: string, prompt: string): Promise<string> =>
    spawnAs($, seen.lead, subagentType, prompt)

/** The system prompt the engine composes for `model` with `tools` offered. */
const compose = ($: Engine, model: string, tools: string[]) =>
  $.prompt.compose({ model, promptModel: model, tools, traits: [], surfaces: ['desktop'], outputStyle: null })

const lastSpawn = (seen: Seen): Spawned | undefined => seen.spawns[seen.spawns.length - 1]

/** What the router tells the lead beside the person's next prompt, with `context` tokens in its conversation. */
async function notesAt($: Engine, seen: Seen, context: number, text = 'Carry on with the next part'): Promise<string> {
  seen.context = context
  const before = seen.contexts.length
  await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })
  return seen.contexts.slice(before).flat().join('\n')
}

/** One request of the lead's own, leaving `context` tokens in its conversation. */
async function leadStep($: Engine, seen: Seen, context: number): Promise<void> {
  seen.leadRead = context
  seen.context = context
  turns += 1
  const stream = $.turn.step({ turnId: `lead-step-${turns}`, index: 0, model: seen.lead, messageCount: 2 })
  for await (const _ of stream) {
    // the stand-in yields no chunks
  }
  await stream.result
}

/** The lead starts a general-purpose subagent and names a model for it; resolves the Agent call's id. */
async function spawnNamed($: Engine, lead: string, model: string, prompt: string): Promise<string> {
  calls += 1
  const tool_use_id = `call-${calls}`
  const result = await $.agent.spawn({
    tool_use_id,
    subagentType: 'general-purpose',
    prompt,
    description: prompt.slice(0, 30),
    provider: { plugin: 'engine', tier: 'core' },
    model,
    parentModel: lead,
    background: true,
    fork: false,
  })
  if (result.deny !== undefined || result.agentId === undefined) throw new Error('spawn refused')
  return tool_use_id
}

const NOTE: NoteInput = {
  lead: 'opus',
  leadModel: OPUS,
  context: 100_000,
  write: 2,
  isBackground: true,
  canDelegate: true,
  upTo: null,
  advisor: null,
  geminiLine: null,
  sortsGeneral: true,
  sortsNamed: true,
}

describe('setting up the lead', () => {
  test('registers Haiku, Sonnet and expert helpers that run in the background', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)

    expect(seen.registered).toEqual([
      { name: 'quick-fix', model: 'haiku', background: true },
      { name: 'worker', model: 'sonnet', background: true },
      { name: 'expert', model: 'opus', background: true },
      { name: 'gemini', model: 'haiku', background: true },
    ])
  })

  test('the system prompt is left alone, whatever the lead and however long its conversation', async ($, on) => {
    const seen = engine(on)
    await start($)
    seen.context = 400_000
    for (const model of [OPUS, SONNET, 'claude-haiku-5-5']) {
      const { sections } = await compose($, model, ['Agent', 'Edit'])
      expect(sections.map(s => s.id)).toEqual(['intro'])
    }
  })

  test('an Opus lead with a short conversation is told nothing about helpers, only once how to ask for a stronger model', async ($, on) => {
    const seen = engine(on)
    await start($)
    const first = await notesAt($, seen, 20_000)
    expect(first).not.toContain(QUICK)
    expect(first).not.toContain(WORKER)
    expect(first).toContain('Stronger model suggested')
    expect(await notesAt($, seen, 40_000)).toBe('')
  })

  test('a Fable lead with a short conversation gets no note at all', async ($, on) => {
    const seen = engine(on, 'claude-fable-5-2')
    await start($)
    expect(await notesAt($, seen, 20_000)).toBe('')
    expect(seen.contexts).toEqual([[]])
  })

  test('once its conversation is long, an Opus lead is briefed on both helpers beside its prompt, once', async ($, on) => {
    const seen = engine(on)
    await start($)
    expect(await notesAt($, seen, 60_000)).not.toContain(WORKER)
    const text = await notesAt($, seen, 150_000)
    expect(text).toContain(QUICK)
    expect(text).toContain(WORKER)
    expect(text).toContain('about 150k tokens')
    expect(text).toContain('about $0.030 a request on Opus')
    expect(text).toContain('Needs <model>: <reason>')
    expect(await notesAt($, seen, 170_000)).toBe('')
  })

  test('the briefing also comes in the middle of a turn, on a tool result, when the conversation grows long there', async ($, on) => {
    const seen = engine(on)
    await start($)
    await leadStep($, seen, 40_000)
    const early = await $.tool.call({ tool: 'Bash', command: 'ls' })
    expect(early.context ?? []).toEqual([])
    await leadStep($, seen, 130_000)
    const [one, two] = await Promise.all([$.tool.call({ tool: 'Bash', command: 'ls' }), $.tool.call({ tool: 'Bash', command: 'ls' })])
    const told = [...(one.context ?? []), ...(two.context ?? [])]
    expect(told.length).toBe(1)
    expect(told[0]).toContain(WORKER)
    expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).context ?? []).toEqual([])
  })

  test('the lead is reminded when its conversation has doubled since, and briefed anew after a compaction', async ($, on) => {
    const seen = engine(on)
    await start($)
    expect(await notesAt($, seen, 120_000)).toContain(WORKER)
    expect(await notesAt($, seen, 200_000)).toBe('')
    const reminder = await notesAt($, seen, 260_000)
    expect(reminder).toContain('has grown to about 260k tokens')
    expect(reminder).toContain(WORKER)
    expect(await notesAt($, seen, 300_000)).toBe('')

    await $.session.compact({ trigger: 'auto', messages: [{ role: 'user' as const, text: 'summary of the conversation so far', toolUses: [] }] })
    // The summary is 30K tokens: the first note comes again, and the briefing once the conversation is long again.
    expect(await notesAt($, seen, 30_000)).toContain('Stronger model suggested')
    await leadStep($, seen, 130_000)
    expect(await notesAt($, seen, 130_000)).toContain(WORKER)
  })

  test('/router at sets where the briefing starts; always briefs from the first prompt', async ($, on) => {
    const seen = engine(on)
    await start($)
    const set = await $.command.run({ command: 'router', args: 'at 50k', ...BY_HAND })
    expect(set.text).toContain('passes 50k tokens')
    expect(await notesAt($, seen, 40_000)).not.toContain(WORKER)
    expect(await notesAt($, seen, 60_000)).toContain(WORKER)

    await $.command.run({ command: 'router', args: 'at always', ...BY_HAND })
    const always = await notesAt($, seen, 60_000)
    expect(always).toContain(WORKER)
  })

  test('a Sonnet lead is briefed on the Haiku helper only; a Haiku lead on none; off tells nothing and hides the helpers', async ($, on) => {
    const seen = engine(on, SONNET)
    await start($)
    const text = await notesAt($, seen, 150_000)
    expect(text).toContain(QUICK)
    expect(text).not.toContain(WORKER)
    expect(text).not.toContain(EXPERT)
    expect(text).toContain('Stronger model suggested')

    seen.lead = 'claude-haiku-5-5'
    const haikuText = await notesAt($, seen, 150_000)
    expect(haikuText).not.toContain(QUICK)
    expect(haikuText).toContain('Stronger model suggested')

    seen.lead = OPUS
    await $.command.run({ command: 'router', args: 'off', ...BY_HAND })
    expect(await notesAt($, seen, 150_000)).toBe('')
    const offered = await $.agent.offer({
      agent: QUICK,
      description: 'x',
      source: 'plugin',
      provider: { plugin: 'model-router', tier: 'user' },
    })
    expect(offered.isOffered).toBe(false)
  })
})

describe('what a hand-off is worth', () => {
  const router = async ($: Engine, args = '') => (await $.command.run({ command: 'router', args, ...BY_HAND })).text ?? ''

  test('a two-request fix handed off from a short conversation costs more than it saves, and /router says so', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    await leadStep($, seen, 20_000)
    const id = await spawn($, QUICK, 'Fix the typo in README.md')
    await runHelper($, id, 'claude-haiku-5-5')

    const text = await router($)
    expect(text).toMatch(/Est\. \$0\.\d+ more than Opus alone: the router cost \$0\.\d+/)
    expect(text).toMatch(/Haiku +cost \$0\.\d+ more · 1 helper/)
  })

  test('the same helper is worth more the longer the lead conversation it kept the work out of', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const totals: number[] = []
    for (const context of [20_000, 400_000]) {
      await leadStep($, seen, context)
      const id = await spawn($, WORKER, 'Add a retry with backoff to the uploader in src/upload.ts and test it')
      await runHelper($, id, SONNET, { steps: 12 })
      const record = JSON.parse(seen.files[`/home/test/.claude/model-router/sessions/session-1.json`] ?? '{}')
      totals.push(record.stats.savedUsd)
    }
    const [short = 0, both = 0] = totals
    const long = both - short
    expect(long).toBeGreaterThan(short)
    expect(long).toBeGreaterThan(0.5)
  })

  test('a sorted general-purpose subagent saves the price difference on its own tokens, with no hand-off charged', async ($, on) => {
    const seen = engine(on, OPUS, 'sonnet | feature | normal | small feature')
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, 'general-purpose', 'Add a --verbose flag to cli.ts and cover it with a test')
    await runHelper($, id, SONNET, { steps: 1 })

    const record = JSON.parse(seen.files[`/home/test/.claude/model-router/sessions/session-1.json`] ?? '{}')
    const step = { input_tokens: 2_000, output_tokens: 400, cache_read_input_tokens: 15_000, cache_creation_input_tokens: 0 }
    const classifier = costOf({ input_tokens: 400, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, 'haiku')
    expect(Math.abs(record.stats.savedUsd - (costOf(step, OPUS) - costOf(step, SONNET) - classifier))).toBeLessThan(0.000001)
  })
})

describe('general-purpose subagents the lead names a model for', () => {
  const ROUTINE = 'sonnet | feature | normal | small feature'

  test('are sorted too: a routine brief named Opus runs on Sonnet, and the lead reads why on the Agent call', async ($, on) => {
    const seen = engine(on, OPUS, ROUTINE)
    await start($)
    const call = await spawnNamed($, OPUS, 'opus', 'Add a --verbose flag to cli.ts and cover it with a test')
    expect(lastSpawn(seen)?.model).toBe('sonnet')
    expect(seen.logs.some(l => l.includes('Sonnet helper') && l.includes('not the Opus the lead named'))).toBe(true)

    const ran = await $.tool.call({ tool: 'Agent', tool_use_id: call } as Parameters<Engine['tool']['call']>[0])
    expect((ran.context ?? []).join('\n')).toContain('runs on Sonnet instead of the Opus you named')
    const status = await $.command.run({ command: 'router', args: 'status', ...BY_HAND })
    expect(status.text).toContain('1 started below the model the lead named')
  })

  test('a Fable lead that names Opus for a routine brief gets Sonnet; a stuck one moves up no further than Opus', async ($, on) => {
    const seen = engine(on, 'claude-fable-5-2', ROUTINE)
    await start($)
    await spawnNamed($, 'claude-fable-5-2', 'opus', 'Add a --verbose flag to cli.ts and cover it with a test')
    expect(lastSpawn(seen)?.model).toBe('sonnet')
    await runHelper($, 'agent-1', SONNET, { steps: 4, failedFirst: 6 })
    expect(seen.stepModels.includes('opus')).toBe(true)
    expect(seen.stepModels.includes('fable')).toBe(false)
  })

  test('never run above the named model, and a hard brief keeps it', async ($, on) => {
    const seen = engine(on, OPUS, 'opus | debug | normal | unclear failure')
    await start($)
    await spawnNamed($, OPUS, 'sonnet', 'Find out why the sync job loses rows under load')
    expect(lastSpawn(seen)?.model).toBe('sonnet')
    await spawnNamed($, OPUS, 'opus', 'Find out why the sync job loses rows under load')
    expect(lastSpawn(seen)?.model).toBe('opus')
  })

  test('keep the named model when the brief says it needs it, when the work is critical, or when the person named a model', async ($, on) => {
    const seen = engine(on, OPUS, ROUTINE)
    await start($)
    await spawnNamed($, OPUS, 'opus', 'Needs opus: the retry logic has subtle ordering.\nAdd a --verbose flag to cli.ts')
    expect(lastSpawn(seen)?.model).toBe('opus')

    seen.reply = 'sonnet | feature | critical | touches payments'
    await spawnNamed($, OPUS, 'opus', 'Add a refund flag to the payments CLI')
    expect(lastSpawn(seen)?.model).toBe('opus')

    seen.reply = ROUTINE
    await leadTurn($, 'Use Opus for this one: add the flag to cli.ts')
    await spawnNamed($, OPUS, 'opus', 'Add a --quiet flag to cli.ts and cover it with a test')
    expect(lastSpawn(seen)?.model).toBe('opus')

    await leadTurn($, 'Now the docs')
    await spawnNamed($, OPUS, 'opus', 'Add a --json flag to cli.ts and cover it with a test')
    expect(lastSpawn(seen)?.model).toBe('sonnet')
  })

  test('once the person says which model subagents run on, named models stand for the rest of the session', async ($, on) => {
    const seen = engine(on, OPUS, ROUTINE)
    await start($)
    await leadTurn($, 'From now on run every subagent on Opus')
    await leadTurn($, 'Add the flags')
    await spawnNamed($, OPUS, 'opus', 'Add a --quiet flag to cli.ts and cover it with a test')
    expect(lastSpawn(seen)?.model).toBe('opus')
  })

  test('/router named off leaves named models alone; unnamed ones are still sorted', async ($, on) => {
    const seen = engine(on, OPUS, ROUTINE)
    const spawn = spawnFor(seen)
    await start($)
    const off = await $.command.run({ command: 'router', args: 'named off', ...BY_HAND })
    expect(off.text).toContain('runs on that model')
    await spawnNamed($, OPUS, 'opus', 'Add a --verbose flag to cli.ts and cover it with a test')
    expect(lastSpawn(seen)?.model).toBe('opus')
    await spawn($, 'general-purpose', 'Add a --quiet flag to cli.ts and cover it with a test')
    expect(lastSpawn(seen)?.model).toBe('sonnet')
  })
})

describe('the cache keeper', () => {
  const HOUR = 60 * 60 * 1000
  const router = async ($: Engine, args = '') => (await $.command.run({ command: 'router', args, ...BY_HAND })).text ?? ''
  /** The lead's last request, 300K tokens behind it, on the one-hour cache; then its turn ends. */
  async function idleLead($: Engine, seen: Seen, context = 300_000): Promise<void> {
    await leadTurn($, 'Build the importer')
    seen.cache = { expiresAt: clock.now() + HOUR, ttl: '1h' }
    await leadStep($, seen, context)
  }

  test('pieces: whom a ping is for, and when none is made', () => {
    const wait = { context: 300_000, isSure: false, sure: 0, user: 0, userMax: 3 }
    expect(keepFor(wait)).toBe('user')
    expect(keepFor({ ...wait, user: 3 })).toBeNull()
    expect(keepFor({ ...wait, user: 3, isSure: true })).toBe('sure')
    expect(keepFor({ ...wait, isSure: true, sure: KEEP_SURE_MAX })).toBeNull()
    expect(keepFor({ ...wait, userMax: 0, isSure: true })).toBeNull()
    expect(keepFor({ ...wait, context: KEEP_MIN_TOKENS - 1 })).toBeNull()
    expect(marginMs(HOUR)).toBe(120_000)
    expect(marginMs(5 * 60_000)).toBe(45_000)
    expect(isCacheHit(290_000, 300_000)).toBe(true)
    expect(isCacheHit(2_000, 300_000)).toBe(false)
  })

  test('while a helper still runs, the cache is read shortly before it would lapse, hour after hour', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    await idleLead($, seen)
    await spawn($, WORKER, 'Port the importer to the new schema in src/import.ts')

    await clock.advance(HOUR - 180_000)
    expect(seen.forks.length).toBe(0)
    await clock.advance(120_000)
    expect(seen.forks.length).toBe(1)
    expect(seen.logs.some(l => l.includes('read the prompt cache to keep it from lapsing') && l.includes('helpers are still running'))).toBe(true)
    await clock.advance(5 * HOUR)
    expect(seen.forks.length).toBe(6)
  })

  test('waiting on the person, it reads the cache three times and then lets it lapse', async ($, on) => {
    const seen = engine(on)
    await start($)
    await idleLead($, seen)

    await clock.advance(HOUR)
    expect(seen.forks.length).toBe(1)
    expect(seen.logs.some(l => l.includes('in case you come back soon'))).toBe(true)
    await clock.advance(10 * HOUR)
    expect(seen.forks.length).toBe(3)
  })

  test('a request that comes back to a warm cache counts the re-write it avoided, less the pings', async ($, on) => {
    const seen = engine(on)
    await start($)
    await idleLead($, seen)
    await clock.advance(1.5 * HOUR)
    expect(seen.forks.length).toBe(1)

    await leadStep($, seen, 300_000)
    const text = await router($)
    // 300K tokens read at $0.20 instead of written at $8 a million: $2.34, for one read of them at $0.06.
    expect(text).toContain('Prompt cache kept warm: 1 ping · 1 re-write of the conversation avoided (~$2.34)')
    expect(text).toMatch(/Est\. saved \$2\.28 net/)
    expect(seen.logs.some(l => l.includes('kept the prompt cache through the wait'))).toBe(true)
  })

  test('a request that comes back before the cache would have lapsed owes the keeper nothing', async ($, on) => {
    const seen = engine(on)
    await start($)
    await idleLead($, seen)
    await clock.advance(20 * 60_000)
    seen.cache = { expiresAt: clock.now() + HOUR, ttl: '1h' }
    await leadStep($, seen, 300_000)
    await clock.advance(45 * 60_000)
    expect(seen.forks.length).toBe(0)
    expect(await router($)).not.toContain('Prompt cache kept warm')
  })

  test('nothing is read for a short conversation, with /router warm off, or once the cache has lapsed', async ($, on) => {
    const seen = engine(on)
    await start($)
    await idleLead($, seen, 20_000)
    await clock.advance(3 * HOUR)
    expect(seen.forks.length).toBe(0)

    expect(await router($, 'warm off')).toContain('Cache keeper off')
    await idleLead($, seen)
    await clock.advance(3 * HOUR)
    expect(seen.forks.length).toBe(0)

    expect(await router($, 'warm 1')).toContain('up to 1 time in a row')
    await idleLead($, seen)
    await clock.advance(3 * HOUR)
    expect(seen.forks.length).toBe(1)
    expect(await router($)).toContain('Prompt cache kept warm: 1 ping · no re-write avoided yet')
  })

  test('a ping the cache did not serve turns the keeper off for the session, and says so', async ($, on) => {
    const seen = engine(on)
    await start($)
    seen.forkRead = 0
    await idleLead($, seen)
    await clock.advance(3 * HOUR)
    expect(seen.forks.length).toBe(1)
    expect(seen.logs.some(l => l.includes('was not served from the prompt cache') && l.includes('off for the rest of this session'))).toBe(true)

    seen.forkRead = 300_000
    await idleLead($, seen)
    await clock.advance(3 * HOUR)
    expect(seen.forks.length).toBe(1)
  })

  test('after a switch to another model there is nothing of its to keep', async ($, on) => {
    const seen = engine(on)
    await start($)
    await idleLead($, seen)
    seen.lead = SONNET
    await clock.advance(3 * HOUR)
    expect(seen.forks.length).toBe(0)
  })

  test('on the five-minute cache it keeps to the same allowance', async ($, on) => {
    const seen = engine(on)
    await start($)
    await leadTurn($, 'Build the importer')
    seen.cache = { expiresAt: clock.now() + 5 * 60_000, ttl: '5m' }
    await leadStep($, seen, 300_000)
    await clock.advance(HOUR)
    expect(seen.forks.length).toBe(3)
  })
})

describe('picking a helper model', () => {
  test('a quick-fix helper keeps its own Haiku model', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    await spawn($, QUICK, 'Fix the typo "recieve" in README.md line 3')

    expect(lastSpawn(seen)?.model).toBeUndefined()
    expect(seen.logs.some(l => l.includes('Haiku helper'))).toBe(true)
  })

  test('a general-purpose subagent goes to the tier Haiku picks, never above the lead', async ($, on) => {
    const seen = engine(on, OPUS, 'sonnet | focused search')
    const spawn = spawnFor(seen)
    await start($)
    await spawn($, 'general-purpose', 'Find every caller of parseDate in src/ and list them')
    expect(lastSpawn(seen)?.model).toBe('sonnet')

    seen.reply = 'opus | unclear failure'
    await spawn($, 'general-purpose', 'Work out why the sync engine deadlocks under load')
    expect(lastSpawn(seen)?.model).toBeUndefined()
  })

  test('/router general off leaves general-purpose subagents alone', async ($, on) => {
    const seen = engine(on, OPUS, 'haiku | lookup')
    const spawn = spawnFor(seen)
    await start($)
    await $.command.run({ command: 'router', args: 'general off', ...BY_HAND })
    await spawn($, 'general-purpose', 'Find the config file')

    expect(lastSpawn(seen)?.model).toBeUndefined()
  })
})

describe('learning from helpers that struggle', () => {
  test('a Haiku helper that is stuck hands over to Sonnet, and similar tasks start on Sonnet', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Fix the flaky date parser test in src/utils/date.test.ts')
    await runHelper($, id, 'claude-haiku-5-5', { steps: 6, failedAfter: 4, failedMid: 3 })

    expect(seen.stepModels.slice(0, 4).every(m => m === 'claude-haiku-5-5')).toBe(true)
    expect(seen.stepModels.slice(4)).toEqual(['sonnet', 'sonnet'])
    expect(seen.logs.some(l => l.includes('Haiku helper is stuck') && l.includes('`npm test fail` failed 3 times'))).toBe(true)
    expect(seen.logs.some(l => l.includes('learned') && l.includes('Sonnet'))).toBe(true)

    await spawn($, QUICK, 'The date parser test in src/utils/date.test.ts is flaky again')
    expect(lastSpawn(seen)?.model).toBe('sonnet')
    // An unrelated small fix still goes to Haiku.
    await spawn($, QUICK, 'Fix the typo in the navbar title in Header.tsx')
    expect(lastSpawn(seen)?.model).toBeUndefined()
  })

  test('a long run that keeps working is never taken over and teaches nothing', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    // Shaped like two real helper runs: 65 steps, the worktree guard refusing four commands, two lookups
    // that found nothing, an edit script that crashed once and a sed that failed once.
    const odd: Record<number, Record<string, unknown>> = {
      3: { command: 'cd /repo && git status guarded' },
      5: { command: 'grep -rn lookup-missing App' },
      15: { command: 'python3 - <<EOF guarded' },
      17: { command: 'python3 edit1.py fail' },
      22: { command: 'python3 - <<EOF guarded' },
      27: { command: 'cat > x.swift guarded' },
      40: { command: 'ls lookup-missing' },
      63: { command: "sed -i 's/a/b/' e2e.mjs fail" },
    }
    const id = await spawn($, WORKER, 'Implement the browser lookup across the core package, the app and the extension')
    await runHelper($, id, SONNET, {
      steps: 65,
      calls: index => [
        { tool: 'Edit', file_path: `/repo/src/part${index % 9}.swift`, old_string: 'a', new_string: 'b' },
        { command: 'swift build' },
        ...(odd[index] ? [odd[index]] : []),
      ],
    })

    expect(seen.stepModels.every(m => m === SONNET)).toBe(true)
    expect(seen.logs.some(l => l.includes('takes over'))).toBe(false)
    const lessons = await $.command.run({ command: 'router', args: 'lessons', ...BY_HAND })
    expect(lessons.text).toContain('No lessons yet')
  })

  test('most actions failing counts as stuck even when each failure differs', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, WORKER, 'Port the importer in import/csv.ts to the streaming parser')
    await runHelper($, id, SONNET, {
      steps: 8,
      calls: index => (index < 5 ? [{ command: `node try${index}.js fail` }] : []),
    })
    expect(seen.stepModels.slice(5)).toEqual(['opus', 'opus', 'opus'])
    expect(seen.logs.some(l => l.includes('5 of its last 5 actions failed'))).toBe(true)
  })

  test('a build that fails then passes is progress, not a struggle', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, WORKER, 'Add the export button to export/ui.ts')
    await runHelper($, id, SONNET, {
      steps: 12,
      // Fails twice, passes, then fails twice more on a new error: never three in a row the same way.
      calls: index => [
        { tool: 'Edit', file_path: '/repo/export/ui.ts', old_string: 'a', new_string: 'b' },
        // The stand-in fails a call whose input says "fail"; the description is not part of the command.
        { command: 'npm test', ...([1, 2, 5, 6].includes(index) ? { description: 'run the tests (fail)' } : {}) },
      ],
    })
    expect(seen.stepModels.every(m => m === SONNET)).toBe(true)
  })

  test('lessons from the old step cap are forgotten', async ($, on) => {
    const stale = addLesson([], 'Implement part of the nightly export reminder', 'sonnet', 'opus', 'Sonnet ran out of steps', 0)
    const seen = engine(on, OPUS, 'haiku | one-line edit', { lessons: stale })
    const spawn = spawnFor(seen)
    await start($)
    await spawn($, WORKER, 'Implement the nightly export reminder settings row')
    expect(lastSpawn(seen)?.model).toBeUndefined()
    const lessons = await $.command.run({ command: 'router', args: 'lessons', ...BY_HAND })
    expect(lessons.text).toContain('No lessons yet')
  })

  test('a helper that hands the task back teaches the next tier', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Update the retry backoff constant in webhook/queue.ts')
    await runHelper($, id, 'claude-haiku-5-5', {
      answer: 'The constant is computed at runtime.\nHANDOFF: needs a code change, not a constant edit',
    })
    expect(seen.logs.some(l => l.includes('handed it back'))).toBe(true)

    await spawn($, QUICK, 'Change the retry backoff constant in webhook/queue.ts to 500ms')
    expect(lastSpawn(seen)?.model).toBe('sonnet')
  })

  test('failed tool calls on a Sonnet worker send the task to Opus next time', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, WORKER, 'Make the webhook retry queue handle timeouts in webhook/queue.ts')
    await runHelper($, id, SONNET, { failedTools: 4 })
    expect(seen.logs.some(l => l.includes('Sonnet got stuck: `npm test fail` failed 4 times'))).toBe(true)

    await spawn($, WORKER, 'Handle timeouts in the webhook retry queue (webhook/queue.ts)')
    expect(lastSpawn(seen)?.model).toBe('opus')
  })

  test('the same task sent again goes a tier up; the same edit to another file does not', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Rename getUser to fetchUser in api/users.ts')
    await runHelper($, id, 'claude-haiku-5-5')

    await spawn($, QUICK, 'Rename getUser to fetchUser in api/admin.ts')
    expect(lastSpawn(seen)?.model).toBeUndefined()

    await spawn($, QUICK, 'Rename getUser to fetchUser in api/users.ts, all of the call sites')
    expect(lastSpawn(seen)?.model).toBe('sonnet')
    expect(seen.logs.some(l => l.includes('sent it again'))).toBe(true)
  })

  test('a lesson never lifts a helper above the lead', async ($, on) => {
    const seen = engine(on, SONNET)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, WORKER, 'Make the webhook retry queue handle timeouts in webhook/queue.ts')
    await runHelper($, id, SONNET, { failedTools: 4 })

    await spawn($, WORKER, 'Handle timeouts in the webhook retry queue (webhook/queue.ts)')
    const model = lastSpawn(seen)?.model
    expect(model === undefined || model === 'sonnet').toBe(true)
  })

  test('lessons last across sessions and /router forget clears them', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Fix the flaky date parser test in src/utils/date.test.ts')
    await runHelper($, id, 'claude-haiku-5-5', { steps: 6, failedAfter: 4, failedMid: 3 })

    // A similar task on another file: not the same task sent again, but the lesson applies.
    await start($)
    await spawn($, QUICK, 'date parser test flaky in lib/date.spec.ts')
    expect(lastSpawn(seen)?.model).toBe('sonnet')

    const listed = await $.command.run({ command: 'router', args: 'lessons', ...BY_HAND })
    expect(listed.text).toContain('date parser')
    await $.command.run({ command: 'router', args: 'forget', ...BY_HAND })
    await spawn($, QUICK, 'date parser test flaky in lib/date.spec.ts')
    expect(lastSpawn(seen)?.model).toBeUndefined()
  })
})

describe('what the person sees', () => {
  test('the band counts helpers and savings on every surface', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    await leadStep($, seen, 200_000)
    const id = await spawn($, QUICK, 'Fix the typos listed in docs/typos.md')
    await runHelper($, id, 'claude-haiku-5-5', { steps: 6 })

    for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
      const ui = await $.ui.mount({
        plugin: 'model-router',
        surface,
        component: 'AbovePrompt',
        props: {
          hasSurvey: false,
          isCollapsed: false,
          isWorking: false,
          maxRows: 10,
          bodyColumns: 100,
          scroll: { offset: 0, bodyRows: 10 },
          view: {},
        },
      })
      const row = await ui.find({ type: 'Text', text: /Helpers: Haiku 1 · est\. saved \$0\.\d+/ })
      expect(row).toBeDefined()
      await ui.unmount()
    }
  })

  test('/router status reports the settings and the session', async ($, on) => {
    const spawn = spawnFor(engine(on))
    await start($)
    await spawn($, QUICK, 'Fix the typo in README.md')
    const status = await $.command.run({ command: 'router', args: 'status', ...BY_HAND })

    expect(status.text).toContain('1 helper started (Haiku 1)')
  })
})

describe('pieces', () => {
  test('same task or not', () => {
    expect(isSameTask('Rename getUser in api/users.ts', 'Rename getUser in api/users.ts again')).toBe(true)
    expect(isSameTask('Rename getUser in api/users.ts', 'Rename getUser in api/admin.ts')).toBe(false)
    expect(isSameTask('Fix the typo in README', 'Add dark mode to settings')).toBe(false)
    expect(pathsOf('see src/a.ts and README.md')).toEqual(['src/a.ts', 'readme.md'])
  })

  test('lessons match the same kind of task, not any task', () => {
    const lessons = addLesson([], 'fix the flaky date parser test', 'haiku', 'sonnet', 'x', 1)
    expect(matchLessons(lessons, 'date parser test is flaky again', 0.4)).toHaveLength(1)
    expect(matchLessons(lessons, 'fix the typo in the parser', 0.4)).toHaveLength(0)
    expect(similarity(wordsOf('fix a bug'), wordsOf('fix another bug'))).toBe(0)
    const again = addLesson(lessons, 'fix flaky date parser test', 'sonnet', 'opus', 'y', 2)
    expect(again).toHaveLength(1)
    expect(again[0]?.minTier).toBe('opus')
    expect(again[0]?.hits).toBe(2)
  })

  test('verdicts, tiers and rules parse', () => {
    expect(parseVerdict('sonnet | small feature')).toEqual({ tier: 'sonnet', reason: 'small feature' })
    expect(parseVerdict('Haiku: typo.')).toEqual({ tier: 'haiku', reason: 'typo' })
    expect(parseVerdict('no idea')).toBeNull()
    expect(tierOf('claude-fable-5-2')).toBe('fable')
    expect(classifyByRules('fix the typo in line 3')?.tier).toBe('haiku')
    expect(classifyByRules('refactor the auth module')?.tier).toBe('opus')
  })

  test('pieces: the briefing names the helpers a lead can use and from where each pays', () => {
    const text = briefingText(NOTE) ?? ''
    expect(text).toContain('Cheaper than doing it yourself from about 2 requests of your own')
    expect(text).toContain('Cheaper from about 8 requests of your own')
    expect(briefingText(NOTE)).toBe(briefingText(NOTE))
    expect(briefingText({ ...NOTE, lead: 'haiku', leadModel: 'claude-haiku-5-5' })).toBeNull()
    expect(briefingText({ ...NOTE, canDelegate: false })).toBeNull()
    expect(briefingText({ ...NOTE, sortsNamed: false })).not.toContain('Needs <model>')
    expect(leadNoteText({ ...NOTE, lead: 'fable', leadModel: 'claude-fable-5-2' })).toBeNull()
    // Briefed while the conversation is still short (`/router at always`): no token count or price that would read as zero.
    const early = briefingText({ ...NOTE, context: 0 }) ?? ''
    expect(early).toContain(WORKER)
    expect(early).not.toContain('about 0 tokens')
    expect(early).not.toContain('$0.0000')
    expect(leadNoteText(NOTE)).toContain('Stronger model suggested')
    expect(reminderText({ ...NOTE, context: 400_000 })).toContain('about $0.080')
    expect(reminderText({ ...NOTE, lead: 'haiku', leadModel: 'claude-haiku-5-5' })).toBeNull()
    expect(loweredText('opus', 'sonnet', 'small feature')).toContain('runs on Sonnet instead of the Opus you named')
    expect(NEEDS_MODEL.test('Needs opus: the cache layer is subtle\nRefactor it')).toBe(true)
    expect(NEEDS_MODEL.test('This needs opus-level care')).toBe(false)
  })

  test('pieces: a hand-off pays later for a short conversation and sooner for a long one, and never for one request', () => {
    const short = breakEvenSteps('opus', 'sonnet', 30_000) ?? 0
    const long = breakEvenSteps('opus', 'sonnet', 400_000) ?? 0
    expect(short).toBeGreaterThan(long)
    expect(short).toBe(12)
    expect(breakEvenSteps('opus', 'sonnet', 100_000)).toBe(8)
    expect(breakEvenSteps('opus', 'haiku', 100_000)).toBe(2)
    expect(breakEvenSteps('fable', 'sonnet', 100_000)).toBe(5)
    const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(0.00001)
    near(leadStepUsd('opus', 100_000), 0.048)
    // A brief, a report and three requests around them, with 100K tokens behind each.
    near(handOffUsd(OPUS, 100_000, 3), 0.0994)
    // The lead would have re-read its 200K conversation plus the 10K the work had added, written 3K new and 400 out.
    near(leadWouldPayUsd(OPUS, 200_000, 10_000, 3_000, 400), 0.042 + 0.024 + 0.008)
    near(rewriteUsd(OPUS, 300_000), 2.4)
  })

  test('a Haiku step costs far less than the same step on Opus', () => {
    const usage = { input_tokens: 2_000, output_tokens: 400, cache_read_input_tokens: 15_000, cache_creation_input_tokens: 0 }
    expect(costOf(usage, 'claude-haiku-5-5') * 20).toBeLessThan(costOf(usage, OPUS))
  })
})

describe('effort', () => {
  test('each helper runs at its tier effort, and a preset changes it', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const quick = await spawn($, QUICK, 'Fix the typo in README.md')
    await runHelper($, quick, 'claude-haiku-5-5', { steps: 1 })
    const worker = await spawn($, WORKER, 'Add a --verbose flag to cli.ts')
    await runHelper($, worker, SONNET, { steps: 1 })
    expect(seen.stepEfforts).toEqual(['low', 'medium'])

    await $.command.run({ command: 'router', args: 'effort lean', ...BY_HAND })
    const lean = await spawn($, WORKER, 'Add a --quiet flag to server.ts')
    await runHelper($, lean, SONNET, { steps: 1 })
    expect(seen.stepEfforts[2]).toBe('low')
  })

  test('a helper that moves up a tier takes that tier effort', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Fix the flaky date parser test in src/utils/date.test.ts')
    await runHelper($, id, 'claude-haiku-5-5', { steps: 6, failedAfter: 4, failedMid: 3 })

    expect(seen.stepEfforts.slice(0, 4).every(x => x === 'low')).toBe(true)
    expect(seen.stepEfforts.slice(4)).toEqual(['medium', 'medium'])
  })
})

describe('the expert above the lead', () => {
  const WHY = 'Why expert: tried twice, the sync test still deadlocks and I cannot explain the lock order\n'

  test('is off by default and refused', async ($, on) => {
    engine(on, SONNET)
    await start($)
    const result = await trySpawn($, SONNET, EXPERT, `${WHY}Fix the deadlock in sync/engine.ts`)

    expect(result.deny).toContain('/router up opus')
  })

  test('with /router up opus a Sonnet lead is told about it and sees it; an Opus lead does not', async ($, on) => {
    const seen = engine(on, SONNET)
    await start($)
    await $.command.run({ command: 'router', args: 'up opus', ...BY_HAND })
    const text = await notesAt($, seen, 5_000)
    expect(text).toContain(EXPERT)
    expect(text).toContain('Why expert:')
    const provider = { plugin: 'model-router', tier: 'user' } as const
    expect((await $.agent.offer({ agent: EXPERT, description: 'x', source: 'plugin', provider })).isOffered).toBe(true)

    seen.lead = OPUS
    expect((await $.agent.offer({ agent: EXPERT, description: 'x', source: 'plugin', provider })).isOffered).toBe(false)
  })

  test('needs a Why expert line', async ($, on) => {
    engine(on, SONNET)
    await start($)
    await $.command.run({ command: 'router', args: 'up opus', ...BY_HAND })
    const result = await trySpawn($, SONNET, EXPERT, 'Fix the deadlock in sync/engine.ts')

    expect(result.deny).toContain('Why expert:')
  })

  test('runs on Opus when the reviewer approves, and is refused when it does not', async ($, on) => {
    const seen = engine(on, SONNET, 'approve | failed attempts and a deadlock')
    await start($)
    await $.command.run({ command: 'router', args: 'up opus', ...BY_HAND })
    await trySpawn($, SONNET, EXPERT, `${WHY}Fix the deadlock in sync/engine.ts`)
    expect(lastSpawn(seen)?.model).toBeUndefined() // the expert is registered on Opus already

    seen.reply = 'refuse | no attempt or specific difficulty'
    const refused = await trySpawn($, SONNET, EXPERT, 'Why expert: this is a complex and important feature\nAdd dark mode')
    expect(refused.deny).toContain('no attempt or specific difficulty')
    expect(seen.logs.some(l => l.includes('expert refused'))).toBe(true)
    const status = await $.command.run({ command: 'router', args: 'status', ...BY_HAND })
    expect(status.text).toContain('1 expert request refused')
  })

  test('runs on Fable with /router up fable, at most twice in one lead turn', async ($, on) => {
    const seen = engine(on, OPUS, 'approve | concrete failed attempt')
    await start($)
    await $.command.run({ command: 'router', args: 'up fable', ...BY_HAND })
    await $.turn.start({ text: 'build the sync engine', turnId: 'lead-x' })
    await trySpawn($, OPUS, EXPERT, `${WHY}Fix the deadlock in sync/engine.ts`)
    expect(lastSpawn(seen)?.model).toBe('fable')
    await trySpawn($, OPUS, EXPERT, `${WHY}Fix the race in sync/queue.ts`)
    const third = await trySpawn($, OPUS, EXPERT, `${WHY}Fix the leak in sync/cache.ts`)

    expect(third.deny).toContain('limit for one turn')
  })
})

describe('keeping upgrades earned', () => {
  test('a lesson goes above the lead only once it has been learned twice', async ($, on) => {
    const seen = engine(on, SONNET)
    const spawn = spawnFor(seen)
    await start($)
    await $.command.run({ command: 'router', args: 'up opus', ...BY_HAND })

    const first = await spawn($, WORKER, 'Make the webhook retry queue handle timeouts in webhook/queue.ts')
    await runHelper($, first, SONNET, { failedTools: 4 })
    const second = await spawn($, WORKER, 'Handle timeouts in the webhook retry queue (webhook/queue.ts)')
    expect(lastSpawn(seen)?.model).toBeUndefined() // once is not enough to pass Sonnet, the lead

    await runHelper($, second, SONNET, { failedTools: 4 })
    await spawn($, WORKER, 'Webhook retry queue timeouts in webhook/queue.ts, handle them')
    expect(lastSpawn(seen)?.model).toBe('opus')
  })

  test('a helper on the lead model goes above it only when plainly stuck, never for running long', async ($, on) => {
    const seen = engine(on, SONNET)
    const spawn = spawnFor(seen)
    await start($)
    await $.command.run({ command: 'router', args: 'up opus', ...BY_HAND })

    const calm = await spawn($, WORKER, 'Write tests for the CSV exporter in export/csv.ts')
    await runHelper($, calm, SONNET, { steps: 80 })
    expect(seen.stepModels.every(m => m === SONNET)).toBe(true)

    // Three of the same failure earns the lead's tier, which it already has.
    const stuck = await spawn($, WORKER, 'Write tests for the HTML exporter in export/html.ts')
    await runHelper($, stuck, SONNET, { steps: 4, failedAfter: 2, failedMid: 3 })
    expect(seen.stepModels.every(m => m === SONNET)).toBe(true)

    seen.stepModels.length = 0
    const failing = await spawn($, WORKER, 'Write tests for the PDF exporter in export/pdf.ts')
    await runHelper($, failing, SONNET, { steps: 4, failedAfter: 2, failedMid: 4 })
    expect(seen.stepModels).toEqual([SONNET, SONNET, 'opus', 'opus'])
  })

  test('clean runs bring a lesson back down so the cheap model gets another go', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Fix the flaky date parser test in src/utils/date.test.ts')
    await runHelper($, id, 'claude-haiku-5-5', { steps: 6, failedAfter: 4, failedMid: 3 })

    for (const file of ['a.test.ts', 'b.test.ts', 'c.test.ts']) {
      const lifted = await spawn($, QUICK, `Fix the flaky date parser test in ${file}`)
      expect(lastSpawn(seen)?.model).toBe('sonnet')
      await runHelper($, lifted, SONNET, { steps: 2 })
    }
    await spawn($, QUICK, 'Fix the flaky date parser test in d.test.ts')
    expect(lastSpawn(seen)?.model).toBeUndefined()
  })
})

describe('suggesting a stronger model', () => {
  test('many failed tool calls on the lead show a suggestion; Switch runs /model', async ($, on) => {
    const seen = engine(on, SONNET)
    await start($)
    await leadTurn($, 'Fix the flaky integration tests', { calls: 8, failed: 6 })
    expect(seen.toasts.some(t => t.includes('looks stuck'))).toBe(true)

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: /Sonnet looks stuck.*failed 6 times/ })).toBeDefined()
    await ui.press({ key: 'router-switch' })
    expect(seen.modelSwitches).toEqual(['opus'])
    expect(await ui.find({ type: 'Text', text: /looks stuck/ })).toBeUndefined()
    await ui.unmount()
  })

  test('the lead saying it is stuck counts only after a real attempt, and never alone', async ($, on) => {
    const seen = engine(on, SONNET)
    await start($)
    const stuck = 'I could not get it working.\nStronger model suggested: the lock order is beyond me'
    await leadTurn($, 'Fix the deadlock in sync', { calls: 2, answer: stuck })
    await leadTurn($, 'Speed up the importer', { calls: 6, answer: stuck })
    expect(seen.toasts).toHaveLength(0)

    await leadTurn($, 'Fix the race in the cache', { calls: 6, failed: 3, answer: stuck })
    expect(seen.toasts).toHaveLength(1)
  })

  test('"still broken" twice on the same task shows a suggestion; once does not', async ($, on) => {
    const seen = engine(on, OPUS)
    await start($)
    await leadTurn($, 'Fix the login redirect loop')
    await leadTurn($, "it's still broken")
    expect(seen.toasts).toHaveLength(0)
    await leadTurn($, 'still not working, same error')
    expect(seen.toasts).toHaveLength(1)
    expect(seen.logs.some(l => l.includes('Fable is suggested'))).toBe(true)
  })

  test('a Fable lead is never told to go higher', async ($, on) => {
    const seen = engine(on, 'claude-fable-5-2')
    await start($)
    await leadTurn($, 'Fix the flaky integration tests', { calls: 8, failed: 7 })

    expect(seen.toasts).toHaveLength(0)
  })

  test('a helper that fails at the top it may use suggests the expert; the button turns it on', async ($, on) => {
    const seen = engine(on, SONNET)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, WORKER, 'Make the webhook retry queue handle timeouts in webhook/queue.ts')
    await runHelper($, id, SONNET, { failedTools: 3, answer: 'Tried two fixes.\nHANDOFF: the retry timing races the worker pool' })
    expect(seen.toasts.some(t => t.includes('Sonnet helper looks stuck'))).toBe(true)

    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    await ui.press({ key: 'router-expert' })
    await ui.unmount()
    const status = await $.command.run({ command: 'router', args: 'status', ...BY_HAND })
    expect(status.text).toContain('up to Opus (reviewed)')
  })

  test('one suggestion per task, even after it is dismissed', async ($, on) => {
    const seen = engine(on, SONNET)
    await start($)
    await leadTurn($, 'Fix the flaky integration tests', { calls: 8, failed: 6 })
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await ui.press({ key: 'router-dismiss' })
    await ui.unmount()
    await leadTurn($, 'Fix the flaky integration tests', { calls: 8, failed: 6 })

    expect(seen.toasts).toHaveLength(1)
  })
})

describe('more pieces', () => {
  test('the reviewer reads approve and refuse; its stand-in wants a concrete reason', () => {
    expect(parseJudgement('approve | failed attempts')).toEqual({ isApproved: true, reason: 'failed attempts' })
    expect(parseJudgement('Refuse: generic reason.')).toEqual({ isApproved: false, reason: 'generic reason' })
    expect(judgeByRules('it is complex and important').isApproved).toBe(false)
    expect(judgeByRules('tried twice, tests still fail with a race').isApproved).toBe(true)
  })

  test('evidence adds up only from real signals', () => {
    const said = 'Stronger model suggested: hard'
    expect(leadEvidence({ toolCalls: 2, stuck: null, retries: 0, answer: said }).score).toBe(0)
    expect(leadEvidence({ toolCalls: 6, stuck: null, retries: 0, answer: said }).score).toBe(1)
    expect(leadEvidence({ toolCalls: 90, stuck: null, retries: 0, answer: '' }).score).toBe(0)
    expect(leadEvidence({ toolCalls: 9, stuck: { reason: '`npm test` failed 3 times the same way', isStark: false }, retries: 0, answer: '' }).score).toBe(1)
    expect(leadEvidence({ toolCalls: 9, stuck: { reason: '`npm test` failed 6 times the same way', isStark: true }, retries: 0, answer: '' }).score).toBe(2)
    expect(leadEvidence({ toolCalls: 1, stuck: null, retries: 2, answer: '' }).score).toBe(2)
  })

  test('lessons drop a tier after clean runs and fade when seen once', () => {
    const one = addLesson([], 'fix the flaky date parser test', 'haiku', 'opus', 'x', 0)
    let lessons = one
    for (let i = 0; i < 3; i += 1) lessons = noteCleanRun(lessons, 'flaky date parser test')
    expect(lessons[0]?.minTier).toBe('sonnet')
    for (let i = 0; i < 3; i += 1) lessons = noteCleanRun(lessons, 'flaky date parser test')
    expect(lessons).toHaveLength(0)

    expect(pruneLessons(one, 31 * 24 * 60 * 60 * 1000)).toHaveLength(0)
    const twice = addLesson(one, 'fix flaky date parser test', 'haiku', 'opus', 'y', 1)
    expect(pruneLessons(twice, 31 * 24 * 60 * 60 * 1000)).toHaveLength(1)
  })
})

describe('follow-ups go to the helper that has the files', () => {
  test('a follow-up on the same file goes to the finished helper, and teaches nothing', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Fix the typo "recieve" in src/mail.ts')
    await runHelper($, id, 'claude-haiku-5-5')

    const passed = await trySpawn($, OPUS, QUICK, 'Rename the sendMail function in src/mail.ts to deliverMail')
    expect(passed.deny).toContain('passed this brief to the Haiku helper')
    expect(passed.deny).toContain(id)
    expect(seen.spawns.length).toBe(1)
    expect(seen.sends.length).toBe(1)
    expect(seen.sends[0]?.to).toContain(id)
    expect(seen.sends[0]?.text).toContain('Rename the sendMail function in src/mail.ts to deliverMail')
    expect(seen.sends[0]?.text).not.toContain('Changed since')
    expect(seen.logs.some(l => l.startsWith('↻ Haiku helper reused'))).toBe(true)

    const lessons = await $.command.run({ command: 'router', args: 'lessons', ...BY_HAND })
    expect(lessons.text).toContain('No lessons yet')
    const status = await $.command.run({ command: 'router', args: 'status', ...BY_HAND })
    expect(status.text).toContain('1 follow-up passed to a helper')
  })

  test('the follow-up names files changed since, and the continued run is judged afresh', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Fix the typo "recieve" in src/mail.ts')
    await runHelper($, id, 'claude-haiku-5-5', { failedTools: 2 })
    await $.tool.call({ tool: 'Edit', file_path: '/repo/src/mail.ts', old_string: 'a', new_string: 'b' })

    await trySpawn($, OPUS, QUICK, 'Rename the sendMail function in src/mail.ts to deliverMail')
    expect(seen.sends[0]?.text).toContain('Changed since you last saw them: src/mail.ts')

    // Busy until its run ends: a second follow-up in the same message starts a new helper.
    await spawn($, QUICK, 'Add a JSDoc line to deliverMail in src/mail.ts')
    expect(seen.spawns.length).toBe(2)

    // Two failures before and one now would be stuck if the runs were counted together.
    await resume($, id)
    await runHelper($, id, 'claude-haiku-5-5', { steps: 3, failedFirst: 1 })
    expect(seen.stepModels.every(m => m === 'claude-haiku-5-5')).toBe(true)

    // Clean again, so it takes the next follow-up too.
    const again = await trySpawn($, OPUS, QUICK, 'Update the deliverMail call in src/mail.ts to pass a timeout')
    expect(again.deny).toContain(id)
  })

  test('a new helper when the file, the tier, the outcome or the size is wrong', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Fix the typo "recieve" in src/mail.ts')
    await runHelper($, id, 'claude-haiku-5-5')

    // Another file.
    await spawn($, QUICK, 'Fix the typo "adress" in src/user.ts')
    // A task for Sonnet: the Haiku helper is not on its tier.
    await spawn($, WORKER, 'Add retry handling to sendMail in src/mail.ts')
    expect(seen.sends.length).toBe(0)
    expect(seen.spawns.length).toBe(3)

    // A helper that handed its task back.
    const handed = await spawn($, QUICK, 'Change the SMTP port constant in src/smtp.ts')
    await runHelper($, handed, 'claude-haiku-5-5', { answer: 'HANDOFF: the port comes from config' })
    await spawn($, QUICK, 'Fix the comment above the SMTP port in src/smtp.ts')
    expect(seen.sends.length).toBe(0)

    // A helper whose context grew past the cap.
    seen.stepInput = 70_000
    const big = await spawn($, QUICK, 'Fix the typo "lenght" in src/big.ts')
    await runHelper($, big, 'claude-haiku-5-5')
    await spawn($, QUICK, 'Fix the typo "widht" in src/big.ts')
    expect(seen.sends.length).toBe(0)
  })

  test('the cache sets how long a helper is worth continuing', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const short = await spawn($, QUICK, 'Fix the typo "recieve" in src/mail.ts')
    await runHelper($, short, 'claude-haiku-5-5')
    await clock.advance(5 * 60 * 1000)
    await spawn($, QUICK, 'Rename the sendMail function in src/mail.ts to deliverMail')
    expect(seen.sends.length).toBe(0)

    seen.cacheWrite = { ephemeral_1h_input_tokens: 2_000 }
    const long = await spawn($, QUICK, 'Fix the typo "adress" in src/user.ts')
    await runHelper($, long, 'claude-haiku-5-5')
    await clock.advance(20 * 60 * 1000)
    const passed = await trySpawn($, OPUS, QUICK, 'Rename the getUser function in src/user.ts to fetchUser')
    expect(passed.deny).toContain(long)
  })

  test('"it was wrong" goes a tier up; the same brief after a pass-on gets a new helper and no lesson', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Fix the typo "recieve" in src/mail.ts')
    await runHelper($, id, 'claude-haiku-5-5')
    await spawn($, QUICK, 'The typo fix in src/mail.ts was wrong: the helper missed the subject line. Redo it.')
    expect(seen.sends.length).toBe(0)
    expect(lastSpawn(seen)?.model).toBe('sonnet')

    const other = await spawn($, QUICK, 'Fix the typo "adress" in src/user.ts')
    await runHelper($, other, 'claude-haiku-5-5')
    const brief = 'Rename the getUser function in src/user.ts to fetchUser'
    const passed = await trySpawn($, OPUS, QUICK, brief)
    expect(passed.deny).toContain(other)
    await resume($, other)
    await runHelper($, other, 'claude-haiku-5-5')
    // The lead wants a fresh helper after all: started on Haiku, and not counted as a failure.
    await spawn($, QUICK, brief)
    expect(lastSpawn(seen)?.prompt).toBe(brief)
    expect(lastSpawn(seen)?.model).toBeUndefined()
    const lessons = await $.command.run({ command: 'router', args: 'lessons', ...BY_HAND })
    expect(lessons.text).not.toContain('getUser')
  })

  test('a send the engine refuses starts a new helper instead', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Fix the typo "recieve" in src/mail.ts')
    await runHelper($, id, 'claude-haiku-5-5')
    seen.isSendRefused = true
    await spawn($, QUICK, 'Rename the sendMail function in src/mail.ts to deliverMail')
    expect(seen.sends.length).toBe(1)
    expect(seen.spawns.length).toBe(2)
  })

  test('pieces: paths, retries, picking', () => {
    expect(samePath('src/mail.ts', '/repo/src/mail.ts')).toBe(true)
    expect(samePath('mail.ts', '/repo/src/mail.ts')).toBe(true)
    expect(samePath('src/mail.ts', '/repo/lib/mail.ts')).toBe(false)
    expect(touchOf({ tool: 'Read', file_path: '/Repo/Src/A.ts' })).toEqual({ path: '/repo/src/a.ts', isEdit: false })
    expect(touchOf({ tool: 'Write', file_path: 'b.ts' })?.isEdit).toBe(true)
    expect(touchOf({ tool: 'Bash', command: 'ls' })).toBeNull()

    expect(isFailedResend('Add a unit test for parseDate in src/date.ts', 'Add a unit test for formatDate in src/date.ts')).toBe(false)
    expect(isFailedResend('Add a unit test for parseDate in src/date.ts', 'The parseDate test in src/date.ts is still failing')).toBe(true)
    expect(isFailedResend('Rename getUser to fetchUser in api/users.ts', 'Rename getUser to fetchUser in api/users.ts again')).toBe(true)

    const base: ReuseCandidate = {
      agentId: 'a',
      role: 'quick-fix',
      tier: 'haiku',
      endedAt: 0,
      isClean: true,
      context: 20_000,
      cacheMs: 5 * 60 * 1000,
      loaded: new Set(['/repo/src/mail.ts']),
    }
    const near: ReuseCandidate = { ...base, agentId: 'b', endedAt: 1_000, loaded: new Set(['/repo/src/mail.ts', '/repo/src/smtp.ts']) }
    expect(pickHelper([base, near], ['src/mail.ts', 'src/smtp.ts'], 'haiku', 2_000)?.agentId).toBe('b')
    expect(pickHelper([base], ['src/mail.ts'], 'sonnet', 2_000)).toBeNull()
    expect(pickHelper([{ ...base, role: 'expert' }], ['src/mail.ts'], 'haiku', 2_000)).toBeNull()
    expect(pickHelper([base], [], 'haiku', 2_000)).toBeNull()
  })
})

describe('stuck, not busy', () => {
  const bash = (command: string, ran: Record<string, unknown> = {}) =>
    actionOf({ tool: 'Bash', command }, { result: {}, ...ran })
  const failed = (text: string) => ({ isError: true as const, result: text, text })

  test('only actions that change or run something are judged, and refusals never count', () => {
    expect(actionOf({ tool: 'Read', file_path: '/a.ts' }, failed('File does not exist.'))).toBeNull()
    expect(bash('grep -rn foo App', { ...failed('Exit code 2'), isReadOnly: true })).toBeNull()
    expect(bash('cd /repo && git status', failed('This agent is isolated in the worktree /w, but this command changes directory'))).toBeNull()
    expect(bash('sleep 120; tail x', failed('<tool_use_error>Blocked: sleep 120 followed by: tail x'))).toBeNull()
    expect(actionOf({ tool: 'Edit', file_path: '/a.ts' }, failed('File has not been read yet. Read it first before writing to it.'))).toBeNull()
    expect(actionOf({ tool: 'mcp__ccd_turn__update_plan' }, failed('nope'))).toBeNull()

    expect(bash('swift build', failed('error: cannot find X in scope'))?.isFailure).toBe(true)
    expect(actionOf({ tool: 'Edit', file_path: '/a.ts' }, failed('String to replace not found in file.'))?.isFailure).toBe(true)
    expect(bash('swift build')?.isFailure).toBe(false)
  })

  test('the same command matches through cd, env and output plumbing', () => {
    expect(commandKey('cd /repo && TMPDIR=/t swift test --package-path P 2>&1 | tail -8')).toBe('swift test --package-path')
    expect(commandKey('swift test --package-path P > out.txt')).toBe('swift test --package-path')
    expect(errorSignature('Exit code 1\nfoo.swift:33:5: error: missing return')).toBe(errorSignature('Exit code 1\nfoo.swift:41:9: error: missing return'))
    expect(errorSignature('a.swift:1: error: missing return')).not.toBe(errorSignature('a.swift:1: error: cannot find X'))
  })

  test('stuck means the same failure again and again, or most actions failing; never many steps', () => {
    const log = newActionLog()
    for (let i = 0; i < 200; i += 1) noteAction(log, bash(i % 2 ? 'swift build' : 'npm test')!)
    expect(struggleOf(log)).toBeNull()

    // Fixing one compile error after another: each build fails differently, the edits work.
    const fixing = newActionLog()
    for (const error of ['missing return', 'cannot find X', 'type mismatch', 'unused value']) {
      noteAction(fixing, actionOf({ tool: 'Edit', file_path: '/a.swift' }, { result: {} })!)
      noteAction(fixing, bash('swift build', failed(`a.swift:1: error: ${error}`))!)
    }
    expect(struggleOf(fixing)).toBeNull()

    // The same error three times, edits in between: stuck, not yet stark.
    const same = newActionLog()
    for (let i = 0; i < 3; i += 1) {
      noteAction(same, actionOf({ tool: 'Edit', file_path: '/a.swift' }, { result: {} })!)
      noteAction(same, bash('swift build', failed(`a.swift:${i}: error: missing return`))!)
    }
    expect(struggleOf(same)).toEqual({ reason: '`swift build` failed 3 times the same way', isStark: false })
    noteAction(same, bash('swift build', failed('a.swift:9: error: missing return'))!)
    expect(struggleOf(same)?.isStark).toBe(true)
    // A pass clears it.
    noteAction(same, bash('swift build')!)
    expect(struggleOf(same)).toBeNull()
  })
})

const SESSIONS = '/home/test/.claude/model-router/sessions'

/** Another session's file, as that session would have written it. */
function otherSession(seen: Seen, id: string, fields: Record<string, unknown>): void {
  seen.files[`${SESSIONS}/${id}.json`] = JSON.stringify({
    v: 1,
    id,
    folder: 'other-project',
    title: 'Port the importer',
    lead: 'opus',
    startedAt: clock.now() - 3_600_000,
    updatedAt: clock.now() - 60_000,
    endedAt: null,
    running: 0,
    stats: {
      sent: 5,
      byTier: { haiku: 3, sonnet: 2, opus: 0, fable: 0 },
      raised: 0,
      refused: 0,
      reused: 0,
      savedUsd: 1.5,
      spentUsd: 0.2,
      savedByTier: { haiku: 1, sonnet: 0.5, opus: 0, fable: 0 },
      tokensByTier: { haiku: 100_000, sonnet: 50_000, opus: 0, fable: 0 },
    },
    moves: [],
    ...fields,
  })
}

const router = async ($: Engine, args: string): Promise<string> =>
  String((await $.command.run({ command: 'router', args, ...BY_HAND })).text ?? '')

describe('/router summary', () => {
  test('/router is a short summary: helpers, savings per tier, and the settings line', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    await leadStep($, seen, 200_000)
    const id = await spawn($, QUICK, 'Fix the typos listed in docs/typos.md')
    await runHelper($, id, 'claude-haiku-5-5', { steps: 6 })
    const text = await router($, '')

    expect(text).toContain('Helpers this session: 1 started')
    expect(text).toMatch(/Est\. saved \$0\.\d+ net: the router cost \$0\.\d+ \(helpers, hand-offs, its own calls\) where Opus alone would have spent ~\$0\.\d+/)
    expect(text).toContain('Where the savings went')
    expect(text).toMatch(/Haiku +█+ +100% +saved \$0\.\d+ · 1 helper · ~\d+k tokens/)
    expect(text).toContain('Helpers on (Opus lead) · briefing from 100k tokens · cache keeper on (3) · expert off · advisor off · effort balanced')
    expect(text).toContain('/router-ask')
    expect(text.split('\n').length).toBeLessThan(15)
  })

  test('lists the subagents running now, the router\'s and others, and the band counts the running helpers', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, WORKER, 'Add a retry to the uploader in src/upload.ts')
    seen.agents = [
      { id, kind: 'local_agent', taskStatus: 'running', type: WORKER, description: 'uploader retry', startTime: clock.now(), model: SONNET },
      { id: 'explore-1', kind: 'local_agent', taskStatus: 'running', type: 'Explore', description: 'find the config loader', startTime: clock.now(), model: SONNET },
      { id: 'old-1', kind: 'local_agent', taskStatus: 'completed', type: 'Explore', description: 'done already', startTime: clock.now(), model: SONNET },
    ]
    await clock.advance(90_000)
    const text = await router($, '')

    expect(text).toContain('Helpers this session: 1 started · 1 running')
    expect(text).toContain('Running now')
    expect(text).toMatch(/Sonnet +Add a retry to the uploader in +0 steps · 1m/)
    expect(text).toMatch(/Explore \(Sonnet\) +find the config loader +1m/)
    expect(text).not.toContain('done already')

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: /Helpers: Sonnet 1 · 1 running/ })).toBeDefined()
    await ui.unmount()

    await runHelper($, id, SONNET)
    seen.agents = []
    expect(await router($, '')).not.toContain('Running now')
  })

  test('each session writes its own file, marked ended when it ends', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    expect(Object.keys(seen.files)).toEqual([])
    await leadTurn($, 'Tidy the docs folder')
    await leadStep($, seen, 200_000)
    const id = await spawn($, QUICK, 'Fix the typos listed in docs/typos.md')
    await runHelper($, id, 'claude-haiku-5-5', { steps: 6 })

    const path = `${SESSIONS}/session-1.json`
    const record = JSON.parse(seen.files[path] ?? '{}')
    expect(record).toMatchObject({ v: 1, id: 'session-1', folder: 'demo', title: 'Tidy the docs folder', lead: 'opus', endedAt: null, running: 0 })
    expect(record.stats.sent).toBe(1)
    expect(record.stats.byTier.haiku).toBe(1)
    expect(record.stats.savedUsd).toBeGreaterThan(0)

    await $.session.end({ reason: 'other', sessionId: 'session-1' } as Parameters<Engine['session']['end']>[0])
    expect(JSON.parse(seen.files[path] ?? '{}').endedAt).not.toBeNull()
  })

  test('other sessions show with their numbers; only a recent one counts as running', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    otherSession(seen, 'session-live', { running: 2 })
    otherSession(seen, 'session-stale', { running: 3, updatedAt: clock.now() - 3_600_000, folder: 'stale-project' })
    otherSession(seen, 'session-done', { endedAt: clock.now() - 86_400_000, updatedAt: clock.now() - 86_400_000, folder: 'done-project' })
    await spawn($, QUICK, 'Fix the typo in README.md')
    const text = await router($, '')

    expect(text).toContain('Sessions')
    expect(text).toMatch(/● this session +demo · 1 helper · saved \$0\.\d+ · 1 running/)
    expect(text).toMatch(/● 1m ago +other-project · 5 helpers · saved \$1\.50 · 2 running/)
    expect(text).toMatch(/  1h ago +stale-project · 5 helpers · saved \$1\.50$/m)
    expect(text).toMatch(/  yesterday +done-project/)
    expect(text).toMatch(/All 4 sessions since .*: 16 helpers · est\. saved \$4\.\d+/)

    const list = await router($, 'sessions')
    expect(list).toContain('"Port the importer"')
    expect(list).toContain('Opus lead · 5 helpers (Haiku 3, Sonnet 2)')
  })

  test('a broken or foreign file in the sessions folder is skipped', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    seen.files[`${SESSIONS}/broken.json`] = '{ not json'
    seen.files[`${SESSIONS}/foreign.json`] = JSON.stringify({ hello: 'world' })
    await spawn($, QUICK, 'Fix the typo in README.md')
    const text = await router($, '')
    expect(text).toContain('Helpers this session: 1 started')
    expect(text).not.toContain('Sessions')
  })
})

describe('/router-ask', () => {
  test('a takeover is recorded with its facts, and Haiku explains it from them', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Fix the flaky date parser test in src/utils/date.test.ts')
    await runHelper($, id, 'claude-haiku-5-5', { steps: 6, failedAfter: 4, failedMid: 3 })
    expect(seen.logs.some(l => l.includes('takes over · /router-ask explains'))).toBe(true)

    const moves = await router($, 'moves')
    expect(moves).toContain('this session: Haiku → Sonnet on "Fix the flaky date parser test')
    expect(moves).toContain('rule: stuck: `npm test fail` failed 3 times the same way')
    expect(moves).toContain('4 steps on Haiku before it handed over')
    expect(moves).toContain('3 actions that ran or changed something, 3 failed')
    expect(moves).toContain('failed 3 times in a row the same way: "error: build failed"')

    const answer = await $.command.run({ command: 'router-ask', args: 'was this really needed or just a lot of testing?', ...BY_HAND })
    expect(answer.text).toContain('Needed: `npm test fail` failed the same way 3 times')
    expect(answer.text).toContain("Haiku's reading of the one move the router recorded")
    expect(seen.explained).toHaveLength(1)
    expect(seen.explained[0]?.system).toContain('The number of steps never counts')
    expect(seen.explained[0]?.prompt).toContain('rule: stuck: `npm test fail` failed 3 times')
    expect(seen.explained[0]?.prompt).toContain('The person asks: was this really needed or just a lot of testing?')

    // /router ask works too, and the move is in the session's file for other sessions to ask about.
    expect(await router($, 'ask why Sonnet?')).toContain('Needed:')
    expect(seen.explained[1]?.prompt).toContain('The person asks: why Sonnet?')
    expect(JSON.parse(seen.files[`${SESSIONS}/session-1.json`] ?? '{}').moves[0]).toMatchObject({ kind: 'took-over', from: 'haiku', to: 'sonnet' })
  })

  test('with nothing moved up, it says so without asking Haiku', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Fix the typo in README.md')
    await runHelper($, id, 'claude-haiku-5-5', { steps: 40 })
    const answer = await $.command.run({ command: 'router-ask', args: 'why did it upgrade?', ...BY_HAND })
    expect(answer.text).toContain('Nothing has moved to a stronger model')
    expect(seen.explained).toHaveLength(0)
  })

  test('a move in another session from the last day is explained too, an older one is not', async ($, on) => {
    const seen = engine(on)
    await start($)
    const move = { kind: 'took-over', task: 'Chrome lookup', from: 'sonnet', to: 'opus', reason: 'stuck: 6 of its last 8 actions failed', evidence: ['last 8: ✗ `node probe.js`'] }
    otherSession(seen, 'session-other', { moves: [{ ...move, at: clock.now() - 120_000 }] })
    otherSession(seen, 'session-old', { folder: 'old', updatedAt: clock.now() - 3 * 86_400_000, moves: [{ ...move, task: 'Old thing', at: clock.now() - 3 * 86_400_000 }] })
    await $.command.run({ command: 'router-ask', args: '', ...BY_HAND })

    expect(seen.explained[0]?.prompt).toContain('another session (other-project): Sonnet → Opus on "Chrome lookup"')
    expect(seen.explained[0]?.prompt).not.toContain('Old thing')
    expect(seen.explained[0]?.prompt).toContain('was that really needed')
  })

  test('with /router rules it shows the facts instead of asking Haiku', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    await router($, 'rules')
    const id = await spawn($, QUICK, 'Fix the flaky date parser test in src/utils/date.test.ts')
    await runHelper($, id, 'claude-haiku-5-5', { steps: 6, failedAfter: 4, failedMid: 3 })
    const answer = await router($, 'ask why?')
    expect(answer).toContain('Haiku is off')
    expect(answer).toContain('rule: stuck:')
    expect(seen.explained).toHaveLength(0)
  })

  test('a lesson that starts a helper higher is recorded with the lesson', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Fix the flaky date parser test in src/utils/date.test.ts')
    await runHelper($, id, 'claude-haiku-5-5', { steps: 6, failedAfter: 4, failedMid: 3 })
    // Past the re-send window, so only the lesson lifts it.
    await clock.advance(2 * 60 * 60 * 1000)
    await spawn($, QUICK, 'The date parser test in src/utils/date.test.ts is flaky again')
    const moves = await router($, 'moves')
    expect(moves).toMatch(/this session: Haiku → Sonnet on "The date parser test .*" \(a helper started a tier up\)/)
    expect(moves).toContain('rule: a similar task needed Sonnet before')
    expect(moves).toContain('lesson: tasks like "Fix the flaky date parser test')
  })

  test('the suggestion has a Why? button that shows Haiku\'s answer under it', async ($, on) => {
    const seen = engine(on, SONNET)
    seen.explainReply = 'Doubtful: different errors each time, with edits working in between.'
    await start($)
    await leadTurn($, 'Fix the flaky integration tests', { calls: 8, failed: 6 })

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await ui.press({ key: 'router-why' })
    expect(await ui.find({ type: 'Text', text: /Doubtful: different errors each time/ })).toBeDefined()
    expect(seen.explained[0]?.prompt).toContain('your session\'s model looked stuck')
    expect(seen.explained[0]?.prompt).toContain('8 tool calls this turn')
    await ui.press({ key: 'router-dismiss' })
    expect(await ui.find({ type: 'Text', text: /Doubtful/ })).toBeUndefined()
    await ui.unmount()
  })
})

describe('Gemini helper (Antigravity CLI)', () => {
  /** Waits for the background check the session start began. */
  const checked = ($: Engine) => $.command.run({ command: 'router', args: 'gemini check', ...BY_HAND })

  test('picks Hydrogen for routine work and Neon for hard work, never Carbon while Neon is there', () => {
    const all = ['gemini-4-neon-high', 'gemini-4-neon-xhigh', 'gemini-4-carbon-high', 'gemini-4-hydrogen-low', 'gemini-4-hydrogen-high', 'gemini-4-hydrogen-xhigh']
    expect(pickGeminiModel('haiku', all)).toBe('gemini-4-hydrogen-low')
    expect(pickGeminiModel('sonnet', all)).toBe('gemini-4-hydrogen-high')
    expect(pickGeminiModel('opus', all)).toBe('gemini-4-neon-high')
    expect(pickGeminiModel('fable', all)).toBe('gemini-4-neon-xhigh')
    // A plan without Neon (Gemini's free tier) gets Hydrogen at its highest level for hard work.
    const free = ['gemini-4-hydrogen-low', 'gemini-4-hydrogen-high', 'gemini-4-hydrogen-xhigh']
    expect(pickGeminiModel('opus', free)).toBe('gemini-4-hydrogen-xhigh')
    expect(pickGeminiModel('opus', [])).toBeNull()
  })

  test('reads agy output', () => {
    expect(parseModels('Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-low\tClaude\ngemini-pro-orchestrator\tOrchestrator')).toEqual(['gemini-4-neon-high'])
    const run = parseAgyRun('{"conversation_id":"x","status":"SUCCESS","response":"done","usage":{"input_tokens":1000,"output_tokens":200,"thinking_tokens":50,"cache_read_tokens":300}}')
    expect(run).toEqual({ status: 'SUCCESS', tokensIn: 1000, tokensOut: 250, cached: 300 })
    expect(parseAgyRun('error: not signed in')).toBeNull()
    expect(installArgv('Darwin')?.join(' ')).toContain('https://antigravity.google/cli/install.sh')
    expect(installArgv('Windows_NT')?.join(' ')).toContain('install.ps1')
    expect(findAgyArgv('Windows_NT')[0]).toBe('powershell')
    expect(findAgyArgv('Darwin')[0]).toBe('/bin/sh')
  })

  test('when agy is installed, the lead is told about the Gemini helper', async ($, on) => {
    const seen = engine(on)
    await start($)
    await checked($)
    expect(await notesAt($, seen, 20_000)).not.toContain(GEMINI)
    const text = await notesAt($, seen, 150_000)
    expect(text).toContain(GEMINI)
    expect(text).toContain('Gemini 4 Neon (xhigh)')
    expect(text).toContain('spends none of their Claude usage')
  })

  test('a Gemini spawn runs on Haiku with the agy command, and the model follows how hard the task is', async ($, on) => {
    const seen = engine(on, OPUS, 'opus | hard concurrency bug')
    await start($)
    await checked($)
    await spawnAs($, OPUS, GEMINI, 'Find and fix the race condition in queue.ts')
    const spawned = lastSpawn(seen)
    expect(spawned?.model).toBe('haiku')
    expect(spawned?.prompt).toContain("'/home/test/.local/bin/agy' -p")
    expect(spawned?.prompt).toContain('--model gemini-4-neon-high')
    expect(spawned?.prompt).toContain('Find and fix the race condition in queue.ts')
    const brief = Object.entries(seen.files).find(([path]) => path.includes('/model-router/gemini/brief-'))
    expect(brief?.[1]).toBe('Find and fix the race condition in queue.ts')

    seen.reply = 'sonnet | small feature'
    await spawnAs($, OPUS, GEMINI, 'Add a --verbose flag to cli.ts')
    expect(lastSpawn(seen)?.prompt).toContain('--model gemini-4-hydrogen-high')
  })

  test("a Gemini run's tokens count as Claude usage not spent", async ($, on) => {
    const seen = engine(on, OPUS, 'sonnet | small feature')
    await start($)
    await checked($)
    const agentId = await spawnAs($, OPUS, GEMINI, 'Add a --verbose flag to cli.ts')
    seen.agyStdout = '{"conversation_id":"c","status":"SUCCESS","response":"ok","usage":{"input_tokens":100000,"output_tokens":10000,"thinking_tokens":0,"cache_read_tokens":0}}'
    await $.tool.call({ tool: 'Bash', command: 'agy -p ...', agentId } as Parameters<Engine['tool']['call']>[0])
    const status = await $.command.run({ command: 'router', args: 'gemini', ...BY_HAND })
    // 100K in and 10K out at Sonnet's $2/$10: $0.30.
    expect(status.text).toContain('1 Gemini run, about $0.30 of Claude usage not spent')
  })

  test('/router gemini off hides it from the lead and refuses a spawn', async ($, on) => {
    const seen = engine(on)
    await start($)
    await checked($)
    const off = await $.command.run({ command: 'router', args: 'gemini off', ...BY_HAND })
    expect(off.text).toContain('Gemini helper off')
    const briefed = await notesAt($, seen, 150_000)
    expect(briefed).toContain(WORKER)
    expect(briefed).not.toContain(GEMINI)
    const refused = await trySpawn($, OPUS, GEMINI, 'Add a flag')
    expect(refused.deny).toContain('/router gemini on')
  })

  test('first run without agy: the band offers Install, which runs the official installer and sets it up', async ($, on) => {
    const seen = engine(on)
    seen.agy = 'missing'
    await start($)
    await checked($)
    expect(await notesAt($, seen, 150_000)).not.toContain(GEMINI)
    expect((await trySpawn($, OPUS, GEMINI, 'Add a flag')).deny).toContain('not set up')

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: /need the Antigravity CLI/ })).toBeDefined()
    await ui.press({ key: 'router-gemini-install' })
    expect(seen.ran.some(argv => argv.join(' ').includes('curl -fsSL https://antigravity.google/cli/install.sh | bash'))).toBe(true)
    expect(seen.toasts.some(t => t.includes('Gemini helpers are ready'))).toBe(true)
    expect(await ui.find({ type: 'Text', text: /Antigravity CLI/ })).toBeUndefined()
  })

  test('installed but signed out: the band says to sign in; Not now hides it', async ($, on) => {
    const seen = engine(on)
    seen.agy = 'signed-out'
    await start($)
    await checked($)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: /run `agy` once in a terminal to sign in/ })).toBeDefined()
    await ui.press({ key: 'router-gemini-later' })
    expect(await ui.find({ type: 'Text', text: /sign in/ })).toBeUndefined()
  })

  test('the next session offers Gemini from its first prompt, from what the last check found', async ($, on) => {
    const seen = engine(on, OPUS, 'haiku | one-line edit', { gemini: { path: '/opt/agy', models: ['gemini-4-hydrogen-high'] } })
    seen.agy = 'slow'
    await start($)
    expect(await notesAt($, seen, 150_000)).toContain('Gemini 4 Hydrogen (high)')
  })
})

describe('Gemini runs in the claude-overlay', () => {
  const checked = ($: Engine) => $.command.run({ command: 'router', args: 'gemini check', ...BY_HAND })
  const OVERLAY = '/home/test/.claude/overlay'
  const AGENTS = `${OVERLAY}/agents/`
  const SUCCESS = '{"conversation_id":"c","status":"SUCCESS","response":"ok","usage":{"input_tokens":100000,"output_tokens":10000,"thinking_tokens":0,"cache_read_tokens":5000}}'
  /** The overlay is installed: its folder is there. */
  const withOverlay = (seen: Seen) => {
    seen.files[`${OVERLAY}/state.json`] = '{}'
  }
  const agentFiles = (seen: Seen) => Object.entries(seen.files).filter(([path]) => path.startsWith(AGENTS))
  const agentRecord = (seen: Seen) => JSON.parse(agentFiles(seen)[0]?.[1] ?? 'null') as Record<string, unknown> | null
  /** The brief file of the task, as the command the helper runs names it. */
  const briefOf = (seen: Seen, task: string) =>
    Object.entries(seen.files).find(([path, text]) => path.includes('/model-router/gemini/brief-') && text === task)?.[0] ?? ''
  const agyCall = ($: Engine, seen: Seen, agentId: string, task: string) =>
    $.tool.call({ tool: 'Bash', command: `agy -p "$(cat '${briefOf(seen, task)}')" --model x`, agentId } as Parameters<Engine['tool']['call']>[0])
  const endTurn = ($: Engine, agentId: string, answer: string, reason: 'answer' | 'aborted' | 'error' = 'answer') =>
    $.turn.complete({ turnId: `g-${agentId}`, agentId, answer, durationMs: 500, isAborted: reason === 'aborted', reason })

  test('a run with settings passes them to agy', () => {
    expect(agyCommand('/a/agy', 'gemini-4-hydrogen-high', '/b/brief.md', null, "/b/it's.json")).toBe(`'/a/agy' -p "$(cat '/b/brief.md')" --model gemini-4-hydrogen-high --settings '/b/it'\\''s.json' --output-format json --print-timeout 9m`)
  })

  test('run settings let Gemini write in the project and keep the person\'s rules', () => {
    const mine = JSON.stringify({ theme: 'dark', permissions: { allow: ['mcp(context7/*)'], deny: ['command(rm)'], ask: ['command(npm publish)'] } })
    const o = JSON.parse(agyRunSettings(mine, '/w/proj'))
    expect(o.theme).toBe('dark')
    expect(o.permissions.allow).toEqual(['mcp(context7/*)', 'write_file(/w/proj)', 'command(*)'])
    expect(o.permissions.deny).toEqual(['command(rm)', 'command(git push)', 'command(sudo)'])
    expect(o.permissions.ask).toEqual(['command(npm publish)'])
    // No file, or one that is not JSON: the run still gets its grants.
    for (const text of [null, '', 'not json', '[1]']) {
      const p = JSON.parse(agyRunSettings(text, 'C:\\Users\\o\\proj')).permissions
      expect(p.allow).toEqual(['write_file(C:\\Users\\o\\proj)', 'command(*)'])
      expect(p.deny).toEqual(['command(git push)', 'command(sudo)'])
    }
    // Already there: not added twice.
    const again = JSON.parse(agyRunSettings(agyRunSettings(null, '/w'), '/w')).permissions
    expect(again.allow).toEqual(['write_file(/w)', 'command(*)'])
  })

  test('the agy command streams through the filter only with a python3 and not on Windows', () => {
    expect(agyCommand('/a/agy', 'gemini-4-neon-high', '/b/brief.md')).toBe(`'/a/agy' -p "$(cat '/b/brief.md')" --model gemini-4-neon-high --output-format json --print-timeout 9m`)
    const live = agyCommand('/a/agy', 'gemini-4-neon-high', '/b/brief.md', { python: '/usr/bin/python3', script: "/p/it's/agy_stream.py", agentsFile: '/h/.claude/overlay/agents/gemini-x.json' })
    expect(live).toBe(
      `'/a/agy' -p "$(cat '/b/brief.md')" --model gemini-4-neon-high --output-format stream-json --print-timeout 9m | '/usr/bin/python3' '/p/it'\\''s/agy_stream.py' '/h/.claude/overlay/agents/gemini-x.json' '/b/brief.result.json'`,
    )
    expect(canStream('Darwin')).toBe(true)
    expect(canStream('Linux')).toBe(true)
    expect(canStream('Windows_NT')).toBe(false)
    // What the filter prints when agy stops without a result still reads as a run.
    expect(parseAgyRun('{"conversation_id": "", "status": "INCOMPLETE", "response": "half", "usage": {"input_tokens": 5, "output_tokens": 2, "thinking_tokens": 0, "cache_read_tokens": 1}}')).toEqual({
      status: 'INCOMPLETE',
      tokensIn: 5,
      tokensOut: 2,
      cached: 1,
    })
  })

  test('a spawn writes a working run file for its session, named after the helper, and the command keeps it live', async ($, on) => {
    const seen = engine(on, OPUS, 'opus | hard bug')
    seen.python = true
    withOverlay(seen)
    await start($)
    await checked($)
    const agentId = await spawnAs($, OPUS, GEMINI, 'Find and fix the race condition in queue.ts')
    const files = agentFiles(seen)
    expect(files.length).toBe(1)
    const [path] = files[0] ?? ['']
    const rec = agentRecord(seen)
    expect(rec).toMatchObject({
      api: 1,
      session_id: 'session-1',
      agent_id: agentId,
      name: 'Find and fix the race conditio',
      model: 'gemini-4-neon-high',
      model_label: 'Gemini 4 Neon (high)',
      provider: 'gemini',
      status: 'working',
      tokens: { input: 0, cache_read: 0, output: 0 },
    })
    expect(String(rec?.activity)).toContain('Starting Gemini 4 Neon')
    const prompt = lastSpawn(seen)?.prompt ?? ''
    expect(prompt).toContain('--output-format stream-json')
    expect(prompt).toContain("| '/usr/bin/python3' ")
    expect(prompt).toContain('/scripts/agy_stream.py')
    expect(prompt).toContain(`'${path}'`)
  })

  test('without a python3 the run still shows, without live steps; without the overlay nothing is written', async ($, on) => {
    const seen = engine(on, OPUS, 'sonnet | small feature')
    withOverlay(seen)
    await start($)
    await checked($)
    await spawnAs($, OPUS, GEMINI, 'Add a --verbose flag to cli.ts')
    expect(lastSpawn(seen)?.prompt).toContain('--output-format json --print-timeout 9m')
    expect(lastSpawn(seen)?.prompt).not.toContain('agy_stream.py')
    expect(agentRecord(seen)?.status).toBe('working')

    // The overlay is removed: its whole folder goes, including the cards written while it was there.
    for (const path of Object.keys(seen.files)) if (path.startsWith(OVERLAY)) delete seen.files[path]
    seen.python = true
    const ranBefore = seen.ran.length
    await spawnAs($, OPUS, GEMINI, 'Add a --quiet flag to cli.ts')
    expect(lastSpawn(seen)?.prompt).toContain('--output-format json --print-timeout 9m')
    expect(Object.keys(seen.files).some(path => path.startsWith(OVERLAY))).toBe(false)
    expect(seen.ran.slice(ranBefore).some(argv => argv.join(' ').includes('python3'))).toBe(false)
  })

  test('the run follows the helper: working while agy runs, its tokens after, done when the helper reports; totals and card', async ($, on) => {
    const seen = engine(on, OPUS, 'sonnet | small feature')
    withOverlay(seen)
    await start($)
    await checked($)
    const agentId = await spawnAs($, OPUS, GEMINI, 'Add a --verbose flag to cli.ts')
    seen.agyStdout = SUCCESS
    await agyCall($, seen, agentId, 'Add a --verbose flag to cli.ts')
    let rec = agentRecord(seen)
    expect(rec?.status).toBe('working')
    expect(rec?.tokens).toEqual({ input: 100000, cache_read: 5000, output: 10000 })
    expect(rec?.activity).toBe('Gemini finished: checking its work')
    // The helper's own checks are not agy runs.
    seen.agyStdout = ''
    await $.tool.call({ tool: 'Bash', command: 'git status --short', agentId } as Parameters<Engine['tool']['call']>[0])
    expect(agentRecord(seen)?.activity).toBe('Gemini finished: checking its work')

    await endTurn($, agentId, 'Gemini added the flag in cli.ts; npm test passes.')
    rec = agentRecord(seen)
    expect(rec?.status).toBe('done')
    expect(rec?.activity).toBe('Done: Gemini finished and the work was checked')

    const usage = readUsage(seen.files['/home/test/.claude/model-router/gemini/usage/session-1.json'] ?? '')
    const today = dayOf(clock.now())
    expect(usage?.days[today]).toMatchObject({ runs: 1, failed: 0, input: 100000, cache_read: 5000, output: 10000 })
    // 100K in, 5K cached and 10K out at Sonnet's $2/$0.1/$10: $0.3005.
    expect(Math.abs((usage?.days[today]?.saved_usd ?? 0) - 0.3005)).toBeLessThan(0.0001)
    const card = JSON.parse(seen.files[`${OVERLAY}/addons/gemini.json`] ?? 'null') as { title: string; lines: (string | { text: string })[]; description: string }
    expect(card.title).toBe('Gemini')
    const text = card.lines.map(l => (typeof l === 'string' ? l : l.text)).join('\n')
    expect(text).toContain('Today: 1 run · 115K tokens')
    expect(text).toContain('≈ $0.30 of Claude usage not spent today')
    expect(text).toContain('This session: 1 run')
    expect(text).toContain('not your Google plan quota %')
    expect(card.description).toContain('not a quota percentage')

    // Counted once: a report after the turn changes nothing.
    await $.agent.report({ agentId, subagentType: GEMINI, provider: { plugin: 'model-router', tier: 'user' }, status: 'completed', text: 'x' } as never)
    expect(readUsage(seen.files['/home/test/.claude/model-router/gemini/usage/session-1.json'] ?? '')?.days[today]?.runs).toBe(1)
  })

  test('a hand-back or a run without a result is failed; a stopped helper is stopped', async ($, on) => {
    const seen = engine(on, OPUS, 'sonnet | small feature')
    withOverlay(seen)
    await start($)
    await checked($)
    const first = await spawnAs($, OPUS, GEMINI, 'Add a --verbose flag to cli.ts')
    seen.agyStdout = SUCCESS
    await agyCall($, seen, first, 'Add a --verbose flag to cli.ts')
    await endTurn($, first, 'Tests fail after the change.\nHANDOFF: npm test fails in cli.test.ts')
    const recOf = (agentId: string) =>
      agentFiles(seen)
        .map(([, text]) => JSON.parse(text) as Record<string, unknown>)
        .find(r => r.agent_id === agentId)
    expect(recOf(first)).toMatchObject({ status: 'failed', activity: 'Handed back: npm test fails in cli.test.ts' })

    const second = await spawnAs($, OPUS, GEMINI, 'Add a --quiet flag to cli.ts')
    seen.agyStdout = 'error: not signed in'
    await agyCall($, seen, second, 'Add a --quiet flag to cli.ts')
    expect(recOf(second)?.activity).toBe('Gemini gave no result')
    await endTurn($, second, 'The command failed.')
    expect(recOf(second)?.status).toBe('failed')

    const third = await spawnAs($, OPUS, GEMINI, 'Add a --debug flag to cli.ts')
    await $.agent.report({ agentId: third, subagentType: GEMINI, provider: { plugin: 'model-router', tier: 'user' }, status: 'stopped', text: '' } as never)
    expect(recOf(third)?.status).toBe('stopped')

    const usage = readUsage(seen.files['/home/test/.claude/model-router/gemini/usage/session-1.json'] ?? '')
    expect(usage?.days[dayOf(clock.now())]).toMatchObject({ runs: 3, failed: 2 })
  })

  test('the card adds up every session, today and the last 30 days, and says nothing with no runs', () => {
    const now = new Date(2026, 11, 1, 15, 0).getTime()
    const run = { status: 'SUCCESS', tokensIn: 1000, tokensOut: 100, cached: 0 }
    let mine = addRun(null, 's1', dayOf(now), now, run, 0.5, false)
    mine = addRun(mine, 's1', dayOf(now), now, null, 0, true)
    const other = addRun(null, 's2', dayOf(now - 3 * 86_400_000), now, run, 1.25, false)
    const ancient = addRun(null, 's3', dayOf(now - 60 * 86_400_000), now, run, 9, false)
    expect(mine.days['2026-12-01']).toMatchObject({ runs: 2, failed: 1, input: 1000, output: 100 })
    expect(readUsage(JSON.stringify(mine))).toEqual(mine)
    expect(readUsage('{"half":')).toBeNull()
    const card = buildUsageCard([mine, other, ancient], 's1', now) as { lines: (string | { text: string })[] }
    const text = card.lines.map(l => (typeof l === 'string' ? l : l.text))
    expect(text[0]).toBe('Today: 2 runs (1 failed) · 1K tokens')
    expect(text[1]).toBe('≈ $0.50 of Claude usage not spent today')
    expect(text[2]).toBe('This session: 2 runs · 1K tokens · ≈ $0.50')
    expect(text[3]).toBe('Last 30 days: 3 runs · 2K tokens · ≈ $1.75')
    expect(text.every(t => t.length <= 80)).toBe(true)
    expect(buildUsageCard([], 's1', now)).toBeNull()
    expect(buildUsageCard([ancient], 's9', now)).toBeNull()
  })

  test('final status and line, from the run and how the helper ended', () => {
    const ok = { status: 'SUCCESS', tokensIn: 1, tokensOut: 1, cached: 0 }
    expect(finalStatus(ok, 'answer', 'All good.')).toBe('done')
    expect(finalStatus(ok, 'completed', 'All good.')).toBe('done')
    expect(finalStatus(ok, 'answer', 'Broke.\nHANDOFF: tests fail')).toBe('failed')
    expect(finalStatus({ ...ok, status: 'INCOMPLETE' }, 'answer', '')).toBe('failed')
    expect(finalStatus(null, 'answer', '')).toBe('failed')
    expect(finalStatus(ok, 'aborted', '')).toBe('stopped')
    expect(finalStatus(ok, 'error', '')).toBe('failed')
    expect(finalActivity('failed', { ...ok, status: 'INCOMPLETE' }, '')).toBe('Gemini ended: INCOMPLETE')
    expect(finalActivity('failed', ok, 'x')).toBe('The check after Gemini failed')
  })
})

type CallArgs = Parameters<Engine['tool']['call']>[0]

/** One failing build, by a helper (`agentId`) or the lead; resolves the context the model reads after it. */
async function failOnce($: Engine, agentId?: string): Promise<readonly string[]> {
  const ran = await $.tool.call({ tool: 'Bash', command: 'npm test fail', ...(agentId ? { agentId } : {}) } as CallArgs)
  return (ran as { context?: readonly string[] }).context ?? []
}

/** A call of the ask tool; resolves what the model reads. */
async function askTool($: Engine, input: Record<string, string>, agentId?: string): Promise<string> {
  const ran = await $.tool.call({ tool: ASK_TOOL, ...input, ...(agentId ? { agentId } : {}) } as CallArgs)
  return String((ran as { result?: unknown }).result ?? '')
}

async function helperStep($: Engine, turnId: string, index: number, model: string, agentId: string): Promise<void> {
  const stream = $.turn.step({ turnId, index, model, messageCount: 2, agentId })
  for await (const _ of stream) {
    // the stand-in yields no chunks
  }
  await stream.result
}

const HAIKU = 'claude-haiku-5-5'

describe('the advisor', () => {
  test('a helper asks with the ask tool: the lead model answers from its question and the notes, and the helper keeps the task', async ($, on) => {
    const seen = engine(on, OPUS, undefined, WITH_ADVISOR)
    const spawn = spawnFor(seen)
    await start($)
    expect(seen.tools).toContain('ask')

    const id = await spawn($, QUICK, 'Fix the date parser in src/date.ts so the test passes')
    await $.turn.start({ text: 'brief', turnId: 'h-ask', agentId: id })
    await failOnce($, id)
    const answer = await askTool($, { question: 'Is the timezone or the format wrong?', tried: 'ran npm test twice' }, id)

    expect(answer).toContain('Opus answers')
    expect(answer).toContain(seen.adviceReply)
    expect(seen.advised).toHaveLength(1)
    expect(seen.advised[0]?.model).toBe('opus')
    const prompt = seen.advised[0]?.prompt ?? ''
    expect(prompt).toContain('A Haiku helper asks:')
    expect(prompt).toContain('Question: Is the timezone or the format wrong?')
    expect(prompt).toContain('What it tried: ran npm test twice')
    expect(prompt).toContain('Fix the date parser in src/date.ts')
    expect(prompt).toContain('error: build failed')
    expect(prompt).toContain('Files it has open: src/date.ts')

    // The helper keeps its task, on its own model.
    await helperStep($, 'h-ask', 0, HAIKU, id)
    expect(seen.stepModels.at(-1)).toBe(HAIKU)
    expect(await router($, '')).toContain('1 question to a stronger model')
    const moves = await router($, 'moves')
    expect(moves).toContain('Haiku → Opus')
    expect(moves).toContain('rule: the Haiku helper asked: "Is the timezone or the format wrong?"')
    expect(moves).toContain(`advice: ${seen.adviceReply}`)
  })

  test('stuck the first time, the router asks before handing over; stuck again after the advice, the next tier takes over', async ($, on) => {
    const seen = engine(on, OPUS, undefined, WITH_ADVISOR)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Fix the flaky date parser test in src/date.ts')
    await $.turn.start({ text: 'brief', turnId: 'h-stuck', agentId: id })

    expect(await failOnce($, id)).toHaveLength(0)
    expect(await failOnce($, id)).toHaveLength(0)
    const context = await failOnce($, id)
    expect(context).toHaveLength(1)
    expect(context[0]).toContain('so it asked Opus before moving this to a stronger model')
    expect(context[0]).toContain(seen.adviceReply)
    expect(context[0]).toContain('If you are still stuck, a stronger model takes over.')
    expect(seen.advised[0]?.prompt).toContain('looks stuck, so the router asks for it')

    // A fresh chance on Haiku: no takeover.
    await helperStep($, 'h-stuck', 0, HAIKU, id)
    expect(seen.stepModels.at(-1)).toBe(HAIKU)

    // Stuck again: no second question, and Sonnet takes over.
    for (let i = 0; i < 3; i += 1) expect(await failOnce($, id)).toHaveLength(0)
    expect(seen.advised).toHaveLength(1)
    await helperStep($, 'h-stuck', 1, HAIKU, id)
    expect(seen.stepModels.at(-1)).toBe('sonnet')
    expect(seen.logs.some(l => l.includes("still after Opus's advice), so Sonnet takes over"))).toBe(true)

    const moves = await router($, 'moves')
    expect(moves).toMatch(/1\. .*Haiku → Sonnet .*\(a stuck helper handed over mid-run\)/)
    expect(moves).toContain("the router asked Opus first, when `npm test fail` failed 3 times the same way")
    expect(moves).toMatch(/2\. .*Haiku → Opus .*\(a stronger model was asked for a decision; the work stayed on the cheaper model\)/)
  })

  test('at most two questions a run; off, or nothing above, the tool says so', async ($, on) => {
    const seen = engine(on, OPUS, undefined, WITH_ADVISOR)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, WORKER, 'Add a retry to the uploader in src/upload.ts')
    await $.turn.start({ text: 'brief', turnId: 'h-limit', agentId: id })

    expect(await askTool($, { question: 'Backoff or a fixed delay?' }, id)).toContain('Opus answers')
    expect(await askTool($, { question: 'Retry on 4xx too?' }, id)).toContain('Opus answers')
    expect(await askTool($, { question: 'And the timeout?' }, id)).toContain('You have asked 2 times on this task, the limit')
    expect(await askTool($, { tried: 'no question' }, id)).toContain('Put the decision or problem in "question"')
    expect(seen.advised).toHaveLength(2)

    // The Opus lead has nothing above it unless the expert tier allows Fable.
    await leadTurn($, 'Refactor the queue', { calls: 0 })
    await $.turn.start({ text: 'Refactor the queue', turnId: 'lead-ask' })
    expect(await askTool($, { question: 'Which queue design?' })).toContain(
      'You run on Opus, the strongest model the router may ask (/router up fable lets it ask Fable)',
    )

    await router($, 'advisor off')
    const other = await spawn($, QUICK, 'Fix the typo in README.md line 3')
    expect(await askTool($, { question: 'Which spelling?' }, other)).toContain('The advisor is off')
    expect(seen.advised).toHaveLength(2)
    expect(await router($, 'status')).toContain('advisor: off')
  })

  test('a Sonnet lead stuck once asks Opus instead of being told to switch; stuck again after it, the suggestion comes', async ($, on) => {
    const seen = engine(on, SONNET, undefined, WITH_ADVISOR)
    await start($)
    await leadTurn($, 'Fix the race in the cache', { calls: 6, failed: 3 })

    expect(seen.advised).toHaveLength(1)
    expect(seen.advised[0]?.model).toBe('opus')
    expect(seen.advised[0]?.prompt).toContain('The lead (Sonnet) looks stuck')
    expect(seen.toasts).toHaveLength(0)

    // Stuck again after the advice: plainly stuck, so the suggestion shows.
    await leadTurn($, 'Fix the stale reads in the cache', { calls: 8, failed: 6 })
    expect(seen.advised).toHaveLength(2)
    expect(seen.toasts.some(t => t.includes('Sonnet looks stuck'))).toBe(true)
    expect(seen.logs.some(l => l.includes("even after Opus's advice"))).toBe(true)
  })

  test('the suggestion offers to ask first; the answer goes to the lead and the suggestion goes away', async ($, on) => {
    const seen = engine(on, SONNET, undefined, WITH_ADVISOR)
    await start($)
    await leadTurn($, 'Fix the login redirect loop')
    await leadTurn($, "it's still broken")
    await leadTurn($, 'still not working, same error')
    expect(seen.toasts.some(t => t.includes('A stronger model is suggested'))).toBe(true)

    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    await ui.press({ key: 'router-ask-first' })
    expect(seen.advised).toHaveLength(1)
    expect(seen.advised[0]?.prompt).toContain('Fix the login redirect loop')
    expect(seen.prompts).toHaveLength(1)
    expect(seen.prompts[0]).toContain("Opus's advice on \"Fix the login redirect loop\"")
    expect(seen.prompts[0]).toContain(seen.adviceReply)
    expect(await ui.find({ type: 'Text', text: /looks stuck/ })).toBeUndefined()
    await ui.unmount()

    // The advice turn goes on with the same task and is no retry.
    const next = await leadTurn($, seen.prompts[0] ?? '', { calls: 1 })
    expect(next).toBeDefined()
    expect((await router($, 'moves')).includes('the person asked Opus from the suggestion')).toBe(true)
  })

  test('an Opus lead gets no ask-first button and no ask paragraph; a Sonnet lead gets both', async ($, on) => {
    const seen = engine(on, SONNET, undefined, WITH_ADVISOR)
    await start($)
    const text = await notesAt($, seen, 5_000)
    expect(text).toContain(`call ${ASK_TOOL} first: Opus answers`)
    expect(text).toContain('after a real attempt and a question to Opus')

    seen.lead = OPUS
    const opus = await notesAt($, seen, 5_000)
    expect(opus).toContain('Stronger model suggested')
    expect(opus).not.toContain(`call ${ASK_TOOL} first`)
  })

  test('pieces: whom each model asks, and the failures it reads', () => {
    expect(advisorTier('haiku', 'opus', null)).toBe('opus')
    expect(advisorTier('sonnet', 'opus', null)).toBe('opus')
    expect(advisorTier('haiku', 'sonnet', null)).toBe('sonnet')
    expect(advisorTier('sonnet', 'sonnet', null)).toBe('opus')
    expect(advisorTier('opus', 'opus', null)).toBeNull()
    expect(advisorTier('opus', 'opus', 'fable')).toBe('fable')
    expect(advisorTier('haiku', 'fable', null)).toBe('fable')
    expect(advisorTier('fable', 'fable', null)).toBeNull()

    const log = newActionLog()
    const failed = actionOf(
      { tool: 'Bash', command: 'npm test' },
      { isError: true, text: 'FAIL src/date.test.ts\nExpected 10:05, got 10:00' },
    )
    if (failed) noteAction(log, failed)
    expect(failuresOf(log, 2)).toEqual(['--- `npm test` ---\nFAIL src/date.test.ts\nExpected 10:05, got 10:00'])
    expect(actionOf({ tool: ASK_TOOL, question: 'q' }, { result: 'a' })).toBeNull()
  })
})

describe('routing by strength', () => {
  const checked = ($: Engine) => $.command.run({ command: 'router', args: 'gemini check', ...BY_HAND })
  const ALL = [
    'gemini-4-neon-medium',
    'gemini-4-neon-high',
    'gemini-4-neon-xhigh',
    'gemini-4-carbon-high',
    'gemini-4-hydrogen-low',
    'gemini-4-hydrogen-medium',
    'gemini-4-hydrogen-high',
    'gemini-4-hydrogen-xhigh',
    'claude-opus-5-5-high',
    'claude-sonnet-5-5-medium',
    'claude-sonnet-5-5-high',
  ]
  const endTurn = ($: Engine, agentId: string, answer: string) =>
    $.turn.complete({ turnId: `r-${agentId}`, agentId, answer, durationMs: 500, isAborted: false, reason: 'answer' })
  const SUCCESS = '{"conversation_id":"c","status":"SUCCESS","response":"ok","usage":{"input_tokens":1000,"output_tokens":500,"thinking_tokens":0,"cache_read_tokens":0}}'
  const agyRan = ($: Engine, agentId: string) =>
    $.tool.call({ tool: 'Bash', command: 'agy -p ...', agentId } as Parameters<Engine['tool']['call']>[0])

  test('the classifier names a kind; an older reply without one still parses', () => {
    expect(parseVerdict('opus | ui | landing page redesign')).toEqual({ tier: 'opus', kind: 'ui', reason: 'landing page redesign' })
    expect(parseVerdict('sonnet | small feature')).toEqual({ tier: 'sonnet', reason: 'small feature' })
    expect(parseVerdict('haiku|mechanical|typo')).toEqual({ tier: 'haiku', kind: 'mechanical', reason: 'typo' })
    expect(kindByRules('Restyle the settings screen in SwiftUI')).toBe('ui')
    expect(kindByRules('Add the new keys to the nested YAML config')).toBe('structured')
    expect(kindByRules('Add a --verbose flag')).toBe('feature')
    expect(classifyByRules('Fix the typo in README')?.kind).toBe('mechanical')
  })

  test('the sheet picks by kind from the evidence: hard UI work to Claude Opus on the Google plan, huge inputs to Neon', () => {
    expect(pickAgyModel('opus', 'ui', ALL)?.model).toBe('claude-opus-5-5-high')
    expect(pickAgyModel('sonnet', 'ui', ALL)?.model).toBe('gemini-4-neon-medium')
    expect(pickAgyModel('opus', 'long', ALL)?.model).toBe('gemini-4-neon-high')
    expect(pickAgyModel('opus', 'research', ALL)?.model).toBe('gemini-4-neon-high')
    expect(pickAgyModel('sonnet', 'refactor', ALL)?.model).toBe('claude-sonnet-5-5-high')
    // Without agy's Claude models, the Gemini pick for the kind.
    expect(pickAgyModel('opus', 'ui', ALL.filter(m => m.startsWith('gemini')))?.model).toBe('gemini-4-neon-high')
    // Kinds without evidence of a difference follow how hard the task is.
    expect(pickAgyModel('opus', 'structured', ALL)?.model).toBe('gemini-4-neon-high')
    expect(pickAgyModel('sonnet', 'script', ALL)?.model).toBe('gemini-4-hydrogen-high')
    expect(pickAgyModel('opus', null, ALL)?.model).toBe('gemini-4-neon-high')
    expect(pickAgyModel('opus', 'ui', [])).toBeNull()
  })

  test('critical work goes to the strongest model for its kind, at least the hard-work level', () => {
    expect(pickAgyModel('sonnet', 'feature', ALL)?.model).toBe('gemini-4-hydrogen-high')
    const critical = pickAgyModel('sonnet', 'feature', ALL, { critical: true })
    expect(critical?.model).toBe('gemini-4-neon-high')
    expect(critical?.why).toContain('critical')
    expect(pickAgyModel('haiku', 'ui', ALL, { critical: true })?.model).toBe('claude-opus-5-5-high')
    // The hardest stays the hardest.
    expect(pickAgyModel('fable', 'long', ALL, { critical: true })?.model).toBe('gemini-4-neon-xhigh')
    expect(parseVerdict('sonnet | feature | critical | payment webhook')).toEqual({ tier: 'sonnet', kind: 'feature', critical: true, reason: 'payment webhook' })
    expect(parseVerdict('sonnet | feature | normal | add a flag')).toEqual({ tier: 'sonnet', kind: 'feature', critical: false, reason: 'add a flag' })
    expect(isCriticalByRules('Fix the refund amount in the Stripe payment webhook')).toBe(true)
    expect(isCriticalByRules('Add a --verbose flag to cli.ts')).toBe(false)
  })

  test('a model that failed at a similar task is passed over for one about as strong, never a weaker one', () => {
    const task = 'Redesign the onboarding screen layout with a hero card and gradient buttons'
    const lessons = addRouteLesson([], task, 'ui', 'claude-opus-5-5', 'Handed back: layout broke', 1000)
    const pick = pickAgyModel('opus', 'ui', ALL, { lessons, task: 'Redesign the onboarding screen layout with gradient buttons' })
    expect(pick?.model).toBe('gemini-4-neon-high')
    expect(pick?.avoided).toEqual(['claude-opus-5-5'])
    expect(pick?.why).toContain('Claude Opus 5.5 failed at a similar task')
    // A different kind of task, or an unrelated brief, is not affected.
    expect(pickAgyModel('opus', 'debug', ALL, { lessons, task })?.model).toBe('claude-opus-5-5-high')
    expect(pickAgyModel('opus', 'ui', ALL, { lessons, task: 'Write the pricing table component tests' })?.model).toBe('claude-opus-5-5-high')
    // Neon failing at research moves to Carbon, not down to Hydrogen.
    const n = addRouteLesson([], 'Research the GDPR rules for storing analytics events', 'research', 'gemini-4-neon', 'failed', 1000)
    expect(pickAgyModel('opus', 'research', ALL, { lessons: n, task: 'Research the GDPR rules for storing analytics events' })?.model).toBe('gemini-4-carbon-high')
    // Hydrogen failing at routine UI work moves to Sonnet, as strong or stronger.
    const h = addRouteLesson([], task, 'ui', 'gemini-4-hydrogen', 'failed', 1000)
    expect(pickAgyModel('sonnet', 'ui', ALL.filter(m => m !== 'gemini-4-neon-medium'), { lessons: h, task })?.model).toBe('claude-sonnet-5-5-high')
  })

  test('with the Google plan out, the best fitting Claude helper: the Claude model in the kind\'s row, else by difficulty', () => {
    expect(bestClaudeTier('opus', 'ui', false, 'opus')).toBe('opus')
    expect(bestClaudeTier('sonnet', 'ui', false, 'opus')).toBe('sonnet')
    expect(bestClaudeTier('sonnet', 'refactor', false, 'opus')).toBe('sonnet')
    expect(bestClaudeTier('opus', 'long', false, 'opus')).toBe('opus')
    expect(bestClaudeTier('haiku', 'mechanical', false, 'opus')).toBe('haiku')
    expect(bestClaudeTier('sonnet', 'feature', false, 'opus')).toBe('sonnet')
    // Critical work: the strongest the lead allows. Never above the lead.
    expect(bestClaudeTier('sonnet', 'feature', true, 'opus')).toBe('opus')
    expect(bestClaudeTier('fable', 'debug', false, 'opus')).toBe('opus')
    expect(bestClaudeTier('opus', 'ui', false, 'sonnet')).toBe('sonnet')
    // The quota is one pool: one record for the whole plan, and older per-model records read as one.
    const ex = markGoogle(NOT_EXHAUSTED, 5 * 3_600_000)
    expect(isGoogleOut(ex, 3_600_000)).toBe(true)
    expect(isGoogleOut(ex, 6 * 3_600_000)).toBe(false)
    expect(readExhausted({ google: { 'gemini-4-neon': 7, 'gemini-4-hydrogen': 9 }, claude: {} }).google).toBe(9)
    expect(isQuotaText('Error: RESOURCE_EXHAUSTED: quota exceeded for gemini-4-neon')).toBe(true)
    expect(isQuotaText("You've hit your usage limit · resets in 2h")).toBe(true)
    expect(isQuotaText('Added a rate limiter middleware to the API')).toBe(false)
    expect(outUntil('quota exceeded, retry after 90s', 0)).toBe(90_000)
    expect(outUntil('usage limit reached, resets in 2 hours', 0)).toBe(7_200_000)
    expect(outUntil('quota exceeded', 0)).toBe(3_600_000)
  })

  test('lessons per model: a repeat adds a hit, clean runs drop it, unconfirmed ones expire', () => {
    const task = 'Restyle the settings screen with the new theme colors'
    let lessons = addRouteLesson([], task, 'ui', 'gemini-4-hydrogen', 'failed', 1000)
    lessons = addRouteLesson(lessons, task, 'ui', 'gemini-4-hydrogen', 'failed again', 2000)
    expect(lessons).toHaveLength(1)
    expect(lessons[0]?.hits).toBe(2)
    for (let i = 0; i < 2; i += 1) lessons = noteRouteSuccess(lessons, task, 'ui', 'gemini-4-hydrogen')
    expect(lessons).toHaveLength(1)
    lessons = noteRouteSuccess(lessons, task, 'ui', 'gemini-4-hydrogen')
    expect(lessons).toHaveLength(0)
    const once = addRouteLesson([], task, 'ui', 'gemini-4-hydrogen', 'failed', 0)
    expect(addRouteLesson(once, 'Write a bash backup script', 'script', 'gemini-4-hydrogen', 'x', 31 * 86_400_000)).toHaveLength(1)
  })

  test('the usage record splits runs between the plans; the nudge comes only when Gemini is barely used', () => {
    const day = 86_400_000
    const now = 40 * day
    let ledger = EMPTY_LEDGER
    for (let i = 0; i < 9; i += 1) ledger = addToLedger(ledger, now - (i % 3) * day, 'claude:sonnet', 'feature', true, 1000)
    ledger = addToLedger(ledger, now, 'agy:gemini-4-hydrogen', 'script', true, 500)
    expect(googleShare(ledger, now)).toEqual({ share: 0.1, runs: 10 })
    expect(nudgeText(ledger, now)).toContain('only 10% of 10 helper runs')
    // Balanced enough, or too little to go on: no nudge.
    for (let i = 0; i < 4; i += 1) ledger = addToLedger(ledger, now, 'agy:gemini-4-neon', 'ui', true, 500)
    expect(nudgeText(ledger, now)).toBeNull()
    expect(nudgeText(addToLedger(EMPTY_LEDGER, now, 'claude:sonnet', 'feature', true, 0), now)).toBeNull()
    // Days older than 30 are dropped.
    const old = addToLedger(EMPTY_LEDGER, 0, 'claude:opus', 'debug', false, 0)
    expect(Object.keys(addToLedger(old, now, 'claude:haiku', 'mechanical', true, 0).days)).toEqual(['1970-02-10'])
    const text = usageText(ledger, now, [])
    expect(text).toContain('Last 7 days: Google plan 36% · Claude 64% of 14 runs')
    expect(text).toContain('Claude Sonnet helper')
    expect(text).toContain('Gemini 4 Neon (Google plan)')
  })

  test('agy lists Claude models and MCP servers; labels name the plan', () => {
    const listed = 'Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\nclaude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)\ngemini-pro-orchestrator\tOrchestrator\n'
    expect(parseModels(listed)).toEqual(['gemini-4-neon-high'])
    expect(parseAgyClaude(listed)).toEqual(['claude-opus-5-5-high', 'claude-sonnet-5-5-low'])
    expect(labelOf('claude-opus-5-5-high')).toBe('Claude Opus 5.5 (high, Google plan)')
    expect(parseMcpList('No MCP servers configured.\n')).toEqual([])
    expect(parseMcpList('playwright: npx @playwright/mcp@latest (stdio) - enabled\ngithub: https://api.githubcopilot.com/mcp/ (http)\n')).toEqual([
      'playwright',
      'github',
    ])
    expect(strengthsText(ALL)).toContain('visual and UI design: Claude Opus 5.5')
    expect(strengthsText(ALL)).toContain('reading very large codebases or files: Gemini 4 Neon')
    expect(strengthsText(ALL)).not.toContain('structured')
    expect(strengthsText(ALL)).toContain('Critical work')
  })

  test('a spawn picks by kind, runs Claude Opus through agy for hard UI work, and the lead hears the strengths', async ($, on) => {
    const seen = engine(on, OPUS, 'opus | ui | normal | landing page redesign')
    seen.mcpList = 'playwright: npx @playwright/mcp@latest (stdio)\n'
    await start($)
    await checked($)
    await spawnAs($, OPUS, GEMINI, 'Design the landing page hero section')
    expect(lastSpawn(seen)?.prompt).toContain('--model claude-opus-5-5-high')
    expect(seen.logs.some(l => l.includes('ui, strongest for visual and UI design'))).toBe(true)
    seen.reply = 'opus | long | normal | whole repo audit'
    await spawnAs($, OPUS, GEMINI, 'Read the whole repo and list every place the config is parsed')
    expect(lastSpawn(seen)?.prompt).toContain('--model gemini-4-neon-high')
    const text = await notesAt($, seen, 150_000)
    expect(text).toContain('Claude Opus 5.5 on the same Google plan')
    expect(text).toContain('these MCP servers: playwright')
    expect(text).toContain('fetch it yourself first')
    expect(text).toContain('visual and UI design: Claude Opus 5.5')
    expect(text).toContain('Critical work')
  })

  test('a failed Antigravity run teaches a lesson for that model; the same kind of task then goes elsewhere', async ($, on) => {
    const seen = engine(on, OPUS, 'sonnet | ui | normal | screen redesign')
    seen.agy = 'neon-less'
    await start($)
    await checked($)
    const task = 'Redesign the onboarding screen layout with a hero card'
    const first = await spawnAs($, OPUS, GEMINI, task)
    expect(lastSpawn(seen)?.prompt).toContain('--model gemini-4-hydrogen-high')
    seen.agyStdout = SUCCESS
    await agyRan($, first)
    await endTurn($, first, 'Gemini changed onboarding.tsx but the build fails.\nHANDOFF: build fails after the layout change')
    await spawnAs($, OPUS, GEMINI, 'Redesign the onboarding screen layout with a hero card and a footer')
    // Hydrogen is out for this kind of task; Claude Opus on the Google plan is the strongest left.
    expect(lastSpawn(seen)?.prompt).toContain('--model claude-opus-5-5-high')
    const usage = await $.command.run({ command: 'router', args: 'usage', ...BY_HAND })
    expect(usage.text).toContain('Gemini 4 Hydrogen (Google plan)')
    expect(usage.text).toContain('0% ok')
    expect(usage.text).toContain('Gemini 4 Hydrogen failed at visual and UI design')
  })

  const TASK = 'Redesign the onboarding screen layout with a hero card'
  const failedRun = (error: string) =>
    JSON.stringify({ conversation_id: 'c', status: 'ERROR', response: 'half done', error, usage: { input_tokens: 10, output_tokens: 2 } })
  /** The model the next run of TASK gets after a first one that printed `stdout` and ended with `answer`. */
  const nextModel = async ($: Engine, on: On, stdout: string, answer: string, stored: Record<string, unknown> = {}) => {
    const seen = engine(on, OPUS, 'sonnet | ui | normal | screen redesign', stored)
    seen.agy = 'neon-less'
    await start($)
    await checked($)
    if (answer) {
      const first = await spawnAs($, OPUS, GEMINI, TASK)
      seen.agyStdout = stdout
      await agyRan($, first)
      await endTurn($, first, answer)
    }
    await spawnAs($, OPUS, GEMINI, `${TASK} and a footer`)
    return /--model (\S+)/.exec(lastSpawn(seen)?.prompt ?? '')?.[1]
  }

  test('"HANDOFF: none needed" is not a hand-back, so it teaches nothing against the model', async ($, on) => {
    const seen = engine(on, OPUS, 'sonnet | ui | normal | screen redesign')
    await start($)
    await checked($)
    const first = await spawnAs($, OPUS, GEMINI, TASK)
    seen.agyStdout = SUCCESS
    await agyRan($, first)
    await endTurn($, first, 'All tests pass.\nHANDOFF: none needed; the run succeeded and the check passes')
    const usage = await $.command.run({ command: 'router', args: 'usage', ...BY_HAND })
    expect(usage.text).toContain('100% ok')
    expect(usage.text).not.toContain('failed at')
  })

  test('a run cut off by the clock teaches nothing against the model', async ($, on) => {
    const cut = failedRun('print timeout after 9m0s with the turn still in progress; the response is partial')
    expect(await nextModel($, on, cut, 'Half is committed.\nHANDOFF: Gemini hit the 9-minute print timeout')).toBe('gemini-4-hydrogen-high')
  })

  test('a run stopped by a Google limit teaches nothing against the model', async ($, on) => {
    const out = failedRun('Individual quota reached. Please upgrade your subscription. Resets in 2h1m4s')
    expect(await nextModel($, on, out, 'HANDOFF: nothing was changed')).toBe('gemini-4-hydrogen-high')
  })

  test('a run that never gave a result teaches nothing against the model', async ($, on) => {
    expect(await nextModel($, on, 'error: not signed in', 'The command failed.\nHANDOFF: agy is not signed in')).toBe('gemini-4-hydrogen-high')
  })

  test('lessons an older version learned from such runs no longer count, a real failure still does', async ($, on) => {
    const lesson = (why: string) => ({ text: TASK, words: ['redesign', 'onboarding', 'screen', 'layout', 'hero', 'card'], kind: 'ui', family: 'gemini-4-hydrogen', why, hits: 3, cleanRuns: 0, at: clock.now() })
    expect(await nextModel($, on, '', '', { routeLessons: [lesson('Gemini gave no result')] })).toBe('gemini-4-hydrogen-high')
    for (const why of [
      'Handed back: none needed; the run succeeded and the check pa…',
      'Handed back: Gemini ended with status ERROR (print_timeout) …',
      'Handed back: Gemini timed out with status ERROR; piece 1 is …',
      'Handed back: the agy run was moved to the background (task b…',
      'Handed back: the Gemini run has not finished yet (no output …',
      'Handed back: Gemini quota exhausted (RESOURCE_EXHAUSTED, res…',
    ]) expect([why, isFairLesson({ why })]).toEqual([why, false])
    for (const why of ['the lead sent it again', 'Handed back: none of the tests pass', 'Handed back: the combined pytest check fails with 3 existing…'])
      expect([why, isFairLesson({ why })]).toEqual([why, true])
  })

  test('a real failure an older version learned still counts', async ($, on) => {
    const lesson = { text: TASK, words: ['redesign', 'onboarding', 'screen', 'layout', 'hero', 'card'], kind: 'ui', family: 'gemini-4-hydrogen', why: 'Handed back: build fails after the layout change', hits: 1, cleanRuns: 0, at: clock.now() }
    expect(await nextModel($, on, '', '', { routeLessons: [lesson] })).toBe('claude-opus-5-5-high')
  })

  test('the limit on Claude models at Google passes those over until it resets, and leaves Gemini alone', async ($, on) => {
    const seen = engine(on, OPUS, 'opus | refactor | normal | split a module')
    await start($)
    await checked($)
    const first = await spawnAs($, OPUS, GEMINI, 'Split the config module into three files')
    expect(lastSpawn(seen)?.prompt).toContain('--model claude-opus-5-5-high')
    seen.agyStdout = failedRun('Third-party quota reached. Please switch to Gemini models. Resets in 21h52m4s')
    await agyRan($, first)
    await endTurn($, first, 'HANDOFF: the limit was reached')
    await spawnAs($, OPUS, GEMINI, 'Move the date helpers of the calendar into one shared package')
    expect(lastSpawn(seen)?.prompt).toContain('--model gemini-4-neon-high')
  })

  test('a reset time in several parts is read whole; words like "none needed" are told from a real hand-back', () => {
    expect(outUntil('Resets in 21h52m4s', 0)).toBe(((21 * 60 + 52) * 60 + 4) * 1000)
    expect(outUntil('resets in 2h', 0)).toBe(2 * 3_600_000)
    expect(outUntil('try again in 5 minutes', 0)).toBe(5 * 60_000)
    expect(outUntil('quota reached', 0)).toBe(3_600_000)
    expect(handoffOf('Done.\nHANDOFF: none needed; it passed')).toBeNull()
    expect(handoffOf('Done.\nHANDOFF: N/A')).toBeNull()
    expect(handoffOf('HANDOFF: none of the tests pass')).toBe('none of the tests pass')
    expect(handoffOf('HANDOFF: nothing was changed')).toBe('nothing was changed')
  })

  test('a run that goes on in the background is judged when it is over, not before', async ($, on) => {
    const seen = engine(on, OPUS, 'sonnet | ui | normal | screen redesign')
    seen.agy = 'neon-less'
    await start($)
    await checked($)
    const first = await spawnAs($, OPUS, GEMINI, TASK)
    const [briefPath] = Object.keys(seen.files).filter(path => /\/brief-[^/]+\.md$/.test(path))
    seen.agyStdout = ''
    await $.tool.call({ tool: 'Bash', command: `agy -p "$(cat '${briefPath}')" --model x`, agentId: first } as Parameters<Engine['tool']['call']>[0])
    await endTurn($, first, 'Gemini is still running in the background.')
    const during = await $.command.run({ command: 'router', args: 'usage', ...BY_HAND })
    expect(during.text).not.toContain('0% ok')
    expect(during.text).not.toContain('failed at')
    // The command wrote its result beside the brief when it ended.
    seen.files[(briefPath ?? '').replace(/\.md$/, '.result.json')] = SUCCESS
    await endTurn($, first, 'Gemini redesigned the screen; the tests pass.')
    const after = await $.command.run({ command: 'router', args: 'usage', ...BY_HAND })
    expect(after.text).toContain('100% ok')
  })

  test('Claude helper runs go into the usage record too', async ($, on) => {
    engine(on, OPUS)
    await start($)
    const agentId = await spawnAs($, OPUS, WORKER, 'Add a --verbose flag to cli.ts')
    await endTurn($, agentId, 'Added the flag; tests pass.')
    const usage = await $.command.run({ command: 'router', args: 'usage', ...BY_HAND })
    expect(usage.text).toContain('Claude Sonnet helper')
    expect(usage.text).toContain('100% ok')
    expect(usage.text).toContain('feature 1')
  })
})

describe('importance and running out', () => {
  const checked = ($: Engine) => $.command.run({ command: 'router', args: 'gemini check', ...BY_HAND })
  const endTurn = ($: Engine, agentId: string, answer: string, reason: 'answer' | 'error' = 'answer') =>
    $.turn.complete({ turnId: `o-${agentId}`, agentId, answer, durationMs: 500, isAborted: false, reason })
  const agyRan = ($: Engine, agentId: string) =>
    $.tool.call({ tool: 'Bash', command: 'agy -p ...', agentId } as Parameters<Engine['tool']['call']>[0])
  const briefs = (seen: Seen) => Object.entries(seen.files).filter(([path]) => /\/brief-[^/]+\.md$/.test(path))
  const HOUR = 3_600_000

  test('critical work sent to a cheaper Claude helper goes to the strongest model instead', async ($, on) => {
    const seen = engine(on, OPUS)
    await start($)
    await spawnAs($, OPUS, WORKER, 'Fix the refund amount in the Stripe payment webhook handler')
    expect(lastSpawn(seen)?.model).toBe('opus')
    await spawnAs($, OPUS, WORKER, 'Add a --verbose flag to cli.ts')
    expect(lastSpawn(seen)?.model).toBe(undefined)
    // A quick fix is fully specified: never lifted.
    await spawnAs($, OPUS, QUICK, 'Fix the typo in the payment page title')
    expect(lastSpawn(seen)?.model).toBe(undefined)
  })

  test('the Google quota running out mid-run: no lesson, the changes stay, and the next spawn continues on Claude', async ($, on) => {
    const seen = engine(on, OPUS, 'opus | long | normal | whole repo audit')
    await start($)
    await checked($)
    const task = 'Read the whole repo and rename every config loader to loadConfig'
    const first = await spawnAs($, OPUS, GEMINI, task)
    expect(lastSpawn(seen)?.prompt).toContain('--model gemini-4-neon-high')
    seen.agyStdout =
      '{"conversation_id":"conv-9","status":"ERROR","response":"RESOURCE_EXHAUSTED: quota exceeded for gemini-4-neon, resets in 3h. Renamed 4 of 9 loaders so far.","usage":{"input_tokens":1000,"output_tokens":100,"thinking_tokens":0,"cache_read_tokens":0}}'
    await agyRan($, first)
    expect(Object.keys(seen.files).some(path => path.endsWith('.result.json'))).toBe(true)
    await endTurn($, first, "HANDOFF: the Google plan's quota ran out mid-run; Gemini's partial changes are kept in the working tree.")
    expect(seen.logs.some(l => l.includes("The Google plan's quota ran out mid-run (Gemini 4 Neon (high))"))).toBe(true)

    await spawnAs($, OPUS, GEMINI, task)
    const next = lastSpawn(seen)
    expect(next?.subagentType).toBe(WORKER)
    expect(next?.model).toBe('opus')
    expect(next?.prompt.startsWith('Continue this task: Gemini')).toBe(true)
    expect(next?.prompt).toContain('Renamed 4 of 9 loaders so far')
    expect(next?.prompt).toContain(task)
    expect(seen.logs.some(l => l.includes("runs on Claude Opus instead: the Google plan's quota is out (long)"))).toBe(true)
    const usage = await $.command.run({ command: 'router', args: 'usage', ...BY_HAND })
    expect(usage.text).not.toContain('failed at')
  })

  test('the Google plan out before a run: the best fitting Claude helper takes it, never another Gemini model', async ($, on) => {
    const seen = engine(on, OPUS, 'sonnet | ui | normal | settings screen', { exhausted: { google: 10 * HOUR, claude: {} } })
    await start($)
    await checked($)
    await spawnAs($, OPUS, GEMINI, 'Restyle the settings screen cards')
    expect(lastSpawn(seen)?.subagentType).toBe(WORKER)
    expect(lastSpawn(seen)?.model).toBe('sonnet')
    seen.reply = 'opus | long | normal | whole repo audit'
    await spawnAs($, OPUS, GEMINI, 'Read the whole repo and list every config parser')
    expect(lastSpawn(seen)?.model).toBe('opus')
    seen.reply = 'haiku | mechanical | normal | typo'
    await spawnAs($, OPUS, GEMINI, 'Fix the typo in README')
    expect(lastSpawn(seen)?.subagentType).toBe(QUICK)
    expect(seen.logs.some(l => l.includes("runs on Claude Sonnet instead: the Google plan's quota is out (ui)"))).toBe(true)
    // After the reset, Gemini again.
    await clock.advance(11 * HOUR)
    seen.reply = 'sonnet | feature | normal | add a flag'
    await spawnAs($, OPUS, GEMINI, 'Add a --verbose flag to cli.ts')
    expect(lastSpawn(seen)?.prompt).toContain('--model gemini-4-hydrogen-high')
  })

  test("Claude's usage limit: the helper's run is continued on the Google plan, and that tier's later work goes there too", async ($, on) => {
    const seen = engine(on, OPUS, 'sonnet | feature | normal | small feature')
    await start($)
    await checked($)
    const task = 'Add pagination to the orders list endpoint in api/orders.ts'
    const agentId = await spawnAs($, OPUS, WORKER, task)
    await $.classic.StopFailure({ error: 'rate_limit', error_details: "You've hit your usage limit · resets in 2h", agent_id: agentId } as never)
    await endTurn($, agentId, 'API Error: usage limit reached', 'error')
    expect(seen.logs.some(l => l.includes('Claude Sonnet hit its usage limit'))).toBe(true)
    const lessons = await $.command.run({ command: 'router', args: 'lessons', ...BY_HAND })
    expect(lessons.text).not.toContain('pagination')

    await spawnAs($, OPUS, WORKER, task)
    const next = lastSpawn(seen)
    expect(next?.subagentType).toBe(GEMINI)
    expect(next?.prompt).toContain('--model gemini-4-hydrogen-high')
    const brief = briefs(seen).map(([, text]) => text).find(text => text.includes(task))
    expect(brief?.startsWith('Continue this task: a Claude Sonnet helper')).toBe(true)

    // Later Sonnet work goes to the Google plan while the limit lasts; after the reset it is Claude's again.
    await spawnAs($, OPUS, WORKER, 'Write tests for the date helpers in utils/date.ts')
    expect(lastSpawn(seen)?.subagentType).toBe(GEMINI)
    await clock.advance(3 * HOUR)
    await spawnAs($, OPUS, WORKER, 'Write tests for the string helpers in utils/str.ts')
    expect(lastSpawn(seen)?.subagentType).toBe(WORKER)
  })

  test("Claude running out while Gemini's checker runs: Gemini's finished work counts, and its result is kept", async ($, on) => {
    const seen = engine(on, OPUS, 'sonnet | feature | normal | small feature')
    await start($)
    await checked($)
    const agentId = await spawnAs($, OPUS, GEMINI, 'Add a --quiet flag to cli.ts')
    seen.agyStdout = '{"conversation_id":"c","status":"SUCCESS","response":"Added --quiet.","usage":{"input_tokens":1000,"output_tokens":100,"thinking_tokens":0,"cache_read_tokens":0}}'
    await agyRan($, agentId)
    await $.classic.StopFailure({ error: 'rate_limit', error_details: 'Claude usage limit reached', agent_id: agentId } as never)
    await endTurn($, agentId, 'API Error: usage limit reached', 'error')
    expect(seen.toasts.some(t => t.includes('Claude hit its usage limit before checking it'))).toBe(true)
    const usage = await $.command.run({ command: 'router', args: 'usage', ...BY_HAND })
    expect(usage.text).toContain('Gemini 4 Hydrogen (Google plan)')
    expect(usage.text).toContain('100% ok')
  })

  test('headless agy needs an allow rule per MCP server: added once, other settings kept, unreadable files left alone', () => {
    expect(JSON.parse(withMcpAllow(null, 'context7') ?? '')).toEqual({ permissions: { allow: ['mcp(context7/*)'] } })
    const kept = JSON.parse(withMcpAllow('{"theme":"dark","permissions":{"allow":["mcp(context7/*)"],"deny":["x"]}}', 'playwright') ?? '')
    expect(kept).toEqual({ theme: 'dark', permissions: { allow: ['mcp(context7/*)', 'mcp(playwright/*)'], deny: ['x'] } })
    expect(withMcpAllow('{"permissions":{"allow":["mcp(context7/*)"]}}', 'context7')).toBeNull()
    expect(withMcpAllow('{"permissions":{"allow":["mcp(*)"]}}', 'context7')).toBeNull()
    expect(withMcpAllow('{ not json', 'context7')).toBeNull()
  })

  test('/router gemini connectors lists what agy has and adds the ones that need no account', async ($, on) => {
    const seen = engine(on, OPUS)
    await start($)
    await checked($)
    const list = await $.command.run({ command: 'router', args: 'gemini connectors', ...BY_HAND })
    expect(list.text).toContain('MCP servers in agy: none')
    expect(list.text).toContain('cannot be shared with agy')
    expect(list.text).toContain('/router gemini connectors add context7')
    expect(list.text).toContain('needs a GitHub personal access token')
    const added = await $.command.run({ command: 'router', args: 'gemini connectors add context7', ...BY_HAND })
    expect(seen.ran.some(argv => argv.join(' ') === '/home/test/.local/bin/agy mcp add context7 https://mcp.context7.com/mcp')).toBe(true)
    expect(added.text).toContain('Added context7 to agy')
    expect(added.text).toContain('MCP servers in agy: context7')
    expect(added.text).toContain('allowed its tools in headless runs (`mcp(context7/*)`')
    const github = await $.command.run({ command: 'router', args: 'gemini connectors add github', ...BY_HAND })
    expect(github.text).toContain('add it yourself')
  })
})
