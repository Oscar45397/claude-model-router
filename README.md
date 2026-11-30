# model-router

A Claude Code mod that makes your session's model the **lead agent** and hands small work to cheaper helper subagents.

- Typos, renames, string or number changes, imports and few-line edits go to a **Haiku** helper (about 40x cheaper than Opus).
- Routine, well-scoped tasks such as a small feature, a bug with a known cause or tests go to a **Sonnet** helper (about 2x cheaper).
- The lead keeps the hard, ambiguous and cross-cutting work. Helpers run in the background, so it keeps working while they fix the small things, then checks their reports.

The lead's prompt cache stays warm, and each helper starts with a small, fresh context instead of the whole conversation.

## Install

At the prompt of a terminal Claude Code session:

```
/plugin install model-router --marketplace Oscar45397/claude-model-router
```

Answer `y` to add the marketplace, then pick a scope (user scope loads it in every session).

From a shell:

```
claude plugin install model-router --marketplace Oscar45397/claude-model-router
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `Oscar45397/claude-model-router`, then Add plugin.

This repository is private. Installing needs read access to it on GitHub, and a git credential for github.com on your machine (an SSH key, or `gh auth login` then `gh auth setup-git`). The install never prompts for one.

Requires Claude Code 2.1.330 or newer: older versions cannot run a mod's hooks module.

## What it does

- **Two helper subagents**: `model-router:quick-fix` (Haiku) and `model-router:worker` (Sonnet). A helper that cannot finish ends its report with a `HANDOFF:` line.
- **A delegation section in the lead's system prompt**, telling it when to hand work off, how to write a brief that stands alone, and when to do it itself. It is only added when the lead is above Haiku and can use the Agent tool, and its text never changes between requests, so it does not break the prompt cache.
- **Routing of general-purpose subagents**: when the lead starts one without picking a model, Haiku sorts the task and the subagent runs on the cheapest tier that fits, never above the lead.
- **Learning that persists across sessions**. A helper counts as struggling when it:
  - runs long (15 steps on Haiku, 35 on Sonnet), and the next tier takes over mid-run
  - hands the task back with `HANDOFF:`
  - has 3 or more failed tool calls
  - gets the same task again from the lead after it finished (the same edit to a different file does not count)

  Each struggle becomes a lesson, and similar tasks later start on the next tier up. Lessons never lift a helper above the lead's model.

A line above the prompt shows helpers per model, estimated savings and lessons learned, with an Off button.

## Commands

| Command | Does |
| --- | --- |
| `/router` | Status for this session |
| `/router on` / `off` | Turn helpers and delegation on or off |
| `/router general on` / `off` | Route general-purpose subagents, or leave them alone |
| `/router ai` / `rules` | Haiku sorts general-purpose tasks, or keyword rules do |
| `/router lessons` | List what it learned |
| `/router forget` | Clear the lessons |
| `/router reset` | Reset this session's stats |

Savings are estimates at Anthropic's list API prices. On a Pro or Max plan they stand in for how much of your usage limit you save.

## Files

- `hooks/register.tsx`: the hooks (system prompt, subagent spawns, steps, tool calls, the band, `/router`)
- `hooks/helpers.ts`: the helper definitions and the delegation instructions
- `hooks/learn.ts`: lessons, task matching, struggle thresholds
- `hooks/classify.ts`: tiers and the Haiku classifier
- `hooks/pricing.ts`: list prices and cost estimates
- `tests/router.test.tsx`: run with `claude plugin test .`
