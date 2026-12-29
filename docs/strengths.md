# Which model is strongest at which kind of work

Gathered 2026-12-02. This is the evidence behind the strengths sheet (`KIND_PICKS` in `hooks/routes.ts`). Most figures are leaderboard snapshots from October to December 2026. Vendor model cards and launch posts are marked as vendor-reported; Vals, Artificial Analysis (AA), arena.ai and Design Arena are independent.

Where no benchmark separates the models, the sheet has no row for that kind of work, and the router falls back to difficulty (Hydrogen for routine work, Neon for hard work). Lessons from real runs correct the sheet over time.

## By kind of work

| Kind | Ranking | Evidence | Sheet (hard work) |
|---|---|---|---|
| ui | Opus > Sonnet xhigh ≈ Carbon ≈ Neon > Hydrogen | WebDev Arena (Nov 23): Opus 1820, Sonnet xhigh 1773, Carbon 1769, Neon 1765, Hydrogen 1701. Sonnet at high effort drops to 1715 [W]. Design Arena (Dec 1): Opus #2, Carbon #3, Sonnet #5 [DA] | Claude Opus 5.5 via agy, then Neon |
| structured | No evidence found | No IFBench, JSONSchemaBench or StructEval scores exist for these models | No row: by difficulty |
| refactor | Opus ≈ Sonnet > Carbon ≈ Neon > Haiku | Vals Code Migration: Sonnet 86.9, Opus 81.0, Haiku 52.4; Gemini 4 not tested [V]. FrontierCode: Opus 56 vs Carbon 51 [AAC]; Opus 47.3 vs Neon 46.2 [GN] | Claude Opus (Sonnet for routine) |
| debug | Opus > Sonnet > Haiku; for Gemini, only a vendor claim | SWE-bench Multimodal: Opus 70.2, Sonnet 58.3, Haiku 44.0; Gemini 4 not run [V]. Google's SWE-sweep favours Neon, but the gap shrinks on a shared harness [GN][DC] | Claude Opus (Sonnet for routine) |
| feature / tests | Effectively tied | Vibe Code Bench: Sonnet 80.9, Neon 80.2, Opus 78.5, Haiku 76.6, Hydrogen 76.2, Carbon 75.8 [V] | No row: Hydrogen, the cheapest |
| script | Opus ≈ Sonnet ≈ Carbon ≈ Neon > Hydrogen >> Haiku | Terminal-Bench 4.0 (Vals): Opus 65.2, Sonnet 64.1, Carbon 63.1, Neon 61.6, Hydrogen 54.0, Haiku 36.4 [V] | No row: by difficulty |
| docs | Opus ≈ Sonnet > Neon > Carbon ≈ Haiku | GDPval-AA: Opus 1846, Sonnet 1844, Haiku 1620. AA-Briefcase: Opus 1822, Sonnet 1811, Neon 1700, Carbon 1609 [AS][AAN][AAC][AAH] | Claude Opus (Sonnet for routine) |
| research | Opus for search-heavy work; Carbon and Neon where accuracy matters | Firecrawl search: Opus 79.0 [FC]. AA-Omniscience hallucination rate: Carbon 11%, Neon 14%, Opus 50% [AAC][SR] | Neon, then Carbon, then Opus |
| long | Carbon ≈ Neon >> Opus | GraphWalks 256K to 1M (vendor-reported): Carbon 96.2, Neon 95.2, Opus 66.8 [GC][GN] | Neon, then Carbon |
| mechanical | Cheapest wins | Haiku and Hydrogen are close on Vibe Code Bench; Carbon is slow on small tasks and Neon overthinks them [FL][DC] | No row: Hydrogen low |

The overall strength score used to keep fallbacks from being clearly weaker (`STRENGTH` in `hooks/routes.ts`) is the AA Intelligence Index: Neon 62, Carbon 60, Opus 59, Sonnet 55, Hydrogen 54 (see [gemini-models.md](gemini-models.md)).

## Claude Sonnet 5.6 or Opus 5.6

