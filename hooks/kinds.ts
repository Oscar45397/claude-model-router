/** The kinds of work the router tells apart (no imports: classify and routes both use it). */

export type TaskKind =
  | 'ui'
  | 'structured'
  | 'refactor'
  | 'debug'
  | 'feature'
  | 'script'
  | 'docs'
  | 'research'
  | 'long'
  | 'mechanical'

export const KINDS: readonly TaskKind[] = ['ui', 'structured', 'refactor', 'debug', 'feature', 'script', 'docs', 'research', 'long', 'mechanical']

export const KIND_LABEL: Record<TaskKind, string> = {
  ui: 'visual and UI design',
  structured: 'deeply nested structured files',
  refactor: 'multi-file refactors and architecture',
  debug: 'debugging unclear failures',
  feature: 'routine features and tests',
  script: 'scripts and automation',
  docs: 'docs and prose',
  research: 'research and summaries',
  long: 'reading very large codebases or files',
  mechanical: 'small mechanical edits',
}

export const isKind = (v: unknown): v is TaskKind => typeof v === 'string' && (KINDS as readonly string[]).includes(v)

/** What the classifier is told each kind means. */
export const KIND_HELP = `Kinds:
ui: visual or front-end design, UI components, CSS, SVG, layouts, look and feel.
structured: deeply nested structured files (JSON, YAML, config, schemas), strict formats.
refactor: multi-file refactors, architecture, moving code around.
debug: finding the cause of an unclear failure.
feature: a routine feature, function or tests.
script: a shell or Python script, automation, tooling.
docs: documentation, READMEs, prose.
research: looking things up, reading sources, summarising.
long: reading or searching a very large codebase, log or document at once.
mechanical: a typo, rename, string or number change, import, one-line edit.`

const KIND_RULES: readonly (readonly [TaskKind, RegExp])[] = [
  ['ui', /\b(ui|ux|css|scss|tailwind|svg|layout|styl(e|ing)|design|visual|look and feel|landing page|front-?end|component|button|theme|colou?rs?|animation|swiftui|figma|mock-?up|icon)\b/i],
  ['structured', /\b(json|ya?ml|toml|schema|config(uration)?|nested|manifest|plist|xml|openapi|structured)\b/i],
  ['debug', /\b(debug\w*|root cause|why (does|is)|investigat\w*|crash\w*|flaky|intermittent|stack ?trace|regression)\b/i],
  ['refactor', /\b(refactor\w*|architect\w*|restructur\w*|migrat\w*|split (up|into)|extract (a|the)? ?(module|class))\b/i],
  ['script', /\b(script|bash|shell|automat\w*|cron|makefile|pipeline|ffmpeg|python script)\b/i],
  ['docs', /\b(docs?|documentation|readme|changelog|guide|write-?up|explain\w*)\b/i],
  ['research', /\b(research|look up|find out|compare|summari[sz]e|sources?|benchmarks?)\b/i],
  ['long', /\b(whole (codebase|repo\w*)|entire (codebase|repo\w*)|across the (codebase|repo\w*)|huge|very large|(\d{3,}k|million) (lines|tokens)|long log)\b/i],
  ['mechanical', /\b(typos?|rename|reword|bump (the )?version|one-line|remove (the )?unused)\b/i],
]

/** The kind by keywords: the fallback when Haiku does not name one. */
export function kindByRules(text: string): TaskKind {
  for (const [kind, re] of KIND_RULES) if (re.test(text)) return kind
  return 'feature'
}

