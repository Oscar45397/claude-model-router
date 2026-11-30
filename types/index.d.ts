export type RouterTier = 'haiku' | 'sonnet' | 'opus' | 'fable'

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** How hard helpers think on each tier: see EFFORT in hooks/helpers.ts. */
export type EffortPreset = 'lean' | 'balanced' | 'thorough'

/** Which helper a subagent is: one of the router's three, or a general-purpose subagent it routed. */
export type HelperRole = 'quick-fix' | 'worker' | 'expert' | 'general'

export type RouterSettings = {
  /** Whether the lead is told to delegate and helpers are offered at all. */
  enabled: boolean
  /** Put general-purpose subagents the lead starts without a model on the cheapest tier that fits. */
  routeGeneral: boolean
  /** How general-purpose tasks are sorted: `ai` asks Haiku, `rules` uses keywords. */
  classifier: 'ai' | 'rules'
  /** The tier the expert helper runs on, which may be above the lead; null keeps every helper at or below the lead. */
  upTo: 'opus' | 'fable' | null
  effort: EffortPreset
}

export type HelperOutcome = 'sent' | 'raised' | 'escalated' | 'handed-back' | 'struggled' | 'refused' | 'reused'

/** The helper the router touched last, for the band above the prompt. */
export type RouterLast = {
  description: string
  tier: RouterTier
  reason: string
  outcome: HelperOutcome
}

export type RouterStats = {
  /** Helpers started this session. */
  sent: number
  byTier: { haiku: number; sonnet: number; opus: number; fable: number }
  /** Helpers moved up a tier: by a lesson, a re-sent task, or running long. */
  raised: number
  /** Expert runs the reviewer refused for want of a concrete reason. */
  refused: number
  /** Follow-ups passed to a finished helper that had their files loaded, instead of a new helper. */
  reused: number
  /** Estimated dollars saved: helpers' tokens priced at the lead's model, less what they cost. */
  savedUsd: number
}

/** Something the router learned: tasks like `text` need at least `minTier`. */
export type RouterLesson = {
  text: string
  words: string[]
  /** The tier that did not manage it. */
  struggled: RouterTier
  minTier: RouterTier
  /** What gave it away: ran out of steps, handed back, failed tool calls, sent again. */
  why: string
  /** How many times this was learned. */
  hits: number
  /** Clean, quick runs since it was last raised: enough of them lower it again. */
  cleanRuns?: number
  at: number
}

/** A recommendation to go up a model, shown above the prompt until acted on or dismissed. */
export type RouterSuggestion = {
  /** `lead`: the session's own model is stuck. `helper`: a helper failed at the highest tier it may use. */
  kind: 'lead' | 'helper'
  from: RouterTier
  to: RouterTier
  task: string
  /** The evidence that justified it, in plain words. */
  evidence: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'model-router': {
      settings: Shaped<RouterSettings>
      last: Shaped<RouterLast | null>
      stats: Shaped<RouterStats>
      suggestion: Shaped<RouterSuggestion | null>
      /** How many lessons are stored (the lessons themselves live in $.store). */
      lessonCount: number
    }
  }
}
