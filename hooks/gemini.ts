import type { GeminiState, RouterTier } from '../types'
import { clip } from './classify'
import { familyLabel } from './routes'

/**
 * Gemini helpers through Google's Antigravity CLI (`agy -p`). They run on the
 * person's Google AI plan, so they spend no Claude usage at all. Optional:
 * offered only when `agy` is installed and signed in, and `/router gemini off`
 * turns them off.
 */

export const GEMINI = 'gemini'
export const GEMINI_TYPE = `model-router:${GEMINI}`

/**
 * The Gemini 4 models, with the numbers they were ranked on (fetched
 * 2026-12-01; sources in docs/gemini-models.md). `aa` is the Artificial
 * Analysis Intelligence Index at the model's highest thinking level,
 * `taskUsd` and `taskMin` AA's cost and time per task.
 */
export type GeminiModel = {
  base: string
  label: string
  input: number
  output: number
  aa: number
  taskUsd: number
  taskMin: number
  levels: readonly string[]
}

export const GEMINI_MODELS: readonly GeminiModel[] = [
  { base: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', input: 1.5, output: 7.5, aa: 54, taskUsd: 3.16, taskMin: 15.1, levels: ['low', 'medium', 'high', 'xhigh'] },
  { base: 'gemini-4-neon', label: 'Gemini 4 Neon', input: 3, output: 15, aa: 62, taskUsd: 6.44, taskMin: 22.9, levels: ['low', 'medium', 'high', 'xhigh'] },
  // Carbon costs more per task than Neon, scores lower and is slower: used only when Neon is missing.
  { base: 'gemini-4-carbon', label: 'Gemini 4 Carbon', input: 4, output: 20, aa: 60, taskUsd: 7.76, taskMin: 35.1, levels: ['low', 'medium', 'high'] },
]

/**
 * Which Gemini model and thinking level stands in for each Claude tier, in
 * order of preference. Hydrogen scores level with Sonnet (54 vs 55), Neon above
 * Opus (62 vs 59); for the tiniest edits Hydrogen's low level is enough.
 */
const PICKS: Record<RouterTier, readonly string[]> = {
  haiku: ['gemini-4-hydrogen-low', 'gemini-4-hydrogen-medium'],
  sonnet: ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-xhigh'],
  opus: ['gemini-4-neon-high', 'gemini-4-carbon-high', 'gemini-4-hydrogen-xhigh', 'gemini-4-hydrogen-high'],
  fable: ['gemini-4-neon-xhigh', 'gemini-4-neon-high', 'gemini-4-carbon-high', 'gemini-4-hydrogen-xhigh'],
}

/** The model id to run a task of `tier` on, from those the account lists; null when none fits. */
export function pickGeminiModel(tier: RouterTier, available: readonly string[]): string | null {
  const have = new Set(available)
  const pick = PICKS[tier].find(id => have.has(id))
  if (pick) return pick
  return available.find(id => id.startsWith('gemini-4-hydrogen')) ?? null
}

export function labelOf(id: string): string {
  const model = GEMINI_MODELS.find(m => id.startsWith(`${m.base}-`) || id === m.base)
  const level = model ? id.slice(model.base.length + 1) : ''
  if (model) return `${model.label}${level ? ` (${level})` : ''}`
  const claude = /^(claude-[a-z]+-\d+-\d+)-([a-z]+)$/.exec(id)
  if (claude) return `${familyLabel(claude[1] ?? id)} (${claude[2]}, Google plan)`
  return id
}

/** The best model the account has: what "up to" reads in the delegation text. */
export function bestGemini(available: readonly string[]): string | null {
  return pickGeminiModel('fable', available)
}

/** Model ids from `agy models`: the first column of each `gemini-…` line. */
export function parseModels(stdout: string): string[] {
  return stdout
    .split('\n')
    .map(line => line.trim().split(/\s+/)[0] ?? '')
    .filter(id => /^gemini-4-[a-z]+-[a-z]+$/.test(id))
}

/** Claude models Antigravity serves on the Google AI plan: `claude-opus-5-5-high` and the like. */
export function parseAgyClaude(stdout: string): string[] {
  return stdout
    .split('\n')
    .map(line => line.trim().split(/\s+/)[0] ?? '')
    .filter(id => /^claude-(opus|sonnet)-\d+-\d+-(low|medium|high|xhigh|max)$/.test(id))
}

/** Names of the MCP servers `agy mcp list` shows; none for "No MCP servers configured." */
export function parseMcpList(stdout: string): string[] {
  const names: string[] = []
  for (const raw of stdout.split('\n')) {
    const line = raw.trim()
    if (line === '' || /^no mcp servers/i.test(line) || /^(name|server|mcp servers?)\b/i.test(line) || /^[-=─]+$/.test(line)) continue
    const name = /^[•*\-\s]*([A-Za-z0-9_.-]+)/.exec(line)?.[1]
    if (name && !names.includes(name)) names.push(name)
  }
  return names
}

/** Finds `agy` on the PATH, or where its installer puts it. */
export const FIND_AGY = [
  '/bin/sh',
  '-lc',
  'command -v agy 2>/dev/null || { [ -x "$HOME/.local/bin/agy" ] && echo "$HOME/.local/bin/agy"; }',
]

/**
 * Finds `agy` on Windows, where `/bin/sh` may not exist: the PATH first (as
 * the app saw it at launch), then where the installers put it.
 */
export const FIND_AGY_WINDOWS = [
  'powershell',
  '-NoProfile',
  '-Command',
  "$c = Get-Command agy -ErrorAction SilentlyContinue; if ($c) { $c.Source; exit 0 }; " +
    "foreach ($p in @(\"$env:LOCALAPPDATA/agy/bin/agy.exe\", \"$env:USERPROFILE/.local/bin/agy.exe\")) { if (Test-Path $p) { $p; exit 0 } }; exit 1",
]

/** The command that finds `agy` on this system. */
export function findAgyArgv(system: string): string[] {
  const s = system.toLowerCase()
  return s.includes('windows') || s.includes('win32') || s.includes('mingw') ? FIND_AGY_WINDOWS : FIND_AGY
}

export const INSTALL_URL = 'https://antigravity.google/docs/cli/install'

/** The official installer for this system, or null where there is none to run. */
export function installArgv(system: string): string[] | null {
  const s = system.toLowerCase()
  if (s.includes('windows') || s.includes('win32') || s.includes('mingw')) {
    return ['powershell', '-NoProfile', '-Command', 'irm https://antigravity.google/cli/install.ps1 | iex']
  }
  if (s.includes('darwin') || s.includes('linux')) {
    return ['/bin/sh', '-c', 'curl -fsSL https://antigravity.google/cli/install.sh | bash']
  }
  return null
}

export const INSTALL_COMMAND = 'curl -fsSL https://antigravity.google/cli/install.sh | bash'

export const NO_GEMINI: GeminiState = {
  status: 'unknown',
  path: null,
  models: [],
  error: null,
  isDismissed: false,
  runs: 0,
  savedUsd: 0,
  claudeModels: [],
  mcp: [],
}

const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * Live activity for the claude-overlay: agy streams its events through a small
 * local filter (scripts/agy_stream.py) that keeps the overlay's agents file up
 * to date and still prints the one result line `--output-format json` would.
 */
export type AgyStream = { python: string; script: string; agentsFile: string }

/** Where a run's result is kept: beside its brief. */
export const resultPathOf = (briefPath: string): string => briefPath.replace(/\.md$/, '.result.json')

/**
 * The one command the Gemini helper runs: the brief is read from a file, so it is never retyped.
 * With `stream`, agy streams its events through the filter; the output is the same result JSON.
 */
export function agyCommand(agyPath: string, model: string, briefPath: string, stream: AgyStream | null = null, settingsPath: string | null = null): string {
  const settings = settingsPath ? ` --settings ${shellQuote(settingsPath)}` : ''
  const run = `${shellQuote(agyPath)} -p "$(cat ${shellQuote(briefPath)})" --model ${model}${settings}`
  if (!stream) return `${run} --output-format json --print-timeout 9m`
  return `${run} --output-format stream-json --print-timeout 9m | ${shellQuote(stream.python)} ${shellQuote(stream.script)} ${shellQuote(stream.agentsFile)} ${shellQuote(resultPathOf(briefPath))}`
}

/**
 * A python3 that can run the stream filter, without ever starting Apple's
 * "install the command line tools" dialog: /usr/bin/python3 on a Mac counts
 * only when the tools are installed. Prints the interpreter's path.
 */
export const FIND_PYTHON = [
  '/bin/sh',
  '-c',
  'p=$(command -v python3) || exit 1; if [ "$p" = /usr/bin/python3 ] && [ "$(uname)" = Darwin ]; then xcode-select -p >/dev/null 2>&1 || exit 1; fi; "$p" -c "import json, sys; print(sys.executable)"',
]

/** Windows has no POSIX shell for the pipe: it runs agy without the live filter. */
export const canStream = (system: string): boolean => !/windows|win32|mingw|cygwin|msys/i.test(system)

/** What the helper's brief turns into: the command to run, then the task for its check. */
export function wrapBrief(command: string, model: string, brief: string): string {
  return `Gemini model: ${labelOf(model)}

Run this command once with the Bash tool, with timeout 600000 (it can take minutes):

${command}

The task it hands to Gemini (already in the file the command reads; do not retype it):

${brief}`
}

export const GEMINI_PROMPT = `You hand one task to Gemini through Google's Antigravity CLI and report what it did. You do not do the task yourself.

How to work:
1. Run the command your brief gives, exactly as written, once, with the Bash tool and timeout 600000. Do not change it or retype the task into it.
2. It prints one line of JSON: "status" (SUCCESS when Gemini finished; INCOMPLETE when it stopped without finishing) and "response" (what Gemini says it did).
   When the command goes on in the background, wait until it has ended before you check or report anything; its output file then holds that line.
3. Check the work: run \`git status --short\` and \`git diff --stat\` when this is a git repository, and run the check the task names (a test, a build) once. Do not fix anything yourself.

Reply briefly: what Gemini changed (files), the result of your check, and anything the lead should know. Quote Gemini's response only as far as it helps.
If the output says a quota or usage limit ran out, make your last line: HANDOFF: the Google plan's quota ran out mid-run; Gemini's partial changes are kept in the working tree. Send the same task again and the router continues it on another model.
Otherwise, if the status is not SUCCESS, the command failed, or the check fails, make your last line: HANDOFF: <one-line reason>
When all went well, write no line that begins with HANDOFF.`

/** What a finished `agy -p --output-format json` run printed: its status and tokens. */
export type AgyRun = { status: string; tokensIn: number; tokensOut: number; cached: number; /** Why it stopped, when agy says so. */ error?: string }

export function parseAgyRun(stdout: string): AgyRun | null {
  const start = stdout.indexOf('{"conversation_id"')
  const text = start >= 0 ? stdout.slice(start) : stdout.trim()
  try {
    const v = JSON.parse(text.split('\n')[0] ?? '') as {
      status?: string
      error?: unknown
      usage?: { input_tokens?: number; output_tokens?: number; thinking_tokens?: number; cache_read_tokens?: number }
    }
    if (typeof v.status !== 'string') return null
    const u = v.usage ?? {}
    return {
      status: v.status,
      tokensIn: u.input_tokens ?? 0,
      tokensOut: (u.output_tokens ?? 0) + (u.thinking_tokens ?? 0),
      cached: u.cache_read_tokens ?? 0,
      ...(typeof v.error === 'string' && v.error !== '' ? { error: v.error } : {}),
    }
  } catch {
    return null
  }
}

/** What the lead hears about the Antigravity helper beyond the one line: strengths, the nudge. */
export type GeminiExtras = { strengths?: string | null; nudge?: string | null }

/** The delegation line for the Gemini helper, or null when it is not offered. */
export function geminiLine(state: GeminiState, extras: GeminiExtras = {}): string | null {
  if (state.status !== 'ready' || state.models.length === 0) return null
  const best = bestGemini(state.models)
  const hasStrong = best !== null && /neon|carbon/.test(best)
  const claude = state.claudeModels ?? []
  const claudeNote =
    claude.length > 0
      ? ` It can also run ${[...new Set(claude.map(id => familyLabel(id.replace(/-[a-z]+$/, ''))))].join(' and ')} on the same Google plan when those are the stronger fit.`
      : ''
  const mcp = state.mcp ?? []
  const tools = `Through agy it has its own web search, shell and file tools${mcp.length > 0 ? ` and these MCP servers: ${mcp.join(', ')}` : ''}, but none of this session's connectors, browser or conversation: when a task needs data from a connector (email, documents, calendar, a ticket), fetch it yourself first and put what it needs in the brief. When either plan runs out, the router moves the work to the next best model on the other plan by itself; a run cut off by a limit keeps its changes in the working tree, and sending the same task again continues it.`
  const head = `- ${GEMINI_TYPE} (Antigravity CLI, up to ${labelOf(best ?? state.models[0] ?? 'gemini')}): runs on the user's Google AI plan, so it spends none of their Claude usage.${claudeNote} Give it a self-contained task with everything it needs in the brief: a feature, a bug with a known cause, tests, a script, edits across a few files${hasStrong ? ', or a hard but self-contained part' : ''}. The router picks the model by the kind of task and how hard it is. Prefer it over the Claude helpers for such tasks; keep a Claude helper for a tiny edit, or for work that needs this session's connectors, browser or conversation. ${tools}`
  const more = [extras.strengths, extras.nudge].filter((t): t is string => typeof t === 'string' && t !== '')
  return more.length > 0 ? `${head}\n${more.map(t => t.split('\n').map(l => `  ${l}`).join('\n')).join('\n')}` : head
}

/**
 * MCP servers worth adding to agy so the Antigravity helper reaches more by
 * itself (sources in docs/strengths.md). `args` is what follows `agy` for the
 * ones that need no account; the rest need a key or an OAuth client the person
 * sets up, so the router only shows how.
 */
export type McpRecipe = { name: string; what: string; args: string[] | null; manual: string | null; needs: string | null }

export const MCP_RECIPES: readonly McpRecipe[] = [
  {
    name: 'context7',
    what: 'up-to-date docs for libraries and frameworks (Upstash)',
    args: ['mcp', 'add', 'context7', 'https://mcp.context7.com/mcp'],
    manual: null,
    needs: null,
  },
  {
    name: 'playwright',
    what: 'browser automation in Chromium, Firefox and WebKit, end-to-end tests (Microsoft); agy already drives Chrome itself',
    args: ['mcp', 'add', 'playwright', '--', 'npx', '@playwright/mcp@latest', '--headless', '--isolated'],
    manual: null,
    needs: null,
  },
  {
    name: 'github',
    what: "issues, pull requests and Actions (GitHub's official server)",
    args: null,
    manual: 'agy mcp add --header "Authorization: Bearer <token>" --header "X-MCP-Toolsets: repos,issues,pull_requests,actions" github https://api.githubcopilot.com/mcp/',
    needs: 'a GitHub personal access token',
  },
  {
    name: 'gmail, drive, calendar, docs',
    what: "Google Workspace (Google's official servers, one per product: https://gmailmcp.googleapis.com/mcp/v1 and so on)",
    args: null,
    manual: 'agy mcp add gmail https://gmailmcp.googleapis.com/mcp/v1  (then add an "oauth" block to ~/.gemini/config/mcp_config.json and sign in with /mcp in agy; see developers.google.com/workspace/guides/configure-mcp-servers)',
    needs: 'an OAuth client in a Google Cloud project with the Workspace MCP services enabled',
  },
]

/** `/router gemini connectors`: what agy has, and what is worth adding. */
export function connectorsText(state: GeminiState): string {
  const have = state.mcp ?? []
  const lines = [
    `MCP servers in agy: ${have.length > 0 ? have.join(', ') : 'none'}`,
    "This session's connectors (Gmail, Drive, Calendar and the other claude.ai connectors) are signed in through Anthropic and cannot be shared with agy: the lead fetches what a task needs and puts it in the brief.",
    '',
    'Worth adding to agy:',
  ]
  for (const r of MCP_RECIPES) {
    const isAdded = r.name.split(/,\s*/).some(n => have.includes(n))
    const how = isAdded
      ? 'added'
      : r.args
        ? `/router gemini connectors add ${r.name}`
        : `needs ${r.needs}: ${r.manual}`
    lines.push(`- ${r.name}: ${r.what}. ${how}`)
  }
  return lines.join('\n')
}

/** The rows `/router gemini` shows. */
export function geminiStatusText(state: GeminiState, isOn: boolean): string {
  const head = `Gemini helpers: ${isOn ? 'on' : 'off'}`
  const where =
    state.status === 'ready'
      ? `Antigravity CLI: ${state.path} · models: ${state.models.length > 0 ? state.models.map(labelOf).join(', ') : 'none listed'}`
      : state.status === 'missing'
        ? `Antigravity CLI not found. Install it with /router gemini install, or run: ${INSTALL_COMMAND}`
        : state.status === 'signed-out'
          ? `Antigravity CLI found at ${state.path}, but it lists no Gemini models: run \`agy\` once in a terminal to sign in, then /router gemini check.${state.error ? ` (${clip(state.error, 160)})` : ''}`
          : state.status === 'installing'
            ? 'Installing the Antigravity CLI…'
            : state.status === 'failed'
              ? `Install failed: ${clip(state.error ?? 'unknown error', 200)}. Install by hand: ${INSTALL_COMMAND}`
              : 'Antigravity CLI: not checked yet'
  const runs = state.runs > 0 ? `This session: ${state.runs} Gemini run${state.runs === 1 ? '' : 's'}, about $${state.savedUsd.toFixed(2)} of Claude usage not spent.` : ''
  return [
    head,
    where,
    runs,
    'Commands: /router gemini on · off · check · install · connectors',
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * agy denies MCP tools in headless runs (`agy -p`) unless settings allow them.
 * The rule `mcp(<server>/*)` in ~/.gemini/antigravity-cli/settings.json allows
 * one server's tools and nothing else. Returns the new file text, or null when
 * the rule is already there or the file cannot be read as JSON (left alone).
 */
export function withMcpAllow(settingsText: string | null, server: string): string | null {
  let o: Record<string, unknown> = {}
  if (settingsText !== null && settingsText.trim() !== '') {
    try {
      const v: unknown = JSON.parse(settingsText)
      if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
      o = v as Record<string, unknown>
    } catch {
      return null
    }
  }
  const rule = `mcp(${server}/*)`
  const perms = typeof o.permissions === 'object' && o.permissions !== null ? (o.permissions as Record<string, unknown>) : {}
  const allow = Array.isArray(perms.allow) ? perms.allow.filter((x): x is string => typeof x === 'string') : []
  if (allow.includes(rule) || allow.includes('mcp(*)')) return null
  return `${JSON.stringify({ ...o, permissions: { ...perms, allow: [...allow, rule] } }, null, 2)}\n`
}

/** What a Gemini run may never do without the person, whatever else it is allowed. */
export const AGY_RUN_DENY = ['command(git push)', 'command(sudo)'] as const

/**
 * The settings one headless run gets (`agy -p --settings <file>`). In print
 * mode every action agy would "ask" about is silently denied, and where its
 * terminal sandbox is missing (Windows, most of all) the preset falls back to
 * Request Review: every command and edit asks, so Gemini could change nothing.
 * Explicit allow rules win over the preset: writes inside the project and
 * commands are allowed for this run only, `git push` and `sudo` stay denied.
 * `--settings` replaces the saved permissions instead of adding to them, so the
 * person's own rules (MCP allows, denies, asks) are carried over; their ask and
 * deny rules still beat these allows. Returns the file text.
 */
export function agyRunSettings(settingsText: string | null, workspace: string): string {
  let o: Record<string, unknown> = {}
  if (settingsText !== null && settingsText.trim() !== '') {
    try {
      const v: unknown = JSON.parse(settingsText)
      if (typeof v === 'object' && v !== null && !Array.isArray(v)) o = v as Record<string, unknown>
    } catch {
      o = {}
    }
  }
  const perms = typeof o.permissions === 'object' && o.permissions !== null ? (o.permissions as Record<string, unknown>) : {}
  const list = (k: string): string[] => (Array.isArray(perms[k]) ? (perms[k] as unknown[]).filter((x): x is string => typeof x === 'string') : [])
  const add = (have: string[], more: readonly string[]): string[] => [...have, ...more.filter(r => !have.includes(r))]
  const permissions = {
    ...perms,
    allow: add(list('allow'), [`write_file(${workspace})`, 'command(*)']),
    deny: add(list('deny'), AGY_RUN_DENY),
    ask: list('ask'),
  }
  return `${JSON.stringify({ ...o, permissions }, null, 2)}\n`
}
