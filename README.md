# model-router

A Claude Code mod that lowers what a long session costs. Your session's model is the **lead agent**; the router does three things for it, each only where it pays:

- **Keeps the lead's prompt cache from lapsing** while it waits on a helper or on you, so the next request reads the conversation instead of paying to write all of it again. In the sessions this was measured on, those re-writes were a sixth of everything the leads cost.
- **Hands work to cheaper helpers once the conversation is long.** A **Haiku** helper takes lists of small edits and a **Sonnet** helper routine, well-scoped tasks. A hand-off has a price of its own (a helper's first request, a brief, a report, a check), so the lead is briefed on it only when its conversation is long enough for that to pay, with the break-even numbers for its own context.
- **Starts subagents on the cheapest model that fits**, also when the lead named a dearer one, and moves one up by itself if it gets stuck.

Nothing is added to the system prompt, so the router never costs you a prompt cache. What it reports as saved is net of everything it spent, and it says so when it cost more than it saved. See [What it costs and what it saves](#what-it-costs-and-what-it-saves).

It works alongside [script-smith](https://github.com/Oscar45397/claude-script-smith), which keeps repetitive work off any model by having Claude write reusable scripts.

If you have Google's [Antigravity CLI](https://antigravity.google/docs/cli/install) (`agy`), a **Gemini** helper takes self-contained tasks on your Google AI plan instead of your Claude usage. It is on by default and offered only when `agy` is installed; `/router gemini off` turns it off.

Optionally (`/router up opus` or `/router up fable`), a cheaper lead such as Sonnet can hand its hardest part to a stronger **expert** helper, but only with a concrete reason that a reviewer checks.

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

The repository is public, so installing needs no GitHub account or credentials, only `git` on your machine.

Requires Claude Code 2.1.330 or newer: older versions cannot run a mod's hooks module. The cache keeper needs 2.1.334 or newer, the first version that reports when the prompt cache lapses; on older ones it does nothing and the rest works as described.

## What it does

- **Helper subagents**: `model-router:quick-fix` (Haiku) and `model-router:worker` (Sonnet), plus `model-router:expert` (Opus or Fable) when you turn it on. A helper that cannot finish ends its report with a `HANDOFF:` line.
- **Effort per tier**: the router sets each helper's effort on every step, so it follows the helper's tier even after a mid-run handover. `/router effort` picks a preset:

  | Preset | Haiku | Sonnet | Opus | Fable | Expert |
  | --- | --- | --- | --- | --- | --- |
  | lean | low | low | low | medium | medium |
  | balanced (default) | low | medium | medium | high | high |
  | thorough | medium | high | high | high | xhigh |

  Your lead's own effort is left to you.
- **Notes to the lead, never the system prompt**: what the lead needs to know reaches it as a note beside your prompt or a tool result, at the end of the conversation. The system prompt and the tools stay exactly as they were, so the prompt cache is never broken, in the lead or in any subagent.
  - *At the first prompt*: a few lines on the expert (if you turned it on), the advisor, and how to say a stronger model is needed. A Fable lead with neither gets no note.
  - *Once the conversation passes 100k tokens* (`/router at <n>k`, or `/router at always`): the briefing on handing work off, with what each request now costs and from how many requests of its own a hand-off to each helper is the cheaper way. It can arrive mid-turn, beside a tool result.
  - *When the conversation has doubled since* (and grown by 100k tokens at least): a two-line reminder with the new numbers.
  - After a compaction or `/clear` the notes are gone with the conversation, so they come again when they apply again.
- **Routing of general-purpose subagents**: Haiku sorts the brief and the subagent runs on the cheapest tier that fits, never above the lead. This also covers subagents **the lead names a model for** (`/router named off` leaves those alone), never above the named model. A named model is kept when the brief starts with `Needs <model>: <reason>`, when the work is critical, when your prompt for that turn names a model, or once you have told the session which model its subagents run on. When a named model is lowered, the lead reads why on the Agent call.
- **The cache keeper** (see [below](#the-cache-keeper)).
- **A smaller compaction window for helpers**: the worker and the expert compact at 200k tokens and the Haiku helpers at 100k, so a long run does not re-read hundreds of thousands of tokens on every step.
- **Learning that persists across sessions**. A helper counts as struggling when it:
  - gets stuck (see below), and the next tier takes over mid-run
  - hands the task back with `HANDOFF:`
  - gets the same brief again from the lead after it finished, or a brief saying its work was wrong ("redo", "still failing", "the helper missed…"). A follow-up that only touches the same files does not count, and neither does the same edit to a different file.

  Each struggle becomes a lesson, and similar tasks later start on the next tier up.

### The cache keeper

A lead's prompt cache lives an hour after its last request (five minutes on some plans). A request that comes later pays to write the whole conversation into the cache again, at twice the input price: 40 to 80 times what reading it costs. On a 300k-token Opus conversation that is about $2.40 instead of $0.06.

Shortly before the cache would lapse (two minutes on the one-hour cache, 45 seconds on the five-minute one), the keeper makes one small request that reads it, which starts its life over. The request is a fork of the conversation as the lead last sent it: it adds nothing to the conversation, has no tools, and asks for the single word "ok".

- **While the lead is sure to go on** (a helper or another subagent is still running, or the lead is mid-turn on a long tool call): up to 8 times in one wait.
- **While the session waits on you**: up to 3 times in one wait (`/router warm <n>`, 0 to 12), so the cache outlives a lunch break and lapses when you are gone for the afternoon.
- **Never** for a conversation under 30k tokens (cheap to write again), after you switched the session to another model, or with `/router warm off`.
- **A fuse**: if a ping is ever not served from the cache, the keeper turns itself off for the rest of that session and says so, because pinging a cold cache costs what it was meant to save.

Each ping costs one read of the conversation and comes off the savings at once. A re-write counts as avoided only when the lead's next request comes after the cache would have lapsed and still reads it. The first ping of a wait is shown in the transcript; `/router` has the totals:

```
Prompt cache kept warm: 1 ping · 1 re-write of the conversation avoided (~$2.34)
```

The keeper spends a little usage while nobody is typing. If you would rather it never did, `/router warm off`.

### What it costs and what it saves

Earlier versions priced every helper token at the lead's model and called the difference a saving. That overstated it: a helper's first request carries about 57k tokens of system prompt and tools before it has done anything, and the lead still writes a brief, reads a report and checks the result. From 0.11.0 the figures are net:

- **A router helper** (quick-fix, worker, expert, Gemini wrapper): for each of its requests, what the lead would have paid for that step itself, with its own conversation behind it, less what the helper cost, less the hand-off (the brief, the report, and two or three lead requests around them).
- **A sorted general-purpose subagent**: the same tokens at the model it would have run on, less what they cost on the model it ran on, less the Haiku call that sorted it.
- **The router's own calls** (sorting, the expert reviewer, the advisor, cache pings) all come off.

So a two-request typo fix handed off from a short conversation shows as costing more than it saved, and a twelve-request task handed off from a 400k-token conversation shows a real saving. From how many requests a hand-off pays (`hooks/economics.ts`, list prices, one-hour cache):

| Lead conversation | Opus → Sonnet worker | Opus → Haiku quick-fix | Fable → Sonnet worker |
| --- | --- | --- | --- |
| 30k tokens | 12 requests | 2 | 6 |
| 100k tokens | 8 | 2 | 5 |
| 300k tokens | 6 | 2 | 5 |

**Where the money went in the author's own sessions** (list prices, `bench/`; one person's use over a few weeks, so read it as a direction and not a promise):

| | Share |
| --- | --- |
| Lead requests | 72% of everything spent; subagents the other 28% |
| Whole-conversation re-writes after the lead's cache had lapsed | 17% of what the leads cost |
| Keeper replayed over those sessions (8 pings while helpers ran, 3 while waiting) | half of those re-writes avoided, for pings costing a tenth of what they saved: 9% off the leads' cost, net |
| Classifier replayed over the general-purpose subagents of those sessions | 1 in 8 would have started a tier lower: 4% off their cost |

**Per time it acts**, on the same sessions (`bench/per_run.py`; runs that lost money are counted):

| What it did | Times | Saved money | Average saved, net | With the router, those runs cost |
| --- | --- | --- | --- | --- |
| Handed work to a router helper (real past runs, priced the new way) | 13 | 11 | $0.64 | 42% less than without it |
| Started a subagent a tier lower (replay) | 10 | 10 | $7.22 | 31% less than without it |
| Kept the cache through a wait (replay) | 259 | 100 | $1.51 | 52% less than without it |

The keeper's median wait loses a few cents, because most long waits end after its allowance is used up; the 100 that end in time save about $4.50 each, which is where the average comes from.

Choosing a cheaper model for a subagent is the small lever; not paying twice for the same conversation is the large one. The replays are estimates from recorded usage: the keeper replay assumes every ping is served from the cache, and the classifier replay assumes the cheaper model needs no more steps. Run the same scripts over your own transcripts to see your own split.

### Gemini helper (optional)

`model-router:gemini` hands a task to Gemini through the Antigravity CLI (`agy -p`), so it runs on your Google AI plan and spends none of your Claude usage. A Haiku helper runs the command, checks the result (`git diff`, the check the brief names) and reports back like the other helpers. It never edits files itself, and the brief goes to Gemini from a file, so Haiku never retypes it.

- **Which model**: Haiku judges how hard the task is and what kind of work it is, and the strengths sheet picks the model (see *Routing by strength* below). By difficulty alone, routine work goes to Gemini 4 Hydrogen, hard work to Gemini 4 Neon at high, and the hardest to Neon at xhigh. Only models your account lists in `agy models` are used, so a plan without Neon gets Hydrogen. The ranking, with prices, benchmarks and sources, is in [docs/gemini-models.md](docs/gemini-models.md).
- **When the lead uses it**: for self-contained tasks with everything in the brief. Tiny edits stay with Haiku, and work that needs the session's connectors, browser or conversation stays with Claude.
- **First run**: each session checks for `agy` in the background. If it is not installed, the band above the prompt says so with **Install**, which runs Google's official installer (`curl -fsSL https://antigravity.google/cli/install.sh | bash`, or the PowerShell one on Windows), plus **Not now** and **Turn off Gemini**. If `agy` is installed but lists no Gemini models, the band asks you to run `agy` once in a terminal to sign in, with **Check again**. The last result is remembered, so the next session offers Gemini from its first prompt.
- **Savings**: each run's tokens, from agy's JSON output, are priced at the Claude tier the task was judged as and shown as Claude usage not spent (`/router gemini`). The band counts Gemini runs.
- **Default on**: `/router gemini off` hides it from the lead, and `/router gemini on` brings it back.
- **In the claude-overlay panel**: with [claude-overlay](https://github.com/Oscar45397/claude-overlay) installed (its `~/.claude/overlay` folder is there), each Gemini run shows under its session like any other subagent, in its Haiku helper's row: labelled with the Gemini model, with Gemini's latest step (`write_file src/queue.ts`) under the name, its tokens, and done, failed or stopped at the end. agy streams its events (`--output-format stream-json`) through a small local filter, `scripts/agy_stream.py`, which keeps the run's file `~/.claude/overlay/agents/gemini-<run>.json` up to date (the overlay's add-on Contract 4) and still prints the one result line the helper reads. The filter needs a `python3` (on a Mac, Apple's only when the command line tools are installed, so no install dialog pops up); without one, and on Windows, the run shows without live steps. Nothing is written without the overlay folder.
- **Gemini card**: the overlay also gets a **Gemini** card (`~/.claude/overlay/addons/gemini.json`): runs, tokens and Claude usage not spent today, this session and over the last 30 days, added up from one small file per session in `~/.claude/model-router/gemini/usage/`. These are counted on this computer. They are **not** your Google plan's quota: agy fetches that from Google when it needs it and keeps no copy on disk, and has no command that prints it, so the card does not show a percentage.
- **No tokens**: the run files, the filter and the card are local files only: no model calls, no network.

### Routing by strength

The Antigravity helper does not pick its model by difficulty alone. Haiku names three things for every brief, in the same one-line call: how hard it is, what **kind** of work it is (`ui`, `structured`, `refactor`, `debug`, `feature`, `script`, `docs`, `research`, `long`, `mechanical`), and whether it is **critical**. The **strengths sheet** in `hooks/routes.ts` then says which model does that kind of work best at that level, from published evidence ([docs/strengths.md](docs/strengths.md)). Kinds with no row of their own follow difficulty, as before: Hydrogen for routine work, Neon for hard work. Claude Opus and Sonnet 5.5 as Antigravity serves them (Google AI Pro and Ultra plans) are candidates too, so a kind where Claude is the stronger model still runs on your Google plan instead of your Claude usage. The lead sees a short version of the sheet in its briefing, so it knows which helper fits a task before it writes the brief.

Per the evidence: hard UI work, refactors, debugging and docs go to Claude Opus 5.5 served by Antigravity; reading very large codebases and research go to Neon (then Carbon); routine features, tests, scripts and structured files show no clear winner, so they stay on the cheap default.

**Critical work.** A brief about security, authentication, payments or money, production data or deploys, data loss, privacy, or legal or medical matters is critical (Haiku decides; keywords when it cannot be asked). Critical work is never balanced onto a cheaper model: on the Antigravity side it starts at the hard-work level of its kind's row, and a critical brief sent to the Sonnet worker or a general-purpose subagent goes to the lead's model instead. Quick fixes are fully specified and are not lifted.

**When a plan runs out.** The router keeps track of what ran out and until when, from the error's own wording ("resets in 2h"), or an hour when it does not say, in a record shared by all sessions:

- *Google quota, before a run*: the quota is one pool shared by every model Antigravity serves (Gemini, and Claude through Antigravity), so the whole plan counts as out. The task goes to the best fitting Claude helper instead: the Claude model in the strengths sheet's row for that kind of work, else the same level by difficulty, and for critical work the strongest the lead allows.
- *Google quota, mid-run*: agy's changes stay in the working tree and its result is kept next to its brief (`~/.claude/model-router/gemini/brief-*.result.json`). The helper hands back; sending the same task again starts the next model with a note to continue from those changes, with Gemini's own progress report. No lesson is learned against the model.
- *Claude usage limit*: a limit on a helper's tier (some plans limit Opus and Sonnet separately) marks that tier out. The cut-off run teaches no lesson; sent again, it goes to the Antigravity helper with the same note to continue, and further work for that tier goes there until the reset.
- *Claude running out while Gemini works*: Gemini's run is not affected. If its Haiku checker is cut off after Gemini finished, the run counts as Gemini's success, the changes stay, and a toast says where agy's result is.

**Lessons per model.** When an Antigravity run fails (a hand-back, a failed check) or the lead sends the same task again soon after, the router remembers that *this model* failed at *this kind* of task, for briefs like this one. The next similar brief of that kind skips that model for one about as strong, never a clearly weaker one: Neon failing at a UI task moves to Carbon or Opus, not down to Hydrogen. A run says nothing about the model, and teaches nothing, when it gave no result, when a limit or the 9-minute clock cut it off, or when the helper only wrote that there is nothing to hand back; a run that goes on in the background is judged when it is over. Lessons that versions up to 0.11.5 learned from such runs no longer count. Three clean runs of a similar task on that model drop the lesson again, and a lesson seen only once expires after 30 days. The tier lessons for Claude helpers work as before.

**Usage record and nudge.** Every finished helper run, Claude or Antigravity, goes into a record kept across sessions for 30 days: which model ran it, what kind of work it was, whether it went well, and its tokens. `/router usage` shows it per model, with the split between the Google plan and Claude over the last 7 and 30 days. When the Google plan took under 30% of at least 6 helper runs in the last week, the lead is told to lean on the Antigravity helper for tasks that could go either way. Nothing pulls the other way, and the record does not know your remaining quota on either plan: neither plan exposes it locally.

**Connectors.** agy has its own web search, shell and file tools, but none of the session's connectors: Gmail, Drive, Calendar and the other claude.ai connectors are signed in through Anthropic and cannot be handed to another program. The lead is told to fetch what a task needs from a connector first and put it in the brief. MCP servers you add to agy (`agy mcp add`, or `/router gemini connectors`) are listed to the lead, so it knows what the helper can reach by itself.

### Stuck, not busy

A helper is taken over only when it is stuck, never because it took many steps: a big task needs them. Stuck means one of these:

- the same action failed the same way 3 times with no success in between: the same build with the same error, or an edit whose text is not in the file
- more than half of its last 8 actions failed (5 or more)

Only actions that change or run something are judged: shell commands, edits and writes, and connector tools. These count neither way:

- looking around: reads, searches and read-only commands, even when they find nothing
- refusals that are not the model's doing: a permission prompt, the worktree guard, a blocked `sleep`, or a file that must be read before it is edited

Fixing one compile error after another, with edits that work in between, is progress and not a struggle. A helper that was stuck is judged afresh on the tier that takes over, and a continued helper is judged afresh on each run.

With the advisor on (the default), the first time a helper is stuck on a tier the router asks a stronger model for it before anything moves up (see [Asking a stronger model instead of moving up](#asking-a-stronger-model-instead-of-moving-up)). The next tier takes over only if the helper gets stuck again after the advice.

Before 0.5.0, a helper was also taken over after 15 steps on Haiku or 35 on Sonnet, and that taught a lesson. Those lessons are dropped when they load.

### Follow-ups go to the helper that has the files

When the lead starts a new helper for work on files a finished helper just handled, the router sends the brief to that helper instead (a SendMessage from the mod). The helper still has those files loaded, so it skips re-reading them and remembers what it just changed. If the lead or another helper edited one of those files since, the message names it so the helper reads it again.

The router only does this when it is cheaper than a fresh helper:

- the helper finished cleanly (not stuck, no hand-back or error), and no brief since said its work was wrong
- it runs on the same model the new brief would get: a pricier helper costs more than a fresh cheap one, and a cheaper one may not manage the task
- its prompt cache is still warm (within 80% of the cache lifetime its own requests show: about 4 minutes for a 5-minute cache, 48 for a 1-hour one)
- its context is small enough that resending it beats starting over: under 60K tokens on Haiku (whose price rises past 100K), 80K on the others
- helpers run in the background, so its report comes back as usual
- never the expert, whose every run needs the reviewer

The lead's Agent call then answers that the brief was passed on. The Agent call shows as an error row, but nothing failed. If the lead sends the same brief again, it gets a fresh helper, and that does not count as a failure either.

### Keeping upgrades earned

A stronger model always sounds like a good idea to the model asking for it, so every way up needs evidence:

- **The expert** is refused unless the brief starts with `Why expert: <what was tried and what is beyond the lead>` and a cheap Haiku reviewer accepts that reason. The reviewer refuses vague reasons ("it is complex", "a stronger model is more capable") and refuses when unsure. At most two expert runs are allowed per lead turn.
- **Above the lead's model**, a lesson must have been learned twice, and a helper must be plainly stuck: the same failure 4 times, or 3 times while most of its actions fail. One re-send or one ordinary stuck run only ever earns the lead's own tier.
- **Lessons come back down**: after 3 clean, quick runs of a lifted task, its lesson drops a tier, so the cheaper model gets another go. A lesson seen only once fades after 30 days.
- **Sorting general-purpose subagents** never sends one above the lead, or above the model the lead named for it.

### Suggesting a stronger model

When the session's own model looks stuck, the band above the prompt suggests moving up, with buttons to switch the session (`/model`), turn on the expert, or dismiss. It needs at least two points of evidence:

- the lead turn getting stuck, judged as for helpers, is one point, and plainly stuck is two. The number of tool calls or failures alone counts for nothing
- saying the same task still does not work once is one point, twice is two
- the lead ending its message with `Stronger model suggested: <reason>` is one point, and only after at least 5 tool calls

A helper that fails at the highest tier it may use (a `HANDOFF:` or getting stuck, plus another signal) suggests turning on the expert. Each task gets one suggestion at most, and a lead on Fable is never told to go higher.

A line above the prompt shows helpers per model, how many are running, cache re-writes avoided, the net estimate (saved, or how much more than without) and lessons learned, with an Off button. When the suggestion is to switch the session's model and the conversation is past 50k tokens, the band also says what the switch costs once: the whole conversation written into the new model's cache.

### Asking a stronger model instead of moving up

A cheaper model often needs one decision from a stronger model, not the stronger model doing the whole task. The advisor gives it that decision, and the task stays where it is:

- **The `ask` tool**: a helper, or a lead below Opus, calls `ask` with its question, the exact error and what it tried. The router adds what it saw: the brief, the actions that failed and what they printed, and the files the helper has open. It sends that to a stronger model, which answers with a decision and next steps, and the helper carries on on its own model.
- **Ask before handing over**: the first time a helper gets stuck on a tier, the router asks the stronger model itself and puts the answer after the failing result. The helper then gets a fresh chance on its tier. Only if it gets stuck again does the next tier take over, and being stuck again after the advice counts as plainly stuck. A lead below Opus that gets stuck is asked for in the same way before any suggestion to switch models.
- **Ask first, from the suggestion**: when the band suggests a stronger model to a lead below Opus, an **Ask Opus first** button sends the question and passes the answer to the lead as a message.

Whom it asks: the lead's model when that is stronger than the one asking, otherwise the next tier up. It never asks above Opus unless `/router up fable` allows Fable, so an Opus lead's own questions go nowhere by default, while its Haiku and Sonnet helpers ask Opus.

The stronger model reads a few thousand tokens, not the whole conversation, so a question to Opus costs about $0.03 to $0.05. A takeover of a Haiku helper with 40K tokens of context and 10 steps left costs about $0.30 on Sonnet. Each run, or each lead turn, may ask at most twice. Questions are counted in `/router`, their cost comes off the savings, and each one shows in `/router moves` with its answer, so `/router-ask` can tell whether the advice helped. `/router advisor off` turns it off: a stuck helper then hands over straight away.

This is model-router's own advisor, not Claude Code's `/advisor`. The built-in one forwards the whole conversation on every call, also runs on an Opus lead when the advisor is Opus, and returns Opus's advice encrypted, so the router could not record or explain it.

### Seeing what it saved, across sessions

`/router` is a short summary, like `/usage`:

```
Helpers this session: 5 started · 1 running · 1 moved up
Est. saved $2.61 net: the router cost $0.540 (helpers, hand-offs, its own calls) where Opus alone would have spent ~$3.15
Prompt cache kept warm: 2 pings · 1 re-write of the conversation avoided (~$2.34)

Where the savings went
  Sonnet  ████████████████ 100%  saved $0.410 · 2 helpers · ~310k tokens
  Haiku   cost $0.016 more · 3 helpers · ~105k tokens

Running now
  Sonnet  Add a retry to the uploader               0 steps · 2m

Sessions
  ● this session  demo · 5 helpers · saved $2.61 · 1 running
  ● 3m ago        website · 5 helpers · saved $1.50 · 2 running
    yesterday     game · 2 helpers · cost $0.021 more
  All 3 sessions since 28 Nov: 12 helpers · est. saved $4.09 net (the router cost $1.12)

Helpers on (Opus lead) · briefing from 100k tokens · cache keeper on (3) · expert off · advisor on · effort balanced · 4 lessons learned
```

A tier or a session where the hand-offs cost more than they saved says so (`cost $0.016 more`) and is not hidden in the total.

- **Running now** lists every subagent of this session that is still running, the router's helpers with their steps and any other (such as `Explore`) by its type.
- **Sessions** covers the other sessions too, the ones open now and the ones before. ● marks a session with helpers running. Each session keeps its totals in a file of its own under `~/.claude/model-router/sessions/`, so sessions running at the same time never overwrite each other. A session with helpers running writes at least once a minute, and one that has not written for 10 minutes no longer counts as running.
- `/router sessions` lists them all, with each session's first prompt and its helpers per model.
- The old long status is `/router status`.

### Asking why it moved up

Each time work moves to a stronger model, the router records the rule that fired and the facts behind it. Those are:

- the steps taken
- how many actions ran and how many failed
- which action kept failing, and with what error
- the last few actions, each with ✓ or ✗

This covers a stuck helper handing over, a helper starting a tier up because of a lesson or a re-sent task, a suggestion to switch models, an expert the reviewer let run or refused, and each question to the advisor with its answer.

`/router-ask <question>` (or `/router ask <question>`) gives Haiku those records, from this session and from other sessions in the last day, and has it answer your question. Haiku names the rule and the facts, then gives a verdict:

- **needed**: the same failure repeated, or most actions failed
- **doubtful**: it looks like an ordinary edit-and-test loop, or the facts are thin

That shows whether a move up was needed, or whether the task only took a lot of testing. `/router moves` shows the same records without Haiku. When the band suggests a stronger model, its **Why?** button asks the same question and shows the answer under the suggestion. With `/router rules`, Haiku is not asked and you get the records instead.

## Overlay add-on

With the [claude-overlay](https://github.com/Oscar45397/claude-overlay) desktop panel running, the router adds a **Model router** card under it: helpers started this session and how many run now, what they saved (and cost), how the helpers split across Haiku, Sonnet, Opus and Fable as bars, how many moved up or were reused, and the helpers and savings of your other sessions in the last 24 hours (from the session files under `~/.claude/model-router/sessions/`). It uses the overlay's add-on files (`~/.claude/overlay/addons/model-router.json`, see its `docs/ADDONS.md`), needs nothing installed, and does nothing when the overlay folder is not there.

- **Starts and stops with the session**: the card is written when a session starts and after each helper and lead turn, with a 30 minute lifetime, and taken down when the session ends. Several sessions share the one card; whichever wrote last wins.
- **The summary above the prompt stays away while the card shows.** The `Helpers: Haiku 1 · est. saved …` line and the "Helpers are off" line are not drawn while the overlay is running (its `state.json` was written in the last 2 minutes) and the card was written. A suggestion to move up a model is still drawn, because it needs an answer from you. If `state.json` is missing, broken or old, or the card was not written, the summary is drawn as before. The overlay does not tell add-ons when a card is switched off in its settings, so then the summary stays hidden: set **Prompt band** to Show.
- **Settings in the overlay** (Settings > Add-ons > Model router). The overlay allows four settings per card, so related router settings share a row and every combination has a choice:

  | Overlay setting | Choices | Is |
  | --- | --- | --- |
  | Helpers | Off, Own AI, Own rules, All AI, All rules | `/router off`; or on with `general off`/`general on` (Own/All) and `ai`/`rules` |
  | Helper effort | Lean, Balanced, Thorough | `/router effort <preset>` |
  | Expert above lead | Off, Opus, Fable | `/router up off`, `up opus`, `up fable` |
  | Advisor and Gemini | Both, Advisor only, Gemini only, Neither | `/router advisor on`/`off` and the Gemini helper on/off |

  There is no row for hiding the summary above the prompt. To keep it while the card shows, put `"band": "show"` in `~/.claude/overlay/addons/model-router.settings.json` (the default is to hide it).

- **Which setting wins**: the latest change. While the overlay is running, a choice made in its settings is applied (and stored like a `/router` change) the next time the card updates, within a turn. A `/router` command is written back to the overlay's `model-router.settings.json`, so the panel shows it. At the start of a session the overlay's saved choices apply when the overlay is running; with the overlay closed its file is ignored and the stored `/router` settings stand, then the built-in defaults (helpers on, general-purpose routing on, AI classifier, effort balanced, no expert above the lead).

## Commands

| Command | Does |
| --- | --- |
| `/router` | Short summary: this session, subagents running now, other sessions |
| `/router status` | Settings and the long status for this session |
| `/router sessions` | Every session with helpers, newest first |
| `/router moves` | Each move to a stronger model, with the rule and the facts |
| `/router usage` | Helper runs per model and kind of work over 7 and 30 days, the Google/Claude split, and what was learned per model |
| `/router-ask <question>` | Haiku explains the moves up from those facts (also `/router ask <question>`) |
| `/router on` / `off` | Turn the router on or off: helpers, notes, sorting and the cache keeper |
| `/router at <n>k` / `at always` | From how long a conversation the lead is briefed on handing work off (default 100k tokens) |
| `/router warm <n>` / `warm on` / `warm off` | The cache keeper: how many times in a row it reads the cache while the session waits on you (default 3, 0 to 12), or off |
| `/router named on` / `off` | Also sort general-purpose subagents the lead names a model for (on by default), or leave those alone |
| `/router advisor on` / `off` | Let a stuck or unsure model ask a stronger one and keep its task (on by default) |
| `/router up opus` / `up fable` / `up off` | Allow an expert helper above your session's model, reviewed per request |
| `/router effort lean` / `balanced` / `thorough` | How hard helpers think on each tier |
| `/router general on` / `off` | Route general-purpose subagents, or leave them alone |
| `/router ai` / `rules` | Haiku sorts general-purpose tasks and reviews expert requests, or keyword rules do |
| `/router gemini` | Gemini helper status: where `agy` is, which models, runs this session |
| `/router gemini on` / `off` | Offer the Gemini helper or not (on by default) |
| `/router gemini check` / `install` | Look for `agy` again, or run Google's installer |
| `/router gemini connectors` | MCP servers agy has, and recommended ones (`/router gemini connectors add context7` or `playwright`; GitHub and Google Workspace need a token or OAuth client and show how). Adding one also allows its tools in headless runs with `mcp(<name>/*)` in `~/.gemini/antigravity-cli/settings.json`, which `agy -p` otherwise denies |
| `/router lessons` | List what it learned |
| `/router forget` | Clear the lessons |
| `/router reset` | Reset this session's stats |

Savings are net estimates at Anthropic's list API prices, and can be negative. On a Pro or Max plan they stand in for how much of your usage limit you save.

## Files

- `hooks/register.tsx`: the hooks (prompts, subagent spawns, steps, tool calls, compaction, the cache keeper's timer, the band, `/router`)
- `hooks/helpers.ts`: the helper definitions and the notes the lead reads (first note, briefing, reminder)
- `hooks/economics.ts`: the cost model: what a lead request, a hand-off and a cache re-write cost, and from how many requests a hand-off pays
- `hooks/keeper.ts`: the cache keeper's rules: when it reads the cache, how often, and what counts as a hit
- `hooks/learn.ts`: lessons, task matching, struggle thresholds, evidence for suggestions
- `hooks/struggle.ts`: what counts as stuck, as opposed to busy
- `hooks/reuse.ts`: when a follow-up goes to a finished helper, and the message it gets
- `hooks/classify.ts`: tiers, the Haiku classifier and the expert reviewer
- `hooks/pricing.ts`: list prices and cost estimates
- `hooks/routes.ts`: the strengths sheet, picking a model by kind of task, lessons per model, the usage record and the nudge
- `hooks/kinds.ts`: the kinds of work and the keyword fallback for naming one
- `hooks/fallback.ts`: what ran out and until when, continuing a cut-off run, and what counts as critical
- `docs/strengths.md`: the evidence behind the strengths sheet
- `hooks/gemini.ts`: the Gemini models and how they are picked, the `agy` command, the installer, parsing agy's output
- `hooks/gemini-overlay.ts`: Gemini runs as claude-overlay agent files, the per-session totals and the Gemini card
- `scripts/agy_stream.py`: the live filter between agy's event stream and the overlay (`python3 tests/test_agy_stream.py`)
- `docs/gemini-models.md`: the Gemini models ranked by price and benchmarks, with sources
- `hooks/report.ts`: the `/router` summary, the sessions list and the per-session files
- `hooks/explain.ts`: what `/router-ask` hands Haiku, and the moves it reads
- `hooks/advise.ts`: the advisor: whom a model asks, the `ask` tool, and what the stronger model reads
- `hooks/card.ts`, `hooks/overlay.tsx`: the overlay add-on card, its settings and the summary check
- `tests/router.test.tsx`, `tests/overlay.test.tsx`: run with `claude plugin test .`
- `bench/`: the measurements behind the numbers above, read from your own transcripts under `~/.claude/projects` (no model calls unless noted):
  - `analyze_sessions.py`: what leads and subagents cost, per request
  - `per_run.py`: what each hand-off, each lowered subagent and each wait the keeper pinged through came to, net
  - `idle_rewrites.py`: cache re-writes after idle gaps, and a replay of the keeper over them (`--list` for each re-write)
  - `classify_history.py`: the router's own classifier over past general-purpose briefs (asks Haiku once per brief; `--summary` asks nothing)
  - `simulate_compaction.py`: what a smaller compaction window would have saved on past helper runs
  - `run.py`: an A/B run of fixed tasks with the router on and off (`--suite small|large`; paid, headless)

## License

MIT. See [LICENSE](LICENSE).
