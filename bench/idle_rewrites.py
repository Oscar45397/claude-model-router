#!/usr/bin/env python3
"""What cache re-writes after idle gaps cost in past sessions, and what keeping the cache warm would have saved.

A lead's prompt cache lives one hour after its last request. A request that comes later pays to
write the whole conversation again, at twice the input price. This reads every lead transcript
under ~/.claude/projects, finds those re-writes (a request that reads almost nothing from the
cache and writes most of its prompt, after a gap), and replays a keeper that makes up to N cheap
cache-reading requests per idle period, each just before the cache would lapse. List prices.

  python3 bench/idle_rewrites.py            # totals and the keeper's replay for 1, 2, 3 pings
  python3 bench/idle_rewrites.py --list     # also each re-write
"""
import datetime
import glob
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from analyze_sessions import RATES, fam  # noqa: E402

TTL_MIN = 60
MIN_CONTEXT = 30_000


def requests(path):
    """One row per API response of the main conversation: time, model, tokens."""
    seen, out = set(), []
    for line in open(path, errors="replace"):
        try:
            e = json.loads(line)
        except ValueError:
            continue
        m = e.get("message") or {}
        u, mid = m.get("usage"), m.get("id")
        if e.get("type") != "assistant" or e.get("isSidechain") or not u or mid in seen or not fam(m.get("model")):
            continue
        seen.add(mid)
        try:
            at = datetime.datetime.fromisoformat(e["timestamp"].replace("Z", "+00:00")).timestamp()
        except (KeyError, ValueError):
            continue
        cc = u.get("cache_creation") or {}
        out.append({
            "at": at, "model": fam(m["model"]), "in": u.get("input_tokens", 0), "out": u.get("output_tokens", 0),
            "read": u.get("cache_read_input_tokens", 0), "write": u.get("cache_creation_input_tokens", 0),
            "write1h": cc.get("ephemeral_1h_input_tokens", 0),
        })
    return out


def cost(r):
    i, o, rd = RATES[r["model"]]
    w1 = min(r["write1h"], r["write"])
    return ((r["write"] - w1) * i * 1.25 + w1 * i * 2 + r["read"] * rd + r["out"] * o + r["in"] * i) / 1e6


def main():
    total = 0.0
    rewrites = []  # (gap minutes, tokens rewritten, model, what it cost over a cache read, changed model, session)
    for path in glob.glob(os.path.expanduser("~/.claude/projects/*/*.jsonl")):
        rs = requests(path)
        total += sum(cost(r) for r in rs)
        for prev, r in zip(rs, rs[1:]):
            prompt = r["in"] + r["read"] + r["write"]
            if prompt < MIN_CONTEXT or r["write"] < 0.6 * prompt:
                continue
            i, _, rd = RATES[r["model"]]
            w1 = min(r["write1h"], r["write"])
            extra = ((r["write"] - w1) * (i * 1.25 - rd) + w1 * (i * 2 - rd)) / 1e6
            rewrites.append(((r["at"] - prev["at"]) / 60, r["write"], r["model"], extra, prev["model"] != r["model"],
                             os.path.basename(path)[:8]))
    print(f"lead requests cost ${total:,.0f} in all; {len(rewrites)} whole-conversation re-writes cost ${sum(x[3] for x in rewrites):,.0f} of it")
    buckets = [("under 5 min (model switch, prompt change)", 0, 5), ("5 to 60 min", 5, 60), ("1 to 2 hours", 60, 120),
               ("2 to 3 hours", 120, 180), ("3 to 4 hours", 180, 240), ("4 to 8 hours", 240, 480), ("over 8 hours", 480, 1e9)]
    for name, lo, hi in buckets:
        xs = [x for x in rewrites if lo <= x[0] < hi]
        switched = sum(1 for x in xs if x[4])
        print(f"  {name:42} {len(xs):3} re-writes  ${sum(x[3] for x in xs):8.2f}" + (f"  ({switched} after a model switch)" if switched else ""))
    idle = [x for x in rewrites if x[0] >= TTL_MIN and not x[4]]
    print(f"\nafter the cache lapsed ({TTL_MIN}+ min idle, same model): {len(idle)} re-writes, ${sum(x[3] for x in idle):,.2f}")
    for pings in (1, 2, 3, 5):
        saved = spent = 0.0
        for gap, tokens, model, extra, _, _ in idle:
            read = tokens * RATES[model][2] / 1e6
            # a ping just before each lapse: n pings keep the cache until (n + 1) hours after the last request
            used = min(pings, int(gap // TTL_MIN))
            spent += used * read
            if gap < (pings + 1) * TTL_MIN:
                saved += extra
        print(f"  keeper with up to {pings} ping{'s' if pings > 1 else ' '} per idle period: saves ${saved:7.2f}, pings cost ${spent:6.2f}, net ${saved - spent:7.2f}")
    if "--list" in sys.argv:
        for gap, tokens, model, extra, switched, sid in sorted(rewrites, key=lambda x: -x[3]):
            print(f"  {sid} {model:6} gap {gap:8.1f} min  {tokens:>8,} tokens  ${extra:6.2f}{'  model switch' if switched else ''}")


if __name__ == "__main__":
    main()
