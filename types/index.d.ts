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
  /** Whether a cheaper model may ask a stronger one for a decision (the `ask` tool, and the router asking before a takeover). */
  advisor: boolean
  /** Offer the Gemini helper (Antigravity CLI) when it is installed. On by default. */
  gemini: boolean
  /**
   * Tokens in the lead's conversation from which it is briefed on handing work off: below it a
   * hand-off rarely pays, so the lead is told nothing. 0 briefs it from its first prompt.
   */
  briefAt: number
  /** Also sort general-purpose subagents the lead names a model for, never above that model. */
  routeNamed: boolean
  /**
   * How many times in one wait on the person the router reads the lead's prompt cache to keep
   * it from lapsing. 0 turns the cache keeper off, also while helpers run.
   */
  warm: number
}

/** Where the Antigravity CLI stands on this machine, and what Gemini runs did this session. */
export type GeminiState = {
  status: 'unknown' | 'checking' | 'missing' | 'installing' | 'signed-out' | 'ready' | 'failed'
  /** The `agy` executable, once found. */
  path: string | null
  /** Model ids `agy models` lists for this account. */
  models: string[]
  /** The last install or check error, cut short. */
  error: string | null
  /** The person said "not now" to installing it in this session. */
  isDismissed: boolean
  runs: number
  /** What those runs' tokens would have cost on the Claude tier they stood in for. */
  savedUsd: number
  /** Claude models Antigravity serves on the Google plan (`claude-opus-5-5-high` …), from `agy models`. */
  claudeModels?: string[]
  /** MCP servers configured in agy (`agy mcp list`). */
  mcp?: string[]
}

export type HelperOutcome =
  | 'sent'
  | 'raised'
  | 'escalated'
  | 'handed-back'
  | 'struggled'
  | 'refused'
  | 'reused'
  | 'advised'

/** The helper the router touched last, for the band above the prompt. */
export type RouterLast = {
  description: string
  tier: RouterTier
  reason: string
  outcome: HelperOutcome
}

/** One number per tier. */
export type TierNumbers = { haiku: number; sonnet: number; opus: number; fable: number }

export type RouterStats = {
  /** Helpers started this session. */
  sent: number
  byTier: TierNumbers
  /** Helpers moved up a tier: by a lesson, a re-sent task, or being stuck. */
  raised: number
  /** Expert runs the reviewer refused for want of a concrete reason. */
  refused: number
  /** Follow-ups passed to a finished helper that had their files loaded, instead of a new helper. */
  reused: number
  /** Questions put to a stronger model, by a helper, the lead or the router, while the work stayed put. */
  advised: number
  /**
   * Estimated dollars saved, net: what the helpers' work would have cost the lead in its own
   * conversation (a sorted subagent: on the model it would have run on), plus cache re-writes
   * the keeper avoided, less everything in spentUsd. Negative when the router cost more than it saved.
   */
  savedUsd: number
  /**
   * What the router cost, at list prices: the helpers, what handing off cost the lead (briefs,
   * reports, the requests around them), its own Haiku calls, the advisor and the keeper's pings.
   */
  spentUsd: number
  /** Requests the keeper made to hold the lead's prompt cache. */
  pings: number
  /** Whole-conversation cache re-writes those pings avoided. */
  kept: number
  /** What those re-writes would have cost over a cache read; part of savedUsd. */
  keptUsd: number
  /** General-purpose subagents started on a cheaper model than the one the lead named. */
  lowered: number
  /** Of savedUsd, what each tier's helpers saved; negative for an expert above the lead. */
  savedByTier: TierNumbers
  /** Tokens each tier's helpers processed: prompt (fresh, cached and cache writes) and output. */
  tokensByTier: TierNumbers
}

/** A time the router moved work to a stronger model, or said one is needed, and what it saw. */
export type RouterMove = {
  at: number
  /**
   * `took-over`: a stuck helper handed over mid-run. `raised`: a helper started a tier up.
   * `suggested`: a stronger model was suggested. `expert`: the reviewer let an expert run.
   * `refused`: the reviewer did not. `advised`: a stronger model was asked for a decision and the work stayed put.
   */
  kind: 'took-over' | 'raised' | 'suggested' | 'expert' | 'refused' | 'advised'
  /** The task, as the lead described it. */
  task: string
  from: RouterTier | null
  to: RouterTier
  /** The rule that fired, in plain words. */
  reason: string
  /** The facts behind it: steps, the actions judged and how they ended. */
  evidence: string[]
}

/**
 * One session's helper totals, in a file of its own under the Claude
 * configuration folder, so sessions running at once never overwrite each other.
 */
export type RouterSessionRecord = {
  v: 1
  id: string
  /** The last part of the session's folder; `no folder` for the desktop app's scratch folders. */
  folder: string
  /** The session's first prompt, cut short, to tell sessions in one folder apart. */
  title: string
  lead: RouterTier | null
  startedAt: number
  updatedAt: number
  /** When it ended cleanly; a session that was killed keeps null and goes stale. */
  endedAt: number | null
  /** Helpers running at the last write. */
  running: number
  stats: RouterStats
  /** Its latest moves up. */
  moves: RouterMove[]
}

/** A question put to Haiku about the router's moves, and its answer once it is in. */
export type RouterAnswer = { question: string; text: string | null }

/** Something the router learned: tasks like `text` need at least `minTier`. */
export type RouterLesson = {
  text: string
  words: string[]
  /** The tier that did not manage it. */
  struggled: RouterTier
  minTier: RouterTier
  /** What gave it away: stuck, handed back, an error, sent again. */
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
      /** Helpers of this session running now. */
      running: number
      /** This session's moves up, newest last. */
      moves: Shaped<RouterMove[]>
      /** The "Why?" answer shown under a suggestion. */
      answer: Shaped<RouterAnswer | null>
      /** The Antigravity CLI and this session's Gemini runs. */
      gemini: Shaped<GeminiState>
    }
  }
}
