import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { HelperOutcome, RouterLast, RouterLesson, RouterSettings, RouterStats, RouterTier } from '../types'
import {
  CLASSIFIER_SYSTEM,
  LABEL,
  classifierPrompt,
  classifyByRules,
  clip,
  lower,
  parseVerdict,
  rank,
  tierOf,
} from './classify'
import type { Hint, Verdict } from './classify'
import {
  HANDOFF,
  HELPER_TIER,
  QUICK_FIX_TYPE,
  WORKER_TYPE,
  delegationSection,
  helperSpecs,
} from './helpers'
import {
  FLOOR_SIMILARITY,
  HINT_SIMILARITY,
  RESEND_WINDOW_MS,
  STEP_CAP,
  STRUGGLE_ERRORS,
  addLesson,
  higher,
  isLesson,
  isSameTask,
  matchLessons,
  nextTier,
} from './learn'
import { costOf, formatUsd } from './pricing'

const DEFAULT_SETTINGS: RouterSettings = { enabled: true, routeGeneral: true, classifier: 'ai' }
const EMPTY_STATS: RouterStats = {
  sent: 0,
  byTier: { haiku: 0, sonnet: 0, opus: 0, fable: 0 },
  raised: 0,
  savedUsd: 0,
}

// Change a tag when that value's fields change: an earlier version's value
// outlives a reload, and the tag makes the new code read it as the initial.
const settingsAtom = atom({ plugin: 'model-router', key: 'settings' } as const, DEFAULT_SETTINGS, {
  shape: 'settings-2',
})
const lastAtom = atom({ plugin: 'model-router', key: 'last' } as const, null, { shape: 'last-2' })
const statsAtom = atom({ plugin: 'model-router', key: 'stats' } as const, EMPTY_STATS, {
  shape: 'stats-2',
})
const lessonCountAtom = atom({ plugin: 'model-router', key: 'lessonCount' } as const, 0)

const SETTINGS_KEY = 'settings'
const LESSONS_KEY = 'lessons'

/** One helper the router is watching, from its spawn to the end of its run. */
type Dispatch = {
  agentId: string
  task: string
  description: string
  parentModel: string
  parentTier: RouterTier
  /** The tier it runs on now. */
  tier: RouterTier
  /** The tier that ran out of steps, once a stronger one took over. */
  struggled: RouterTier | null
  steps: number
  toolErrors: number
  isLearned: boolean
  endedAt: number | null
}

/** What the module keeps between hooks; it starts over at a reload. */
type Memory = {
  dispatches: Map<string, Dispatch>
  isBackground: boolean
  hasHelpers: boolean
}

function readSettings(value: unknown): RouterSettings | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  if (typeof v.enabled !== 'boolean') return null
  return {
    enabled: v.enabled,
    routeGeneral: typeof v.routeGeneral === 'boolean' ? v.routeGeneral : DEFAULT_SETTINGS.routeGeneral,
    classifier: v.classifier === 'rules' ? 'rules' : 'ai',
  }
}

async function changeSettings(
  $: EngineInterface,
  change: (s: RouterSettings) => RouterSettings,
): Promise<RouterSettings> {
  const next = change(await read($, settingsAtom))
  await update($, settingsAtom, () => next)
  await $.store.set(SETTINGS_KEY, next)
  return next
}

async function loadLessons($: EngineInterface): Promise<RouterLesson[]> {
  const stored = await $.store.get(LESSONS_KEY)
  return Array.isArray(stored) ? stored.filter(isLesson) : []
}

async function saveLessons($: EngineInterface, lessons: RouterLesson[]): Promise<void> {
  await $.store.set(LESSONS_KEY, lessons)
  await update($, lessonCountAtom, () => lessons.length)
}

async function learn(
  $: EngineInterface,
  task: string,
  struggled: RouterTier,
  minTier: RouterTier,
  why: string,
): Promise<void> {
  const before = await loadLessons($)
  const after = addLesson(before, task, struggled, minTier, why, await $.clock.now())
  if (after.length === 0) return
  await saveLessons($, after)
  $.ui.log(
    `model-router learned: tasks like "${clip(task.replace(/\s+/g, ' ').trim(), 60)}" need at least ${LABEL[minTier]} (${why})`,
  )
}

async function noteLast(
  $: EngineInterface,
  d: { description: string },
  tier: RouterTier,
  outcome: HelperOutcome,
  reason: string,
): Promise<void> {
  const last: RouterLast = { description: d.description, tier, outcome, reason }
  await update($, lastAtom, () => last)
}

