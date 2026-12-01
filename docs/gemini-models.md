# Gemini models for the router, ranked

Fetched 2026-12-01. The ranking uses only published numbers, no opinions: price per token, the Artificial Analysis (AA) Intelligence Index, and AA's measured cost and time per task. Claude models are on the same scale for comparison.

## The numbers

| Model | Input $/1M | Output $/1M | AA Intelligence Index | AA cost / task | AA time / task | Terminal-Bench 4.1 | Plans (Antigravity) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Gemini 4 Neon (xhigh) | 3.00 | 15.00 | **62** | $6.44 | 22.9 min | 65.2% | Pro, Ultra, Enterprise |
| Gemini 4 Carbon (high) | 4.00 | 20.00 | 60 | $7.76 | 35.1 min | 65.2% (TB 4.0) | Pro, Ultra, Enterprise |
| Claude Opus 5.5 (max) | 4.00 | 20.00 | 59 | $10.04 | 25.1 min | 65.8% | n/a |
| Claude Sonnet 5.5 (max) | 2.00 | 10.00 | 55 | $10.02 | 31.5 min | 63.9% | n/a |
| Gemini 4 Hydrogen (xhigh) | 1.50 | 7.50 | 54 | $3.16 | **15.1 min** | 57.0% | every plan, free included |
| Gemini 4 Argon (high) | 4.00 | 20.00 | 51 | $7.06 | 24.8 min | 57.1% (TB 4.0) | Enterprise only |
| Claude Haiku 5.5 (max) | 0.10 | 0.50 | 37 | **$0.41** | 15.2 min | n/a | n/a |

Gemini prices are Google's API list prices, standard tier, with no context-length tiers. Cached input costs $0.15 for Neon, $0.075 for Hydrogen and $0.20 for Carbon and Argon. Context is 1M tokens through the API; the Antigravity app limits Neon to 512K.

Run through the Antigravity CLI, the router's Gemini helper is paid by your Google AI plan's quota, not per token. The prices above are for comparison only.

Not found on any official page, so not used: SWE-bench Verified, GPQA Diamond, and output tokens per second for Gemini 4. Terminal-Bench numbers are Google-reported. Version 4.0 and 4.1 rows cannot be compared with each other.

## Ranking: cost against score

A model is **dominated** when another one scores higher on the AA index and also costs less per task. The models no other model beats on both are, from cheapest to strongest:

1. **Claude Haiku 5.5**: $0.41 per task, index 37
2. **Gemini 4 Hydrogen**: $3.16 per task, index 54. It is also the fastest per task.
3. **Gemini 4 Neon**: $6.44 per task, index 62, the highest index of all

Dominated:

- **Carbon**: Neon scores higher (62 vs 60), costs less per task ($6.44 vs $7.76) and is faster.
- **Argon**: Hydrogen scores higher (54 vs 51) at less than half the cost. It is also Enterprise-only in Antigravity.
- **Opus 5.5 and Sonnet 5.5**, on these numbers alone: Neon beats both. They stay the lead and the in-session helpers, since they are the only models that see this session's tools and conversation.

## What the router does with it

This table is the difficulty-only ranking. Since 0.10.0 the router first looks at the kind of task: see [strengths.md](strengths.md) and *Routing by strength* in the README. For kinds without a row of their own, the table below still applies.

The Gemini helper (`model-router:gemini`) runs `agy -p` on the model below. Which model depends on how hard Haiku judges the task, using the same sorting as general-purpose subagents.

| Task judged as | Gemini model | Why |
| --- | --- | --- |
| haiku (trivial) | Hydrogen low | The fastest; anything more is wasted on a one-line change |
| sonnet (routine) | Hydrogen high | Scores level with Sonnet (54 vs 55) at a third of the cost per task |
| opus (hard) | Neon high, else Carbon high, else Hydrogen xhigh | Neon scores above Opus |
| fable (hardest) | Neon xhigh, else Neon high, else Carbon high | Neon at its highest level |

Only models that `agy models` lists for your account are picked. A free or Plus plan gets Hydrogen only. The Orchestrator models are not used, because they are a planner and executor pair for interactive sessions, and Argon is not used because it is dominated.

## Sources

- Google AI Studio pricing: https://aistudio.google.com/docs/pricing
- Google AI Studio models: https://aistudio.google.com/docs/models
- Antigravity models and plans: https://antigravity.google/docs/models/
- Neon launch: https://antigravity.google/blog/gemini-4-neon-in-google-antigravity/
- Hydrogen launch: https://antigravity.google/blog/gemini-4-hydrogen-in-google-antigravity
- DeepMind model cards (Terminal-Bench): https://deepmind.google/models/gemini/
- Artificial Analysis leaderboard (index, cost and time per task): https://artificialanalysis.ai/leaderboards/models
- Antigravity CLI install: https://antigravity.google/docs/cli/install
