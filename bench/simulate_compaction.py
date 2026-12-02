#!/usr/bin/env python3
"""What past helpers would have cost had they compacted their context at a lower window.

Replays every subagent transcript under ~/.claude/projects step by step. A helper's context is
re-read on every step, so its cost grows with the square of its length; a lower compaction
window caps that. The replay keeps each step's new tokens and output as they were, and at the
window pays for a compaction (one read of the context, a summary written out and cached, and
files read again afterwards), then goes on from the summary. An estimate, at list prices.

  python3 bench/simulate_compaction.py                 # windows 400k 300k 200k 150k 100k
  python3 bench/simulate_compaction.py 250000 120000
"""
import glob
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from analyze_sessions import RATES, cost, fam, steps  # noqa: E402

SUMMARY = 8_000      # tokens a compaction's summary takes
REREAD = 25_000      # tokens of files read again after a compaction
BASE_MAX = 60_000    # a helper's start-up prompt, at most


def replay(st, window):
    i, o, r = RATES[fam(st[0]["model"])]
    base = min(st[0]["in"] + st[0]["read"] + st[0]["write"], BASE_MAX)
    total, ctx, prev, compactions = 0.0, 0, 0, 0
    for n, s in enumerate(st):
        real = s["in"] + s["read"] + s["write"]
        delta = max(real - prev, 0) if n else real
        prev = real
        ctx += delta
        if n and ctx > window:
            total += (ctx * r + SUMMARY * o + (base + SUMMARY) * i * 1.25 + REREAD * i * 1.25) / 1e6
            ctx = base + SUMMARY + REREAD + delta
            compactions += 1
        # this step: what it newly wrote and said costs the same; what it re-read is the context
        w = min(delta, s["write"]) if n else s["write"]
        total += (max(ctx - w, 0) * r + w * i * 1.25 + s["in"] * i + s["out"] * o) / 1e6 if n else cost(s)
    return total, compactions


def main():
    windows = [int(a) for a in sys.argv[1:]] or [400_000, 300_000, 200_000, 150_000, 100_000]
    actual, sims, n = {}, {w: {} for w in windows}, 0
    comp = {w: 0 for w in windows}
    for f in glob.glob(os.path.expanduser("~/.claude/projects/*/*/subagents/agent-*.jsonl")):
        st = steps(f)
        if not st:
            continue
        n += 1
        m = fam(st[0]["model"])
        actual[m] = actual.get(m, 0) + sum(cost(s) for s in st)
        for w in windows:
            c, k = replay(st, w)
            sims[w][m] = sims[w].get(m, 0) + c
            comp[w] += k
    tot = sum(actual.values())
    print(f"{n} helpers, ${tot:,.0f} at list prices: " + ", ".join(f"{m} ${v:,.0f}" for m, v in sorted(actual.items(), key=lambda x: -x[1])))
    print(f"{'window':>10} {'cost':>10} {'saving':>8} {'compactions':>12}")
    for w in windows:
        c = sum(sims[w].values())
        print(f"{w:>10,} {c:>10,.0f} {1 - c / tot:>8.0%} {comp[w]:>12}")


if __name__ == "__main__":
    main()