/** Registers the two helper types once the session can take them. */
async function ensureHelpers($: EngineInterface, memory: Memory): Promise<void> {
  if (memory.hasHelpers) return
  try {
    const limits = await $.agent.limits()
    memory.isBackground = limits.isBackgroundEnabled
    for (const spec of helperSpecs(memory.isBackground)) await $.agent.register(spec)
    memory.hasHelpers = true
  } catch (error) {
    $.ui.log(`model-router: helpers not registered yet (${String(error)})`, { to: 'debug' })
  }
}

async function classify($: EngineInterface, task: string, hints: readonly Hint[]): Promise<Verdict | null> {
  const settings = await read($, settingsAtom)
  if (settings.classifier === 'rules') return classifyByRules(task)

  const reply = await $.model.complete({
    model: 'haiku',
    system: CLASSIFIER_SYSTEM,
    prompt: classifierPrompt(task, hints),
    maxTokens: 400,
    effort: 'low',
    timeoutMs: 8000,
  })
  const spent = costOf(reply.usage, 'haiku')
  if (spent > 0) await update($, statsAtom, s => ({ ...s, savedUsd: s.savedUsd - spent }))
  if (!reply.isAnswered) {
    $.ui.log(`model-router: classifier gave no answer (${reply.reason})`, { to: 'debug' })
    return classifyByRules(task)
  }

  return parseVerdict(reply.text) ?? classifyByRules(task)
}

function bandText(stats: RouterStats, lessonCount: number, last: RouterLast | null): string {
  const tiers = (['haiku', 'sonnet', 'opus', 'fable'] as const)
    .filter(t => stats.byTier[t] > 0)
    .map(t => `${LABEL[t]} ${stats.byTier[t]}`)
    .join(' · ')
  const parts = [`Helpers: ${tiers}`, `est. saved ${formatUsd(stats.savedUsd)}`]
  if (lessonCount > 0) parts.push(`${lessonCount} learned`)
  if (last && last.outcome !== 'sent') parts.push(`last: ${LABEL[last.tier]} ${last.reason}`)
  return parts.join(' · ')
}

function statusText(settings: RouterSettings, stats: RouterStats, lessonCount: number): string {
  const tiers = (['haiku', 'sonnet', 'opus', 'fable'] as const)
    .filter(t => stats.byTier[t] > 0)
    .map(t => `${LABEL[t]} ${stats.byTier[t]}`)
    .join(', ')
  return [
    `Helpers: ${settings.enabled ? 'on' : 'off'} · general-purpose subagents routed: ${
      settings.routeGeneral ? `on (${settings.classifier === 'ai' ? 'Haiku sorts them' : 'keyword rules'})` : 'off'
    } · lessons learned: ${lessonCount}`,
    `This session: ${stats.sent} helper${stats.sent === 1 ? '' : 's'} started${tiers ? ` (${tiers})` : ''}, ${stats.raised} moved up a tier · est. saved ${formatUsd(stats.savedUsd)}`,
    `The lead (your session's model) hands small work to ${QUICK_FIX_TYPE} (Haiku) and routine work to ${WORKER_TYPE} (Sonnet).`,
    'Commands: /router on · off · general on · general off · ai · rules · lessons · forget · reset',
  ].join('\n')
}

function lessonsText(lessons: readonly RouterLesson[]): string {
  if (lessons.length === 0) {
    return 'No lessons yet. The router learns when a helper runs long, fails tool calls, hands a task back, or the lead sends the same task again.'
  }
  const rows = lessons
    .slice(0, 20)
    .map(l => `- "${clip(l.text, 70)}" → at least ${LABEL[l.minTier]} (${l.why}${l.hits > 1 ? `, ${l.hits}×` : ''})`)
  const more = lessons.length > 20 ? `\n…and ${lessons.length - 20} more.` : ''
  return `Lessons (newest first):\n${rows.join('\n')}${more}\n\n/router forget clears them.`
}

