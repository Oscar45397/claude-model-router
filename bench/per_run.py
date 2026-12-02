#!/usr/bin/env python3
"""What the router saves each time it acts, on past sessions, by the rules 0.11.0 ships with.

Counts only the times it would have done something, and counts those that lost money too:

  hand-offs   every past run of a router helper (worker, quick-fix, expert, Gemini wrapper), priced the
              way /router now prices it: what the lead would have paid for those steps in its own
              conversation, less what the helper cost, less the hand-off (brief, report, extra requests).
  sorting     every past general-purpose subagent the classifier would have started a tier lower
              (verdicts from classify_history.py), the same tokens at the lower price.
  keeper      every wait in which the cache keeper would have pinged: 3 pings while waiting on the
              person, 8 while a subagent ran or the lead was mid-turn. Pings that bought nothing count.

Reads ~/.claude/projects only; asks no model. List prices.

  python3 bench/per_run.py
"""
import datetime
import glob
import json
import os
import statistics
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from analyze_sessions import RATES, cost, fam, steps  # noqa: E402

ROUTER = {"model-router:worker", "model-router:quick-fix", "model-router:expert", "model-router:gemini"}
EXTRA = {"haiku": 2, "sonnet": 3, "opus": 3, "fable": 3}
ORDER = ["haiku", "sonnet", "opus", "fable"]
TTL, MARGIN, MIN_CONTEXT, SURE_MAX, USER_MAX = 3600, 120, 30_000, 8, 3


def stamp(e):
    try:
        return datetime.datetime.fromisoformat(e["timestamp"].replace("Z", "+00:00")).timestamp()
    except (KeyError, ValueError, AttributeError):
        return None


def lead_events(path):
    """The lead's requests (time, model, tokens), when a turn was started, and each Agent call's brief."""
    seen, reqs, prompts, briefs = {}, [], [], {}
    for line in open(path, errors="replace"):
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if e.get("isSidechain"):
            continue
        m, at = e.get("message") or {}, stamp(e)
        if e.get("type") == "user" and at is not None:
            c = m.get("content")
            if isinstance(c, str) or not any(isinstance(b, dict) and b.get("type") == "tool_result" for b in c or []):
                prompts.append(at)
        u, mid = m.get("usage"), m.get("id")
        if e.get("type") != "assistant" or not u or not fam(m.get("model")):
            continue
        # One response is several lines, one per content block, each repeating its usage.
        called = []
        for b in m.get("content") or []:
            if isinstance(b, dict) and b.get("type") == "tool_use" and b.get("name") in ("Agent", "Task"):
                briefs[b.get("id")] = len(str((b.get("input") or {}).get("prompt", ""))) // 4
                called.append(b.get("id"))
        if mid in seen:
            seen[mid]["agents"] += called
            continue
        if at is None:
            continue
        cc = u.get("cache_creation") or {}
        seen[mid] = {
            "at": at, "model": fam(m["model"]), "in": u.get("input_tokens", 0), "out": u.get("output_tokens", 0),
            "read": u.get("cache_read_input_tokens", 0), "write": u.get("cache_creation_input_tokens", 0),
            "write1h": cc.get("ephemeral_1h_input_tokens", 0), "agents": called,
        }
        reqs.append(seen[mid])
    return reqs, prompts, briefs


def span(path):
    """When a subagent made its first and last request."""
    first = last = None
    if not os.path.exists(path):
        return None
    for line in open(path, errors="replace"):
        try:
            at = stamp(json.loads(line))
        except ValueError:
            continue
        if at is not None:
            first, last = (at if first is None else first), at
    return (first, last) if first is not None else None


def hand_off(lead, ctx, write, helper_tier, brief, report=300):
    i, o, r = RATES[lead]
    per = ctx * r + 500 * i * write + 300 * o
    return (brief * o + report * i * write + EXTRA[helper_tier] * per) / 1e6


def lead_would_pay(lead, ctx, write, st):
    """The helper's steps as the lead's own: its conversation and what the work added re-read, new tokens written."""
    i, o, r = RATES[lead]
    total, base, before = 0.0, None, 0
    for s in st:
        prompt = s["in"] + s["read"] + s["write"]
        base = prompt if base is None else base
        grown = max(0, prompt - base)
        total += ((ctx + min(before, grown)) * r + max(0, grown - before) * i * write + s["out"] * o) / 1e6
        before = grown
    return total


def hand_offs(sessions):
    rows = []
    for sid, (reqs, _, briefs, subs) in sessions.items():
        write = 2 if any(r["write1h"] for r in reqs) else 1.25
        sent = {a: r for r in reqs for a in r["agents"]}
        for meta in subs:
            try:
                d = json.load(open(meta))
            except (OSError, ValueError):
                continue
            if d.get("agentType") not in ROUTER or d.get("toolUseId") not in sent:
                continue
            run = meta.replace(".meta.json", ".jsonl")
            st = steps(run) if os.path.exists(run) else []
            if not st:
                continue
            at = sent[d["toolUseId"]]
            lead, ctx = at["model"], at["in"] + at["read"] + at["write"] + at["out"]
            spent = sum(cost(s) for s in st)
            would = lead_would_pay(lead, ctx, write, st)
            over = hand_off(lead, ctx, write, fam(st[0]["model"]), briefs.get(d["toolUseId"], 350))
            rows.append({"type": d["agentType"].split(":")[1], "lead": lead, "ctx": ctx, "steps": len(st),
                         "would": would, "spent": spent, "over": over, "net": would - spent - over})
    return rows


