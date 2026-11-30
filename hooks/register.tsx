import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type {
  EffortPreset,
  HelperOutcome,
  HelperRole,
  RouterLast,
  RouterLesson,
  RouterSettings,
  RouterStats,
  RouterSuggestion,
  RouterTier,
} from '../types'
import {
  CLASSIFIER_SYSTEM,
  LABEL,
  WHY_EXPERT,
  classifierPrompt,
  classifyByRules,
  clip,
  judgeByRules,
  judgeSystem,
  lower,
  parseJudgement,
  parseVerdict,
  rank,
  tierOf,
} from './classify'
import type { Hint, Judgement, Verdict } from './classify'
import {
  EXPERT_TYPE,
  HANDOFF,
  QUICK_FIX_TYPE,
  REGISTERED_TIER,
  WORKER_TYPE,
  delegationSection,
  effortFor,
  helperSpecs,
  roleOf,
  timesDearer,
} from './helpers'
import {
  FLOOR_SIMILARITY,
  HINT_SIMILARITY,
  HITS_ABOVE_LEAD,
  RESEND_WINDOW_MS,
  RETRY,
  RETRY_WINDOW_MS,
  QUICK_RUN_STEPS,
  SUGGEST_SCORE,
  addLesson,
  isLesson,
  isSameTask,
  leadEvidence,
  matchLessons,
  nextTier,
  noteCleanRun,
  pathsOf,
  pruneLessons,
} from './learn'
import { costOf, formatUsd } from './pricing'
import {
  DEFAULT_CACHE_MS,
  cacheMsOf,
  contextOf,
  followUpText,
  hasPath,
  isFailedResend,
  isRedo,
  normalPath,
  passedOnText,
  pickHelper,
  reusedLog,
  shortPath,
  touchOf,
} from './reuse'
import { actionOf, newActionLog, noteAction, struggleOf } from './struggle'
import type { ActionLog } from './struggle'

const DEFAULT_SETTINGS: RouterSettings = {
  enabled: true,
  routeGeneral: true,
  classifier: 'ai',
  upTo: null,
  effort: 'balanced',
}
const EMPTY_STATS: RouterStats = {
  sent: 0,
  byTier: { haiku: 0, sonnet: 0, opus: 0, fable: 0 },
  raised: 0,
  refused: 0,
  reused: 0,
  savedUsd: 0,
}

// Change a tag when that value's fields change: an earlier version's value
// outlives a reload, and the tag makes the new code read it as the initial.
const settingsAtom = atom({ plugin: 'model-router', key: 'settings' } as const, DEFAULT_SETTINGS, {
  shape: 'settings-3',
})
const lastAtom = atom({ plugin: 'model-router', key: 'last' } as const, null, { shape: 'last-3' })
const statsAtom = atom({ plugin: 'model-router', key: 'stats' } as const, EMPTY_STATS, {
  shape: 'stats-4',
})
const suggestionAtom = atom({ plugin: 'model-router', key: 'suggestion' } as const, null, {
  shape: 'suggestion-1',
})
const lessonCountAtom = atom({ plugin: 'model-router', key: 'lessonCount' } as const, 0)

const SETTINGS_KEY = 'settings'
const LESSONS_KEY = 'lessons'

/** Expert runs the lead may start in one turn. */
const MAX_EXPERTS_PER_TURN = 2

// Prompts from these are not the person's own, so they never count as a retry.
const SKIPPED_ORIGINS = new Set([
  'task-notification',
  'scheduled-trigger',
  'peer',
  'peer-send-message',
  'projects-relay',
  'channel',
])

/** One helper the router is watching, from its spawn to the end of its run. */
type Dispatch = {
  agentId: string
  role: HelperRole
  task: string
  description: string
  parentModel: string
  parentTier: RouterTier
  /** The highest tier this helper may reach: the lead's, or the expert tier when that is on. */
  ceiling: RouterTier
  /** The tier it runs on now. */
  tier: RouterTier
  /** The tier that got stuck, once a stronger one took over. */
  struggled: RouterTier | null
  /** What showed it was stuck on that tier. */
  struggledWhy: string | null
  /** Its recent actions on the tier it runs on now: what shows it stuck, never how many steps it took. */
  actions: ActionLog
  /** Whether a lesson lifted it, so a clean run counts toward lowering that lesson. */
  isLiftedByLesson: boolean
  steps: number
  isLearned: boolean
  endedAt: number | null
  /** Its last run ended with no struggle, hand-back or error, and no brief since said it was wrong. */
  isClean: boolean
  /** Files it has in context: named in its briefs, read or edited (normalised paths). */
  loaded: Set<string>
  /** Of those, the ones another loop edited since. */
  changed: Set<string>
  /** The context its last step carried. */
  context: number
  /** How long its prompt cache lasts, from what its steps wrote. */
  cacheMs: number
}