export const register: Register = on => {
  const memory: Memory = { dispatches: new Map(), isBackground: false, hasHelpers: false }

  on('session.start', async ($, e, next) => {
    const saved = readSettings(await $.store.get(SETTINGS_KEY))
    if (saved) await update($, settingsAtom, () => saved)
    const lessons = await loadLessons($)
    await update($, lessonCountAtom, () => lessons.length)
    await $.command.register({
      name: 'router',
      description: 'Cheap helper subagents: status and lessons, or turn helpers and general-purpose routing on or off',
      argumentHint: 'on | off | general on | general off | ai | rules | lessons | forget | reset',
    })
    await ensureHelpers($, memory)

    return next(e)
  })

  // A session may not take agent types at its start; the first prompt tries again.
  on('prompt.submit', async ($, e, next) => {
    await ensureHelpers($, memory)
    return next(e)
  })

  // The lead's system prompt gets the delegation section.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const settings = await read($, settingsAtom)
    const canDelegate = e.tools.some(t => t === 'Agent' || t === 'Task')
    const lead = tierOf(e.model)
    if (!settings.enabled || !canDelegate || !lead || e.traits.includes('teammate')) return composed

    const text = delegationSection(lead, memory.isBackground)
    if (!text) return composed
    return { sections: [...composed.sections, { id: 'model-router:delegation', text, scope: 'session' }] }
  })

  // Off means the lead does not see the helpers either.
  on('agent.offer', async ($, e, next) => {
    if (e.agent !== QUICK_FIX_TYPE && e.agent !== WORKER_TYPE) return next(e)
    const settings = await read($, settingsAtom)
    return settings.enabled ? next(e) : { isOffered: false }
  })

  // Every subagent the lead starts passes here: pick its model, then watch it.
  on('agent.spawn', async ($, e, next) => {
    const settings = await read($, settingsAtom)
    const isFromLead = e.parentAgentId === undefined && !e.fork && e.isTeammate !== true
    if (!settings.enabled || !isFromLead || e.workflow || e.resume) return next(e)

    const parentTier = tierOf(e.parentModel) ?? tierOf(await $.session.model())
    const helperTier = HELPER_TIER[e.subagentType]
    const isGeneral = e.subagentType === 'general-purpose' && e.model === undefined && settings.routeGeneral
    if (!parentTier || (!helperTier && !isGeneral)) return next(e)

    const lessons = await loadLessons($)
    let tier: RouterTier | null = tierOf(e.model) ?? helperTier ?? null
    let reason = 'sent by the lead'
    let isRaised = false

    if (isGeneral) {
      const hints: Hint[] = matchLessons(lessons, e.prompt, HINT_SIMILARITY)
        .slice(0, 4)
        .map(m => ({ text: m.lesson.text, minTier: m.lesson.minTier, why: m.lesson.why }))
      const verdict = await classify($, e.prompt, hints)
      if (!verdict || rank(verdict.tier) >= rank(parentTier)) return next(e)
      tier = verdict.tier
      reason = verdict.reason
    }
    if (!tier) return next(e)

    // The same task sent again after a helper finished it: that helper did not do the job.
    const now = await $.clock.now()
    const earlier = [...memory.dispatches.values()]
      .filter(d => d.endedAt !== null && now - d.endedAt < RESEND_WINDOW_MS && isSameTask(d.task, e.prompt))
      .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0]
    if (earlier) {
      const minTier = nextTier(earlier.struggled ?? earlier.tier)
      if (!earlier.isLearned) {
        earlier.isLearned = true
        await learn($, earlier.task, earlier.tier, minTier, `the lead sent it again after ${LABEL[earlier.tier]}`)
      }
      if (rank(minTier) > rank(tier)) {
        tier = minTier
        reason = 'sent again, so a stronger helper'
        isRaised = true
      }
    }

    // What the router learned sets a floor.
    const learned = matchLessons(await loadLessons($), e.prompt, FLOOR_SIMILARITY)[0]?.lesson
    const floor = higher(tier, learned?.minTier ?? null) ?? tier
    if (rank(floor) > rank(tier)) {
      tier = floor
      reason = `learned: a similar task needed ${LABEL[floor]}`
      isRaised = true
    }

    // Never above the lead.
    tier = lower(tier, parentTier)
    const wouldRun = tierOf(e.model) ?? helperTier ?? parentTier
    const isChanged = tier !== wouldRun
    const result = await next(isChanged ? { ...e, model: tier } : e)
    if (result.deny !== undefined || result.agentId === undefined) return result

    const ran = tierOf(result.model) ?? tier
    memory.dispatches.set(result.agentId, {
      agentId: result.agentId,
      task: e.prompt,
      description: e.description,
      parentModel: e.parentModel,
      parentTier,
      tier: ran,
      struggled: null,
      steps: 0,
      toolErrors: 0,
      isLearned: false,
      endedAt: null,
    })
    await update($, statsAtom, s => ({
      ...s,
      sent: s.sent + 1,
      byTier: { ...s.byTier, [ran]: s.byTier[ran] + 1 },
      raised: s.raised + (isRaised ? 1 : 0),
    }))
    await noteLast($, e, ran, isRaised ? 'raised' : 'sent', reason)
    const arrow = isRaised ? '↗' : '↘'
    $.ui.log(`${arrow} ${LABEL[ran]} helper on "${clip(e.description, 50)}" (${reason})`)

    return result
  }).catch(($, e, next) => next(e))

  // A helper that runs long hands the rest of its run to the next tier up.
  on('turn.step', async function* ($, e, next) {
    const d = e.agentId === undefined ? undefined : memory.dispatches.get(e.agentId)
    if (!d) return yield* next(e)

    d.steps += 1
    if (d.struggled === null && d.steps > STEP_CAP[d.tier] && rank(d.tier) < rank(d.parentTier)) {
      const up = lower(nextTier(d.tier), d.parentTier)
      $.ui.log(`↗ ${LABEL[d.tier]} helper took ${d.steps - 1} steps on "${clip(d.description, 50)}", so ${LABEL[up]} takes over`)
      d.struggled = d.tier
      d.tier = up
      await update($, statsAtom, s => ({ ...s, raised: s.raised + 1 }))
      await noteLast($, d, up, 'escalated', `took over a long run`)
    }

    const result = yield* next(d.struggled === null ? e : { ...e, model: d.tier })

    const usage = result.usage
    if (usage) {
      const saved = costOf(usage, d.parentModel) - costOf(usage, usage.model)
      if (saved !== 0) await update($, statsAtom, s => ({ ...s, savedUsd: s.savedUsd + saved }))
    }

    return result
  })

  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    const d = e.agentId === undefined ? undefined : memory.dispatches.get(e.agentId)
    if (d && ran.deny === undefined && ran.isError === true) d.toolErrors += 1
    return ran
  }).catch(($, e, next) => next(e))

  // When a helper's run ends, a struggle becomes a lesson.
  on('turn.complete', async ($, e, next) => {
    const d = e.agentId === undefined ? undefined : memory.dispatches.get(e.agentId)
    if (!d) return next(e)

    d.endedAt = await $.clock.now()
    const handoff = HANDOFF.exec(e.answer)?.[1]
    let struggled: RouterTier = d.tier
    let why: string | null = null
    let outcome: HelperOutcome = 'struggled'
    if (d.struggled) {
      struggled = d.struggled
      why = `${LABEL[d.struggled]} ran out of steps`
      outcome = 'escalated'
    } else if (handoff) {
      why = `${LABEL[d.tier]} handed it back: ${clip(handoff.trim(), 50)}`
      outcome = 'handed-back'
    } else if (e.reason === 'error') {
      why = `${LABEL[d.tier]} hit an error`
    } else if (d.toolErrors >= STRUGGLE_ERRORS) {
      why = `${d.toolErrors} failed tool calls on ${LABEL[d.tier]}`
    }

    if (why && !d.isLearned) {
      d.isLearned = true
      await learn($, d.task, struggled, nextTier(struggled), why)
      if (outcome !== 'escalated') await noteLast($, d, d.tier, outcome, why)
    }

    return next(e)
  })

  on('command.run', { command: 'router' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase().replace(/\s+/g, ' ')
    let note = ''
    switch (arg) {
      case 'on':
      case 'off':
        await changeSettings($, s => ({ ...s, enabled: arg === 'on' }))
        note = arg === 'on' ? 'Helpers on: the lead hands small work to cheaper subagents.' : 'Helpers off.'
        break
      case 'general on':
      case 'general off':
        await changeSettings($, s => ({ ...s, routeGeneral: arg === 'general on' }))
        note = `Routing of general-purpose subagents ${arg === 'general on' ? 'on' : 'off'}.`
        break
      case 'ai':
      case 'rules':
        await changeSettings($, s => ({ ...s, classifier: arg }))
        note = arg === 'ai' ? 'Haiku now sorts general-purpose tasks.' : 'Keyword rules now sort general-purpose tasks.'
        break
      case 'reset':
        await update($, statsAtom, () => EMPTY_STATS)
        note = 'Session stats reset.'
        break
      case 'lessons':
        return { text: lessonsText(await loadLessons($)), isTextDisplayOnly: true }
      case 'forget':
        await saveLessons($, [])
        note = 'All lessons forgotten.'
        break
      case '':
      case 'status':
        break
      default:
        note = `Unknown option "${arg}".`
    }

    const settings = await read($, settingsAtom)
    const stats = await read($, statsAtom)
    const lessonCount = await read($, lessonCountAtom)
    const text = [note, statusText(settings, stats, lessonCount)].filter(Boolean).join('\n\n')

    return { text, isTextDisplayOnly: true }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const settings = await read($, settingsAtom)
    const stats = await read($, statsAtom)
    if (settings.enabled && stats.sent === 0) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)

    if (!settings.enabled) {
      return (
        <Box>
          <Text dimColor>Cheap helpers are off </Text>
          <Button
            key="router-on"
            label="Turn on"
            onPress={() => changeSettings($, s => ({ ...s, enabled: true }))}
          />
        </Box>
      )
    }

    const lessonCount = await read($, lessonCountAtom)
    const last = await read($, lastAtom)

    return (
      <Box>
        <Text dimColor>{bandText(stats, lessonCount, last)} </Text>
        <Button
          key="router-off"
          label="Off"
          onPress={() => changeSettings($, s => ({ ...s, enabled: false }))}
        />
      </Box>
    )
  })
}