def sorting():
    out = os.path.join(HERE, "results", "classify_history.jsonl")
    if not os.path.exists(out):
        return None
    import re
    from classify_history import repriced, steps_by_call
    paths, rows, seen = steps_by_call(), [], 0
    for line in open(out):
        r = json.loads(line)
        m = re.match(r"\s*(haiku|sonnet|opus|fable)\b(.*)", r.get("verdict") or "", re.I)
        if not m or r["ran_on"] not in ORDER:
            continue
        seen += 1
        to = m.group(1).lower()
        if ORDER.index(to) >= ORDER.index(r["ran_on"]) or "critical" in m.group(2).lower():
            continue
        if r["named"] and r["user_named_model"]:
            continue
        path = paths.get(r["id"])
        if path and os.path.exists(path):
            rows.append({"cost": r["cost"], "net": r["cost"] - repriced(path, to) - 0.003})
    return seen, rows


def keeper(sessions):
    """Each wait the keeper would have pinged through, and what it came to."""
    waits, open_ends = [], []
    for sid, (reqs, prompts, _, subs) in sessions.items():
        spans = [s for s in (span(m.replace(".meta.json", ".jsonl")) for m in subs) if s]
        for n, prev in enumerate(reqs):
            nxt = reqs[n + 1] if n + 1 < len(reqs) else None
            ctx = prev["in"] + prev["read"] + prev["write"] + prev["out"]
            end = nxt["at"] if nxt else prev["at"] + 24 * 3600
            if ctx < MIN_CONTEXT or end - prev["at"] < TTL - MARGIN:
                continue
            started = next((p for p in prompts if prev["at"] < p <= end), None)
            sure = user = 0
            t, alive = prev["at"] + TTL - MARGIN, prev["at"] + TTL
            while t < end:
                is_sure = (nxt is not None and started is None) or any(a <= t <= b for a, b in spans)
                if is_sure and sure < SURE_MAX:
                    sure += 1
                elif not is_sure and user < USER_MAX:
                    user += 1
                else:
                    break
                alive = t + TTL
                t += TTL - MARGIN
            pings = sure + user
            if pings == 0:
                continue
            spent = pings * ctx * RATES[prev["model"]][2] / 1e6
            if nxt is None:
                open_ends.append(spent)
                continue
            prompt = nxt["in"] + nxt["read"] + nxt["write"]
            i, _, rd = RATES[nxt["model"]]
            w1 = min(nxt["write1h"], nxt["write"])
            extra = ((nxt["write"] - w1) * (i * 1.25 - rd) + w1 * (i * 2 - rd)) / 1e6
            was_rewrite = prompt >= MIN_CONTEXT and nxt["write"] >= 0.6 * prompt
            kept = was_rewrite and nxt["model"] == prev["model"] and nxt["at"] <= alive
            waits.append({"pings": pings, "sure": sure, "spent": spent, "saved": extra if kept else 0.0,
                          "kept": kept, "rewrite": extra if was_rewrite else 0.0})
    return waits, open_ends


def line(name, nets, basis=None):
    if not nets:
        print(f"{name}: no past runs")
        return
    won = sum(1 for n in nets if n > 0)
    text = (f"{name}: {len(nets)} runs · avg ${statistics.mean(nets):+.2f} a run · median ${statistics.median(nets):+.2f} · "
            f"{won} of {len(nets)} saved money · total ${sum(nets):+,.2f}")
    if basis:
        text += f" (with the router those runs cost {abs(sum(nets)) / basis:.0%} {'less' if sum(nets) >= 0 else 'more'} than without it)"
    print(text)


def main():
    sessions = {}
    for path in glob.glob(os.path.expanduser("~/.claude/projects/*/*.jsonl")):
        if "mr-bench-" in path:  # this folder's own benchmark runs are not real use
            continue
        reqs, prompts, briefs = lead_events(path)
        if reqs:
            sessions[path] = (reqs, prompts, briefs, glob.glob(path[:-6] + "/subagents/agent-*.meta.json"))
    print(f"{len(sessions)} lead sessions read\n")

    rows = hand_offs(sessions)
    line("hand-offs to router helpers", [r["net"] for r in rows], sum(r["would"] for r in rows))
    for kind in sorted({r["type"] for r in rows}):
        rs = [r for r in rows if r["type"] == kind]
        print(f"    {kind:10} {len(rs):2} runs · median {statistics.median(r['steps'] for r in rs):.0f} steps · "
              f"median lead conversation {statistics.median(r['ctx'] for r in rs) / 1000:.0f}k tokens · "
              f"avg net ${statistics.mean(r['net'] for r in rs):+.2f}")

    s = sorting()
    if s:
        seen, moved = s
        print()
        line(f"subagents started a tier lower ({len(moved)} of {seen} sorted)", [r["net"] for r in moved],
             sum(r["cost"] for r in moved))

    waits, open_ends = keeper(sessions)
    print()
    nets = [w["saved"] - w["spent"] for w in waits]
    line("cache keeper, per wait it pinged through", nets, sum(w["rewrite"] for w in waits))
    if waits:
        kept = [w for w in waits if w["kept"]]
        pings = sum(w["pings"] for w in waits)
        print(f"    {pings} pings (${sum(w['spent'] for w in waits):.2f}) · {len(kept)} of {len(waits)} waits ended with the "
              f"re-write avoided (${sum(w['saved'] for w in waits):,.2f}) · {sum(w['sure'] for w in waits)} pings were "
              f"while a subagent ran or the lead was mid-turn")
        print(f"    not in the average: sessions never returned to. If all {len(open_ends)} were left open, their pings "
              f"cost ${sum(open_ends):.2f} more for nothing")


if __name__ == "__main__":
    main()