Gathered 2026-12-29. This is the evidence behind the `sonnet` and `opus` tier descriptions in `CLASSIFIER_SYSTEM` (`hooks/classify.ts`), which choose between the two for Claude helpers. All figures are vendor-reported [A].

Opus scores higher on every benchmark where Anthropic gives both, at twice the price per token, so Sonnet gets the work where the gap matters least: a clear goal with a way to check it.

| Benchmark | Opus 5.6 | Sonnet 5.6 |
|---|---|---|
| FrontierCode 2.0, xhigh (medium) | 57.6% (56) | 52.1% (47) |
| Terminal-Bench 4.1 | 73.0% | 67.9% |
| AA Intelligence Index, max (medium) | 65 (59) | 59 (49) |
| HealthBench Professional | 76.7% | 76.1% |
| AutomationBench (business workflows) | 63.0% | 50.0% |
| BenchCAD (visual reasoning) | 91.4% | 82.0% |
| RoboDojo Sim (robotics) | 82.2% | 59.6% |

Anthropic's model guide gives Opus multihour autonomous agents, large refactors, vision-heavy work and computer use, and Sonnet bug fixes, targeted code generation, data analysis, content, visual understanding and tool use [C]. The `KIND_PICKS` rows above name the 5.5 models because Antigravity serves no 5.6.

[A] https://www.anthropic.com/claude-opus-5-6-and-sonnet-5-6 · [C] https://platform.claude.com/docs/en/about-claude/models/choosing-a-model

## Caveats

- **Harness matters.** On the AA Coding Agent Index, Neon in Antigravity scores 59 and Opus in Claude Code 58. Opus served through Antigravity may score differently from Opus in Claude Code [AAN].
- **Weak spots.** Haiku is weak at terminal work (36%). Carbon is slow and uses many tokens on small tasks. Neon uses about 5.5K reasoning tokens on trivial tasks where Opus uses about 700. Opus has weak long-context recall [V][FL][GN].

## Connectors for agy

agy has its own web search, shell and file tools, and drives Chrome through its browser subagent. The claude.ai connectors (Gmail, Drive, Calendar and the rest) are signed in through Anthropic and cannot be handed to agy. MCP servers worth adding to agy (`/router gemini connectors`). In headless runs (`agy -p`), agy denies MCP tools unless `~/.gemini/antigravity-cli/settings.json` allows them with `permissions.allow: ["mcp(<name>/*)"]`; `connectors add` writes that rule:

- **Context7** (Upstash): library docs. Adding it needs no account; a free key raises its rate limits. https://github.com/upstash/context7
- **Playwright** (Microsoft): browser automation beyond Chrome. Needs no account. https://github.com/microsoft/playwright-mcp
- **GitHub** (official): needs a personal access token. https://github.com/github/github-mcp-server
- **Google Workspace** (official, one server per product): needs an OAuth client in a Google Cloud project. https://developers.google.com/workspace/guides/configure-mcp-servers

## Sources

[W] https://arena.ai/leaderboard/webdev · [DA] https://www.designarena.ai/leaderboard · [V] https://vals.ai/models/anthropic_claude-opus-5-5, https://www.vals.ai/models/anthropic_claude-sonnet-5-5, https://www.vals.ai/models/anthropic_claude-haiku-5-5, https://www.vals.ai/models/google_gemini-4-neon (and -carbon, -hydrogen) · [AS] https://anthropic.com/news/claude-sonnet-5-5 · [GN] https://deepmind.google/models/model-cards/gemini-4-neon/ · [GC] https://deepmind.google/models/model-cards/gemini-4-carbon/ · [AAC] https://artificialanalysis.ai/articles/gemini-4-carbon-new-number-1 · [AAN] https://artificialanalysis.ai/articles/gemini-4-neon-intelligence-gain · [AAH] https://artificialanalysis.ai/articles/claude-haiku-5-5 · [FC] https://www.firecrawl.dev/benchmarks/search-lift · [FL] https://flaviocopes.com/gemini-4-neon.md · [DC] https://www.datacamp.com/blog/gemini-4-neon · [SR] https://www.siliconreport.com/benchmarks/models/gemini-4-neon
