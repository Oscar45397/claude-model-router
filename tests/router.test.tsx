import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { classifyByRules, parseVerdict, tierOf } from '../hooks/classify'
import { delegationSection } from '../hooks/helpers'
import { addLesson, isSameTask, matchLessons, pathsOf, similarity, wordsOf } from '../hooks/learn'
import { costOf } from '../hooks/pricing'

const OPUS = 'claude-opus-5-5'
const SONNET = 'claude-sonnet-5-5'
const QUICK = 'model-router:quick-fix'
const WORKER = 'model-router:worker'

type Spawned = { subagentType: string; model: string | undefined; prompt: string }

type Seen = {
  lead: string
  /** What Haiku answers when it sorts a general-purpose task. */
  reply: string
  registered: { name: string; model?: string; background?: true }[]
  spawns: Spawned[]
  stepModels: string[]
  logs: string[]
}

const BY_HAND = {
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 100 },
} as const

/** Hooks beneath the mod that stand for the engine. */
function engine(on: On, lead = OPUS, reply = 'haiku | one-line edit'): Seen {
  const seen: Seen = { lead, reply, registered: [], spawns: [], stepModels: [], logs: [] }
  let agents = 0
  mock.store(on)
  mock.clock(on)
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
    seen.spawns.push({ subagentType: e.subagentType, model: e.model, prompt: e.prompt })
    agents += 1
    const own = e.subagentType === QUICK ? 'claude-haiku-5-5' : e.subagentType === WORKER ? SONNET : seen.lead
    return { model: e.model ?? own, agentId: `agent-${agents}` }
  })
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'base prompt', scope: 'shared' }] }))
  on('ui.log', (_, e) => {
    seen.logs.push(e.text)
    return { value: undefined }
  })
  on('model.complete', () => ({
    value: {
      isAnswered: true,
      text: seen.reply,
      usage: { input_tokens: 400, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    seen.stepModels.push(e.model)
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn',
      usage: {
        input_tokens: 2_000,
        output_tokens: 400,
        cache_read_input_tokens: 15_000,
        cache_creation_input_tokens: 0,
        model: e.model,
      },
    }
  })
  on('tool.call', () => ({ result: {}, isError: true }))
  on('turn.complete', (_, e) => ({ text: e.answer }))

  return seen
}

async function start($: Engine): Promise<void> {
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
}

let calls = 0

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

let turns = 0

/** Runs one helper's loop: `steps` requests, `failedTools` failing tool calls, then its report. */
async function runHelper(
  $: Engine,
  agentId: string,
  model: string,
  { steps = 2, failedTools = 0, answer = 'Fixed README.md line 3.' } = {},
): Promise<void> {
  turns += 1
  const turnId = `t-${turns}`
  await $.turn.start({ text: 'brief', turnId, agentId })
  for (let index = 0; index < steps; index += 1) {
    const stream = $.turn.step({ turnId, index, model, messageCount: 2, agentId })
    for await (const _ of stream) {
      // the stand-in yields no chunks
    }
    await stream.result
  }
  for (let i = 0; i < failedTools; i += 1) await $.tool.call({ tool: 'Bash', command: 'npm test', agentId })
  await $.turn.complete({ turnId, agentId, answer, durationMs: 500, isAborted: false, reason: 'answer' })
}

const spawnFor =
  (seen: Seen) =>
  ($: Engine, subagentType: string, prompt: string): Promise<string> =>
    spawnAs($, seen.lead, subagentType, prompt)

/** The system prompt the engine composes for `model` with `tools` offered. */
const compose = ($: Engine, model: string, tools: string[]) =>
  $.prompt.compose({ model, promptModel: model, tools, traits: [], surfaces: ['desktop'], outputStyle: null })

const lastSpawn = (seen: Seen): Spawned | undefined => seen.spawns[seen.spawns.length - 1]

describe('setting up the lead', () => {
  test('registers a Haiku and a Sonnet helper that run in the background', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)

    expect(seen.registered).toEqual([
      { name: 'quick-fix', model: 'haiku', background: true },
      { name: 'worker', model: 'sonnet', background: true },
    ])
  })

  test('tells an Opus lead to delegate to both helpers', async ($, on) => {
    engine(on)
    await start($)
    const { sections } = await compose($, OPUS, ['Agent', 'Edit'])
    const section = sections.find(s => s.id === 'model-router:delegation')

    expect(section?.scope).toBe('session')
    expect(section?.text).toContain(QUICK)
    expect(section?.text).toContain(WORKER)
    expect(section?.text).toContain('about 40x cheaper')
  })

  test('a Sonnet lead gets only the Haiku helper; Haiku, no Agent tool, or off gets none', async ($, on) => {
    engine(on)
    await start($)
    const onSonnet = await compose($, SONNET, ['Agent'])
    const text = onSonnet.sections.find(s => s.id === 'model-router:delegation')?.text ?? ''
    expect(text).toContain(QUICK)
    expect(text).not.toContain(WORKER)

    const onHaiku = await compose($, 'claude-haiku-5-5', ['Agent'])
    expect(onHaiku.sections.some(s => s.id === 'model-router:delegation')).toBe(false)
    const noAgent = await compose($, OPUS, ['Edit'])
    expect(noAgent.sections.some(s => s.id === 'model-router:delegation')).toBe(false)

    await $.command.run({ command: 'router', args: 'off', ...BY_HAND })
    const off = await compose($, OPUS, ['Agent'])
    expect(off.sections.some(s => s.id === 'model-router:delegation')).toBe(false)
    const offered = await $.agent.offer({
      agent: QUICK,
      description: 'x',
      source: 'plugin',
      provider: { plugin: 'model-router', tier: 'user' },
    })
    expect(offered.isOffered).toBe(false)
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
  test('a Haiku helper that runs long hands over to Sonnet, and similar tasks start on Sonnet', async ($, on) => {
    const seen = engine(on)
    const spawn = spawnFor(seen)
    await start($)
    const id = await spawn($, QUICK, 'Fix the flaky date parser test in src/utils/date.test.ts')
    await runHelper($, id, 'claude-haiku-5-5', { steps: 17 })

    expect(seen.stepModels.slice(0, 15).every(m => m === 'claude-haiku-5-5')).toBe(true)
    expect(seen.stepModels.slice(15)).toEqual(['sonnet', 'sonnet'])
    expect(seen.logs.some(l => l.includes('learned') && l.includes('Sonnet'))).toBe(true)

    await spawn($, QUICK, 'The date parser test in src/utils/date.test.ts is flaky again')
    expect(lastSpawn(seen)?.model).toBe('sonnet')
    // An unrelated small fix still goes to Haiku.
    await spawn($, QUICK, 'Fix the typo in the navbar title in Header.tsx')
    expect(lastSpawn(seen)?.model).toBeUndefined()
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
    expect(seen.logs.some(l => l.includes('4 failed tool calls on Sonnet'))).toBe(true)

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
    await runHelper($, id, 'claude-haiku-5-5', { steps: 17 })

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
    const spawn = spawnFor(engine(on))
    await start($)
    const id = await spawn($, QUICK, 'Fix the typo in README.md')
    await runHelper($, id, 'claude-haiku-5-5')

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

  test('/router reports the session', async ($, on) => {
    const spawn = spawnFor(engine(on))
    await start($)
    await spawn($, QUICK, 'Fix the typo in README.md')
    const status = await $.command.run({ command: 'router', args: '', ...BY_HAND })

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

  test('the lead section is fixed text per tier and absent for Haiku', () => {
    expect(delegationSection('haiku', true)).toBeNull()
    expect(delegationSection('opus', true)).toBe(delegationSection('opus', true))
    expect(delegationSection('fable', false)).toContain('about 80x cheaper')
  })

  test('a Haiku step costs far less than the same step on Opus', () => {
    const usage = { input_tokens: 2_000, output_tokens: 400, cache_read_input_tokens: 15_000, cache_creation_input_tokens: 0 }
    expect(costOf(usage, 'claude-haiku-5-5') * 20).toBeLessThan(costOf(usage, OPUS))
  })
})
