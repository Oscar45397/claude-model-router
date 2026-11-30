export type RouterTier = 'haiku' | 'sonnet' | 'opus' | 'fable'

export type RouterSettings = {
  /** Whether the lead is told to delegate and helpers are offered at all. */
  enabled: boolean
  /** Put general-purpose subagents the lead starts without a model on the cheapest tier that fits. */
  routeGeneral: boolean
  /** How general-purpose tasks are sorted: `ai` asks Haiku, `rules` uses keywords. */
  classifier: 'ai' | 'rules'
}

export type HelperOutcome = 'sent' | 'raised' | 'escalated' | 'handed-back' | 'struggled'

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
  at: number
}

declare module 'claude-code' {
  interface PluginState {
    'model-router': {
      settings: Shaped<RouterSettings>
      last: Shaped<RouterLast | null>
      stats: Shaped<RouterStats>
      /** How many lessons are stored (the lessons themselves live in $.store). */
      lessonCount: number
    }
  }
}