/** The lead's turn in progress: what the "go stronger?" evidence is read from. */
type LeadTurn = {
  turnId: string
  task: string
  retries: number
  toolCalls: number
  actions: ActionLog
  experts: number
}

/** What the module keeps between hooks; it starts over at a reload. */
type Memory = {
  dispatches: Map<string, Dispatch>
  isBackground: boolean
  hasHelpers: boolean
  lead: LeadTurn | null
  previousLead: (LeadTurn & { endedAt: number }) | null
  isNextTurnRetry: boolean
  /** Tasks a suggestion was already shown for: one per task. */
  suggested: Set<string>
  /** Briefs passed on to a helper that had their files loaded: the same brief again starts a new helper. */
  redirected: Set<string>
  /** The Agent calls those briefs came in, whose "passed on" answer is not a failed tool call. */
  passedOn: Set<string>
  /** A follow-up sent to a finished helper, until its run starts: the brief, and when it had ended. */
  followUps: Map<string, { brief: string; endedAt: number | null }>
}

const keyOf = (task: string): string => task.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 200)

const ceilingOf = (parentTier: RouterTier, upTo: RouterTier | null): RouterTier =>
  upTo !== null && rank(upTo) > rank(parentTier) ? upTo : parentTier

function readSettings(value: unknown): RouterSettings | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  if (typeof v.enabled !== 'boolean') return null
  const effort: EffortPreset = v.effort === 'lean' || v.effort === 'thorough' ? v.effort : 'balanced'
  return {
    enabled: v.enabled,
    routeGeneral: typeof v.routeGeneral === 'boolean' ? v.routeGeneral : DEFAULT_SETTINGS.routeGeneral,
    classifier: v.classifier === 'rules' ? 'rules' : 'ai',
    upTo: v.upTo === 'opus' || v.upTo === 'fable' ? v.upTo : null,
    effort,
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

/** The reason old lessons gave for a helper that only ran long. */
const RAN_LONG = /ran out of steps/i

async function loadLessons($: EngineInterface): Promise<RouterLesson[]> {
  const stored = await $.store.get(LESSONS_KEY)
  // Before 0.5.0 a helper that only ran long was taken over and taught a lesson; those lessons were wrong.
  return Array.isArray(stored) ? stored.filter(isLesson).filter(l => !RAN_LONG.test(l.why)) : []
}

async function saveLessons($: EngineInterface, lessons: RouterLesson[]): Promise<void> {
  await $.store.set(LESSONS_KEY, lessons)
  await update($, lessonCountAtom, () => lessons.length)
}

/** Records a lesson and resolves how many times it has now been learned. */
async function learn(
  $: EngineInterface,
  task: string,
  struggled: RouterTier,
  minTier: RouterTier,
  why: string,
): Promise<number> {
  const now = await $.clock.now()
  const after = addLesson(pruneLessons(await loadLessons($), now), task, struggled, minTier, why, now)
  await saveLessons($, after)
  const hits = matchLessons(after, task, 0.7)[0]?.lesson.hits ?? 1
  $.ui.log(
    `model-router learned: tasks like "${clip(task.replace(/\s+/g, ' ').trim(), 60)}" need at least ${LABEL[minTier]} (${why})`,
  )
  return hits
}

async function noteLast(
  $: EngineInterface,
  description: string,
  tier: RouterTier,
  outcome: HelperOutcome,
  reason: string,
): Promise<void> {
  const last: RouterLast = { description, tier, outcome, reason }
  await update($, lastAtom, () => last)
}

/** Registers the helper types once the session can take them. */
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

async function chargeHaiku($: EngineInterface, usage: Parameters<typeof costOf>[0]): Promise<void> {
  const spent = costOf(usage, 'haiku')
  if (spent > 0) await update($, statsAtom, s => ({ ...s, savedUsd: s.savedUsd - spent }))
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
  await chargeHaiku($, reply.usage)
  if (!reply.isAnswered) return classifyByRules(task)
  return parseVerdict(reply.text) ?? classifyByRules(task)
}

/** The reviewer every expert run must pass: Haiku, refusing when unsure; keyword rules without it. */
async function judgeExpert(
  $: EngineInterface,
  lead: RouterTier,
  up: RouterTier,
  brief: string,
  why: string,
): Promise<Judgement> {
  const settings = await read($, settingsAtom)
  if (settings.classifier === 'rules') return judgeByRules(why)

  const reply = await $.model.complete({
    model: 'haiku',
    system: judgeSystem(lead, up, timesDearer(lead, up)),
    prompt: `Why expert: ${why}\n\nBrief:\n${clip(brief, 4000)}\n\nApprove or refuse?`,
    maxTokens: 400,
    effort: 'low',
    timeoutMs: 8000,
  })
  await chargeHaiku($, reply.usage)
  if (!reply.isAnswered) return judgeByRules(why)
  return parseJudgement(reply.text) ?? judgeByRules(why)
}

async function suggest($: EngineInterface, memory: Memory, s: RouterSuggestion): Promise<void> {
  memory.suggested.add(keyOf(s.task))
  await update($, suggestionAtom, () => s)
  const who = s.kind === 'lead' ? LABEL[s.from] : `The ${LABEL[s.from]} helper`
  $.ui.toast(`${who} looks stuck. A stronger model is suggested above the prompt.`, { timeoutMs: 8000 })
  $.ui.log(
    `⚠ model-router: ${who} looks stuck on "${clip(s.task.replace(/\s+/g, ' ').trim(), 60)}" (${s.evidence.join('; ')}). ${LABEL[s.to]} is suggested.`,
  )
}

async function clearSuggestion($: EngineInterface): Promise<void> {
  await update($, suggestionAtom, () => null)
}

async function switchModel($: EngineInterface, to: RouterTier): Promise<void> {
  try {
    await $.command.run({ command: 'model', args: to })
    await clearSuggestion($)
  } catch {
    $.ui.toast(`Switch with /model ${to}, or the model picker.`)
  }
}

async function allowExpert($: EngineInterface, to: RouterTier): Promise<void> {
  if (to !== 'opus' && to !== 'fable') return
  await changeSettings($, s => ({ ...s, upTo: to }))
  await clearSuggestion($)
  $.ui.toast(`The ${LABEL[to]} expert is on: the lead can hand it the hardest part, with a reason the reviewer accepts.`)
}

function tierCounts(stats: RouterStats, joiner: string): string {
  return (['haiku', 'sonnet', 'opus', 'fable'] as const)
    .filter(t => stats.byTier[t] > 0)
    .map(t => `${LABEL[t]} ${stats.byTier[t]}`)
    .join(joiner)
}

function bandText(stats: RouterStats, lessonCount: number, last: RouterLast | null): string {
  const parts = [`Helpers: ${tierCounts(stats, ' · ')}`]
  if (stats.reused > 0) parts.push(`${stats.reused} reused`)
  parts.push(`est. saved ${formatUsd(stats.savedUsd)}`)
  if (lessonCount > 0) parts.push(`${lessonCount} learned`)
  if (last && last.outcome !== 'sent') parts.push(`last: ${LABEL[last.tier]} ${last.reason}`)
  return parts.join(' · ')
}

function statusText(settings: RouterSettings, stats: RouterStats, lessonCount: number): string {
  const tiers = tierCounts(stats, ', ')
  return [
    `Helpers: ${settings.enabled ? 'on' : 'off'} · expert above your model: ${
      settings.upTo ? `up to ${LABEL[settings.upTo]} (reviewed)` : 'off'
    } · helper effort: ${settings.effort} · lessons learned: ${lessonCount}`,
    `General-purpose subagents routed: ${
      settings.routeGeneral ? `on (${settings.classifier === 'ai' ? 'Haiku sorts them' : 'keyword rules'})` : 'off'
    }`,
    `This session: ${stats.sent} helper${stats.sent === 1 ? '' : 's'} started${tiers ? ` (${tiers})` : ''}, ${stats.reused} follow-up${stats.reused === 1 ? '' : 's'} passed to a helper that had the files loaded, ${stats.raised} moved up a tier, ${stats.refused} expert request${stats.refused === 1 ? '' : 's'} refused · est. saved ${formatUsd(stats.savedUsd)}`,
    `The lead (your session's model) hands small work to ${QUICK_FIX_TYPE} (Haiku) and routine work to ${WORKER_TYPE} (Sonnet)${
      settings.upTo ? `, and the hardest parts to ${EXPERT_TYPE} (${LABEL[settings.upTo]}) when the reviewer agrees` : ''
    }.`,
    'Commands: /router on · off · up opus · up fable · up off · effort lean · balanced · thorough · general on · general off · ai · rules · lessons · forget · reset',
  ].join('\n')
}

function lessonsText(lessons: readonly RouterLesson[]): string {
  if (lessons.length === 0) {
    return 'No lessons yet. The router learns when a helper gets stuck (the same failure again and again, or most of its actions failing), hands a task back, or the lead sends the same task again or says the work was wrong. Running long teaches nothing.'
  }
  const rows = lessons
    .slice(0, 20)
    .map(l => `- "${clip(l.text, 70)}" → at least ${LABEL[l.minTier]} (${l.why}${l.hits > 1 ? `, ${l.hits}×` : ''})`)
  const more = lessons.length > 20 ? `\n…and ${lessons.length - 20} more.` : ''
  return `Lessons (newest first):\n${rows.join('\n')}${more}\n\nA lesson drops a tier after 3 clean runs, and one seen only once fades after 30 days. /router forget clears them.`
}

export const register: Register = on => {
  const memory: Memory = {
    dispatches: new Map(),
    isBackground: false,
    hasHelpers: false,
    lead: null,
    previousLead: null,
    isNextTurnRetry: false,
    suggested: new Set(),
    redirected: new Set(),
    passedOn: new Set(),
    followUps: new Map(),
  }

  on('session.start', async ($, e, next) => {
    const saved = readSettings(await $.store.get(SETTINGS_KEY))
    if (saved) await update($, settingsAtom, () => saved)
    const lessons = pruneLessons(await loadLessons($), await $.clock.now())
    await saveLessons($, lessons)
    await $.command.register({
      name: 'router',
      description: 'Helper subagents: status, lessons, the expert above your model, helper effort, on/off',
      argumentHint: 'on | off | up opus | up fable | up off | effort lean|balanced|thorough | lessons | forget',
    })
    await ensureHelpers($, memory)

    return next(e)
  })

  // A session may not take agent types at its start, so the first prompt tries
  // again. A "still broken" right after a turn marks the next turn as a retry.
  on('prompt.submit', async ($, e, next) => {
    await ensureHelpers($, memory)
    const isOwn = !SKIPPED_ORIGINS.has(e.origin.kind) && e.isMeta !== true && e.command === undefined
    if (isOwn) {
      const before = memory.previousLead
      const now = await $.clock.now()
      memory.isNextTurnRetry =
        before !== null && now - before.endedAt < RETRY_WINDOW_MS && RETRY.test(e.text)
    }
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined || e.text.trim() === '') return next(e)
    const before = memory.isNextTurnRetry ? memory.previousLead : null
    memory.isNextTurnRetry = false
    memory.lead = {
      turnId: e.turnId,
      task: before ? before.task : e.text,
      retries: before ? before.retries + 1 : 0,
      toolCalls: 0,
      actions: newActionLog(),
      experts: 0,
    }

    // A suggestion the person already followed by switching models goes away.
    const shown = await read($, suggestionAtom)
    const lead = tierOf(await $.session.model())
    if (shown?.kind === 'lead' && lead && rank(lead) >= rank(shown.to)) await clearSuggestion($)

    return next(e)
  })

  // The lead's system prompt gets the delegation section.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const settings = await read($, settingsAtom)
    const lead = tierOf(e.model)
    if (!settings.enabled || !lead || e.traits.includes('teammate')) return composed

    const canDelegate = e.tools.some(t => t === 'Agent' || t === 'Task')
    const text = delegationSection(lead, memory.isBackground, settings.upTo, canDelegate)
    if (!text) return composed
    return { sections: [...composed.sections, { id: 'model-router:delegation', text, scope: 'session' }] }
  })

  // Off means the lead does not see the helpers; the expert shows only when it is above the lead.
  on('agent.offer', async ($, e, next) => {
    const role = roleOf(e.agent)
    if (!role) return next(e)
    const settings = await read($, settingsAtom)
    if (!settings.enabled) return { isOffered: false }
    if (role !== 'expert') return next(e)
    const lead = tierOf(await $.session.model())
    const isAbove = settings.upTo !== null && lead !== null && rank(settings.upTo) > rank(lead)
    return isAbove ? next(e) : { isOffered: false }
  })

  // Every subagent the lead starts passes here: pick its model, then watch it.
  on('agent.spawn', async ($, e, next) => {
    // A helper continued with a message (the router's follow-up, or the lead's own SendMessage) starts a new run.
    if (e.resume) {
      const resumed = e.resume.agentId
      const result = await next(e)
      const d = memory.dispatches.get(resumed)
      const followUp = memory.followUps.get(resumed)
      memory.followUps.delete(resumed)
      if (d && result.deny === undefined) startRun(d, followUp?.brief ?? e.prompt)
      else if (d && followUp) d.endedAt = followUp.endedAt
      return result
    }

    const settings = await read($, settingsAtom)
    const isFromLead = e.parentAgentId === undefined && !e.fork && e.isTeammate !== true
    if (!settings.enabled || !isFromLead || e.workflow) return next(e)

    const parentTier = tierOf(e.parentModel) ?? tierOf(await $.session.model())
    const isGeneral = e.subagentType === 'general-purpose' && e.model === undefined && settings.routeGeneral
    const role: HelperRole | null = roleOf(e.subagentType) ?? (isGeneral ? 'general' : null)
    if (!parentTier || !role) return next(e)
    const ceiling = ceilingOf(parentTier, settings.upTo)

    let tier: RouterTier
    let reason = 'sent by the lead'
    let isRaised = false
    let isLiftedByLesson = false

    if (role === 'expert') {
      // Above the lead only with the expert on, a reason, and the reviewer's yes.
      const up = settings.upTo
      if (!up || rank(up) <= rank(parentTier)) {
        return {
          deny: 'The expert helper is off for this session. Do this yourself or with a cheaper helper; the user can turn the expert on with /router up opus or /router up fable.',
        }
      }
      if (memory.lead && memory.lead.experts >= MAX_EXPERTS_PER_TURN) {
        return {
          deny: `${MAX_EXPERTS_PER_TURN} expert runs is the limit for one turn. Do this part yourself, or tell the user why it needs more.`,
        }
      }
      const why = WHY_EXPERT.exec(e.prompt)?.[1]?.trim()
      if (!why) {
        return {
          deny: 'Start the brief with a line "Why expert: <what you tried and what specifically is beyond you>". The expert costs more than you, so it needs a concrete reason.',
        }
      }
      const verdict = await judgeExpert($, parentTier, up, e.prompt, why)
      if (!verdict.isApproved) {
        await update($, statsAtom, s => ({ ...s, refused: s.refused + 1 }))
        await noteLast($, e.description, up, 'refused', `expert refused: ${verdict.reason}`)
        $.ui.log(`✋ ${LABEL[up]} expert refused for "${clip(e.description, 50)}": ${verdict.reason}`)
        return {
          deny: `The reviewer refused the expert: ${verdict.reason}. Do it yourself or with a cheaper helper, or ask again with a concrete reason.`,
        }
      }
      if (memory.lead) memory.lead.experts += 1
      tier = up
      reason = `reviewer approved: ${verdict.reason}`
    } else {
      const lessons = await loadLessons($)
      let start: RouterTier | null = tierOf(e.model) ?? (role === 'general' ? null : REGISTERED_TIER[role])
      if (role === 'general') {
        const hints: Hint[] = matchLessons(lessons, e.prompt, HINT_SIMILARITY)
          .slice(0, 4)
          .map(m => ({ text: m.lesson.text, minTier: m.lesson.minTier, why: m.lesson.why }))
        const verdict = await classify($, e.prompt, hints)
        // Sorting never sends a general-purpose subagent above the lead.
        if (!verdict || rank(verdict.tier) >= rank(parentTier)) return next(e)
        start = verdict.tier
        reason = verdict.reason
      }
      if (!start) return next(e)
      tier = start

      // The same task sent again after a helper finished it, or a brief saying its work was wrong:
      // that helper did not do the job. A brief that only overlaps is a follow-up, not a failure,
      // and so is one the router passed on before and the lead sent again for a fresh helper.
      const now = await $.clock.now()
      const isPassedBefore = memory.redirected.has(keyOf(e.prompt))
      const earlier = isPassedBefore
        ? undefined
        : [...memory.dispatches.values()]
            .filter(
              d =>
                d.endedAt !== null &&
                now - d.endedAt < RESEND_WINDOW_MS &&
                (d.isClean ? isFailedResend(d.task, e.prompt) : isSameTask(d.task, e.prompt)),
            )
            .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0]
      if (earlier) {
        earlier.isClean = false
        const minTier = nextTier(earlier.struggled ?? earlier.tier)
        if (!earlier.isLearned) {
          earlier.isLearned = true
          await learn($, earlier.task, earlier.tier, minTier, `the lead sent it again after ${LABEL[earlier.tier]}`)
        }
        // One re-send is evidence for the next tier, but not for going above the lead.
        const lifted = lower(minTier, parentTier)
        if (rank(lifted) > rank(tier)) {
          tier = lifted
          reason = 'sent again, so a stronger helper'
          isRaised = true
        }
      }

      // What the router learned sets a floor. Above the lead it must have been learned twice.
      const learned = matchLessons(await loadLessons($), e.prompt, FLOOR_SIMILARITY)[0]?.lesson
      if (learned && rank(learned.minTier) > rank(tier)) {
        const limit = learned.hits >= HITS_ABOVE_LEAD ? ceiling : parentTier
        const lifted = lower(learned.minTier, limit)
        if (rank(lifted) > rank(tier)) {
          tier = lifted
          reason = `learned: a similar task needed ${LABEL[lifted]}`
          isRaised = true
          isLiftedByLesson = true
        }
      }
      // A cheap helper never goes above the lead on the lead's say-so alone: that is the expert's job.
      tier = lower(tier, isLiftedByLesson ? ceiling : parentTier)

      // A follow-up on files a finished helper still has loaded goes to that helper, on the same tier.
      if (memory.isBackground && !isPassedBefore && !isRedo(e.prompt)) {
        const pick = pickHelper(memory.dispatches.values(), pathsOf(e.prompt), tier, now)
        const d = pick ? memory.dispatches.get(pick.agentId) : undefined
        if (pick && d && (await passOn($, memory, d, e.prompt, pick.files))) {
          memory.redirected.add(keyOf(e.prompt))
          memory.passedOn.add(e.tool_use_id)
          await update($, statsAtom, s => ({ ...s, reused: s.reused + 1 }))
          await noteLast($, e.description, d.tier, 'reused', `has ${pick.files.map(shortPath).slice(0, 2).join(', ')} loaded`)
          $.ui.log(reusedLog(d.tier, e.description, pick.files))
          return { deny: passedOnText(d.tier, d.agentId, pick.files) }
        }
      }
    }

    const wouldRun = tierOf(e.model) ?? (role === 'general' ? parentTier : REGISTERED_TIER[role])
    const result = await next(tier !== wouldRun ? { ...e, model: tier } : e)
    if (result.deny !== undefined || result.agentId === undefined) return result

    const ran = tierOf(result.model) ?? tier
    memory.dispatches.set(result.agentId, {
      agentId: result.agentId,
      role,
      task: e.prompt,
      description: e.description,
      parentModel: e.parentModel,
      parentTier,
      ceiling,
      tier: ran,
      struggled: null,
      struggledWhy: null,
      actions: newActionLog(),
      isLiftedByLesson,
      steps: 0,
      isLearned: false,
      endedAt: null,
      isClean: false,
      loaded: new Set(pathsOf(e.prompt).map(normalPath)),
      changed: new Set(),
      context: 0,
      cacheMs: DEFAULT_CACHE_MS,
    })
    await update($, statsAtom, s => ({
      ...s,
      sent: s.sent + 1,
      byTier: { ...s.byTier, [ran]: s.byTier[ran] + 1 },
      raised: s.raised + (isRaised ? 1 : 0),
    }))
    await noteLast($, e.description, ran, isRaised ? 'raised' : 'sent', reason)
    const arrow = isRaised || rank(ran) > rank(parentTier) ? '↗' : '↘'
    const effort = effortFor(role, ran, settings.effort)
    $.ui.log(`${arrow} ${LABEL[ran]} helper (${effort} effort) on "${clip(e.description, 50)}": ${reason}`)

    return result
  }).catch(($, e, next) => next(e))

  // Each helper step runs at its tier's effort; one that is stuck hands over to the next tier.
  // Running long never does: a big task needs many steps.
  on('turn.step', async function* ($, e, next) {
    const d = e.agentId === undefined ? undefined : memory.dispatches.get(e.agentId)
    if (!d) return yield* next(e)

    d.steps += 1
    const stuck = d.struggled === null ? struggleOf(d.actions) : null
    if (stuck) {
      // Stuck earns the lead's tier; above it, only plainly stuck does.
      const limit = stuck.isStark ? d.ceiling : d.parentTier
      if (rank(d.tier) < rank(limit)) {
        const up = lower(nextTier(d.tier), limit)
        $.ui.log(`↗ ${LABEL[d.tier]} helper is stuck on "${clip(d.description, 50)}" (${stuck.reason}), so ${LABEL[up]} takes over`)
        d.struggled = d.tier
        d.struggledWhy = stuck.reason
        d.tier = up
        // The new tier is judged on its own actions.
        d.actions = newActionLog()
        await update($, statsAtom, s => ({ ...s, raised: s.raised + 1 }))
        await noteLast($, d.description, up, 'escalated', stuck.reason)
      }
    }

    const settings = await read($, settingsAtom)
    const effort = effortFor(d.role, d.tier, settings.effort)
    const result = yield* next(d.struggled === null ? { ...e, effort } : { ...e, model: d.tier, effort })

    const usage = result.usage
    if (usage) {
      d.context = contextOf(usage)
      d.cacheMs = cacheMsOf(usage) ?? d.cacheMs
      const saved = costOf(usage, d.parentModel) - costOf(usage, usage.model)
      if (saved !== 0) await update($, statsAtom, s => ({ ...s, savedUsd: s.savedUsd + saved }))
    }

    return result
  })

  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    // A brief the router passed on to a helper answers as an error, but nothing failed.
    const isPassedOn = e.tool === 'Agent' && memory.passedOn.delete(e.tool_use_id)
    noteFile(memory, e, ran.deny === undefined && ran.isError !== true)
    // Only actions that change or run something are judged, and refusals that are not the model's doing never count.
    const action = isPassedOn ? null : actionOf(e, ran)
    if (e.agentId === undefined) {
      if (memory.lead) {
        memory.lead.toolCalls += 1
        if (action) noteAction(memory.lead.actions, action)
      }
    } else {
      const d = memory.dispatches.get(e.agentId)
      if (d && action) noteAction(d.actions, action)
    }
    return ran
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      await afterLeadTurn($, memory, e.turnId, e.answer)
      return next(e)
    }
    const d = memory.dispatches.get(e.agentId)
    if (d) await afterHelperRun($, memory, d, e.answer, e.reason === 'error')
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
      case 'up opus':
      case 'up fable': {
        const up = arg === 'up opus' ? 'opus' : 'fable'
        await changeSettings($, s => ({ ...s, upTo: up }))
        note = `Expert on: when your session runs below ${LABEL[up]}, the lead may hand its hardest part to a ${LABEL[up]} expert. Each request needs a concrete reason that a reviewer checks, with at most ${MAX_EXPERTS_PER_TURN} per turn. Expert runs cost more than your session's model.`
        break
      }
      case 'up off':
        await changeSettings($, s => ({ ...s, upTo: null }))
        note = 'Expert off: no helper goes above your session model.'
        break
      case 'effort lean':
      case 'effort balanced':
      case 'effort thorough': {
        const effort = arg.slice('effort '.length) as EffortPreset
        await changeSettings($, s => ({ ...s, effort }))
        note = `Helper effort: ${effort}.`
        break
      }
      case 'general on':
      case 'general off':
        await changeSettings($, s => ({ ...s, routeGeneral: arg === 'general on' }))
        note = `Routing of general-purpose subagents ${arg === 'general on' ? 'on' : 'off'}.`
        break
      case 'ai':
      case 'rules':
        await changeSettings($, s => ({ ...s, classifier: arg }))
        note =
          arg === 'ai'
            ? 'Haiku now sorts general-purpose tasks and reviews expert requests.'
            : 'Keyword rules now sort general-purpose tasks and review expert requests.'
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
    const shown = await read($, suggestionAtom)
    if (settings.enabled && stats.sent === 0 && shown === null) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)

    if (!settings.enabled) {
      return (
        <Box>
          <Text dimColor>Helpers are off </Text>
          <Button
            key="router-on"
            label="Turn on"
            onPress={() => changeSettings($, s => ({ ...s, enabled: true }))}
          />
        </Box>
      )
    }

    if (shown) {
      const who = shown.kind === 'lead' ? LABEL[shown.from] : `The ${LABEL[shown.from]} helper`
      const to = shown.to
      return (
        <Box flexDirection="column">
          <Text>
            ⚠ {who} looks stuck on "{clip(shown.task.replace(/\s+/g, ' ').trim(), 50)}": {shown.evidence.join(', ')}.
          </Text>
          <Box>
            {shown.kind === 'lead' && (
              <Button key="router-switch" variant="primary" label={`Switch to ${LABEL[to]}`} onPress={() => switchModel($, to)} />
            )}
            {(to === 'opus' || to === 'fable') && (
              <Button key="router-expert" label={`Use ${LABEL[to]} expert`} onPress={() => allowExpert($, to)} />
            )}
            <Button key="router-dismiss" label="Dismiss" onPress={() => clearSuggestion($)} />
          </Box>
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

/** At the end of a lead turn: is there enough evidence to suggest a stronger model? */
async function afterLeadTurn($: EngineInterface, memory: Memory, turnId: string, answer: string): Promise<void> {
  const lead = memory.lead
  if (!lead || lead.turnId !== turnId) return
  memory.lead = null
  memory.previousLead = { ...lead, endedAt: await $.clock.now() }

  const settings = await read($, settingsAtom)
  const tier = tierOf(await $.session.model())
  if (!settings.enabled || !tier || tier === 'fable' || memory.suggested.has(keyOf(lead.task))) return

  const { score, evidence } = leadEvidence({ ...lead, stuck: struggleOf(lead.actions), answer })
  if (score < SUGGEST_SCORE) {
    if (evidence.length > 0) $.ui.log(`model-router: not enough to suggest a stronger model (${evidence.join('; ')})`, { to: 'debug' })
    return
  }
  await suggest($, memory, { kind: 'lead', from: tier, to: nextTier(tier), task: lead.task, evidence })
}

/** At the end of a helper run: learn from a struggle, credit a clean run, suggest going higher when nothing higher is allowed. */
async function afterHelperRun(
  $: EngineInterface,
  memory: Memory,
  d: Dispatch,
  answer: string,
  isError: boolean,
): Promise<void> {
  d.endedAt = await $.clock.now()
  const handoff = HANDOFF.exec(answer)?.[1]?.trim()
  const signals: string[] = []
  // Stuck on the tier it finished on: the same failure again and again, or most actions failing.
  const stuck = struggleOf(d.actions)
  if (d.struggled) signals.push(`${LABEL[d.struggled]} got stuck: ${d.struggledWhy ?? 'its actions kept failing'}`)
  if (handoff) signals.push(`${LABEL[d.tier]} handed it back: ${clip(handoff, 50)}`)
  if (isError) signals.push(`${LABEL[d.tier]} hit an error`)
  if (stuck) signals.push(`${LABEL[d.tier]} got stuck: ${stuck.reason}`)
  d.isClean = signals.length === 0 && d.struggled === null

  if (signals.length === 0) {
    // A lifted task that ran cleanly and quickly counts toward lowering its lesson.
    if (d.isLiftedByLesson && d.steps <= QUICK_RUN_STEPS[d.tier] && d.actions.failures <= 1) {
      await saveLessons($, noteCleanRun(await loadLessons($), d.task))
    }
    return
  }
  if (d.isLearned) return
  d.isLearned = true

  const struggled = d.struggled ?? d.tier
  const why = signals[0] ?? 'struggled'
  const hits = await learn($, d.task, struggled, nextTier(struggled), why)
  if (!d.struggled) await noteLast($, d.description, d.tier, handoff ? 'handed-back' : 'struggled', why)

  // It failed at the highest tier it may use: say so, if the evidence holds up.
  const finalFailed = Boolean(handoff) || isError || stuck !== null
  const target = nextTier(d.tier)
  const isAtTop = rank(d.tier) >= rank(d.ceiling) && target !== d.tier
  const score = signals.length + (hits >= 2 ? 1 : 0)
  if (finalFailed && isAtTop && score >= SUGGEST_SCORE && !memory.suggested.has(keyOf(d.task))) {
    await suggest($, memory, {
      kind: 'helper',
      from: d.tier,
      to: target,
      task: d.task,
      evidence: hits >= 2 ? [...signals, 'it failed at this before'] : signals,
    })
  }
}

/** A helper continued with a new message starts a run of its own: fresh counts, the new brief. */
function startRun(d: Dispatch, brief: string): void {
  if (brief.trim()) {
    d.task = brief
    for (const p of pathsOf(brief)) d.loaded.add(normalPath(p))
  }
  d.steps = 0
  d.actions = newActionLog()
  d.isLearned = false
  d.isClean = false
  d.endedAt = null
  d.changed.clear()
}

/** Sends a follow-up to a finished helper; resolves whether it was delivered. */
async function passOn(
  $: EngineInterface,
  memory: Memory,
  d: Dispatch,
  brief: string,
  files: readonly string[],
): Promise<boolean> {
  const endedAt = d.endedAt
  const changed = [...d.changed]
  // Busy from now, so a second follow-up in the same message does not go to it too.
  d.endedAt = null
  memory.followUps.set(d.agentId, { brief, endedAt })
  try {
    const sent = await $.session.send({ to: { agentId: d.agentId }, text: followUpText(brief, files, changed) })
    if (sent.isDelivered) return true
    $.ui.log(`model-router: could not pass a follow-up to ${d.agentId} (${sent.reason})`, { to: 'debug' })
  } catch (error) {
    $.ui.log(`model-router: could not pass a follow-up to ${d.agentId} (${String(error)})`, { to: 'debug' })
  }
  d.endedAt = endedAt
  memory.followUps.delete(d.agentId)
  return false
}

/** Which files each helper has loaded, and which of those someone else has edited since. */
function noteFile(memory: Memory, e: { tool: string; agentId?: string }, isDone: boolean): void {
  const touch = isDone ? touchOf(e as { tool: string } & Record<string, unknown>) : null
  if (!touch) return
  if (e.agentId !== undefined) memory.dispatches.get(e.agentId)?.loaded.add(touch.path)
  if (!touch.isEdit) return
  for (const d of memory.dispatches.values()) {
    if (d.agentId !== e.agentId && hasPath(d.loaded, touch.path)) d.changed.add(touch.path)
  }
}
