#!/usr/bin/env python3
"""What helpers really cost in past sessions, from Claude Code's own transcripts.

For every session under ~/.claude/projects that started subagents, prints per helper: its model,
steps, the cache it wrote on its first step (its start-up cost), its average context and what it
cost, split into start-up, cache reads, other writes and output. Also the lead's context when
it sent each helper. List prices from hooks/pricing.ts.

  python3 bench/analyze_sessions.py                # every session with subagents
  python3 bench/analyze_sessions.py <session-id>   # one session
  python3 bench/analyze_sessions.py --csv out.csv
"""
import csv
import glob
import json
import os
import sys

RATES = {  # $ per million: input, output, cache read
    "fable": (8, 40, 0.2), "opus": (4, 20, 0.2), "sonnet": (2, 10, 0.1), "haiku": (0.1, 0.5, 0.01),
}


def fam(model):
    return next((f for f in RATES if f in (model or "").lower()), None)


def steps(path):
    """One usage per API response (a response's content blocks repeat its usage)."""
    seen, out = {}, []
    for line in open(path, errors="replace"):
        try:
            e = json.loads(line)
        except ValueError:
            continue
        m = e.get("message") or {}
        u, mid = m.get("usage"), m.get("id")
        if e.get("type") != "assistant" or not u or not fam(m.get("model")):
            continue
        # One response is several lines, one per content block: its Agent calls may be on a later one.
        agents = [b.get("id") for b in (m.get("content") or []) if isinstance(b, dict)
                  and b.get("type") == "tool_use" and b.get("name") in ("Agent", "Task")]
        if mid in seen:
            seen[mid]["agents"] += agents
            continue
        cc = u.get("cache_creation") or {}
        seen[mid] = {
            "model": m["model"], "in": u.get("input_tokens", 0), "out": u.get("output_tokens", 0),
            "read": u.get("cache_read_input_tokens", 0), "write": u.get("cache_creation_input_tokens", 0),
            "write1h": cc.get("ephemeral_1h_input_tokens", 0), "agents": agents,
        }
        out.append(seen[mid])
    return out


def cost(s, parts=False):
    i, o, r = RATES[fam(s["model"])]
    w1 = min(s["write1h"], s["write"])
    write = ((s["write"] - w1) * i * 1.25 + w1 * i * 2) / 1e6
    read, outc, inp = s["read"] * r / 1e6, s["out"] * o / 1e6, s["in"] * i / 1e6
    return (write, read, outc + inp) if parts else write + read + outc + inp


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    out_csv = sys.argv[sys.argv.index("--csv") + 1] if "--csv" in sys.argv else None
    if out_csv in args:
        args.remove(out_csv)
    rows = []
    for sub in sorted(glob.glob(os.path.expanduser("~/.claude/projects/*/*/subagents"))):
        sid = os.path.basename(os.path.dirname(sub))
        if args and not any(sid.startswith(a) for a in args):
            continue
        lead = steps(os.path.dirname(sub) + ".jsonl") if os.path.exists(os.path.dirname(sub) + ".jsonl") else []
        lead_ctx = [s["in"] + s["read"] + s["write"] for s in lead]
        sends = [c for s, c in zip(lead, lead_ctx) if s["agents"] for _ in s["agents"]]
        for n, f in enumerate(sorted(glob.glob(sub + "/agent-*.jsonl"), key=os.path.getmtime)):
            st = steps(f)
            if not st:
                continue
            meta = {}
            try:
                meta = json.load(open(f.replace(".jsonl", ".meta.json")))
            except (OSError, ValueError):
                pass
            first = st[0]
            startup = cost({**first, "read": 0, "out": 0, "in": 0})
            w, r, o = (sum(x) for x in zip(*(cost(s, True) for s in st)))
            ctx = [s["in"] + s["read"] + s["write"] for s in st]
            rows.append({
                "session": sid[:8], "agent": (meta.get("agentType") or "?")[:28], "model": fam(first["model"]),
                "steps": len(st), "first_write": first["write"], "first_read": first["read"],
                "avg_ctx": round(sum(ctx) / len(ctx)), "cost": round(w + r + o, 3), "startup": round(startup, 3),
                "reads": round(r, 3), "writes": round(w - startup, 3), "output": round(o, 3),
                "lead_ctx_at_send": sends[n] if n < len(sends) else "",
            })
    if not rows:
        sys.exit("no sessions with subagents found")
    cols = list(rows[0])
    if out_csv:
        with open(out_csv, "w", newline="") as f:
            w = csv.DictWriter(f, cols)
            w.writeheader()
            w.writerows(rows)
    print(" ".join(f"{c:>10}" if c not in ("agent",) else f"{c:28}" for c in cols))
    for r in rows:
        print(" ".join(f"{str(r[c]):>10}" if c != "agent" else f"{r[c]:28}" for c in cols))
    for m in ("haiku", "sonnet", "opus", "fable"):
        rs = [r for r in rows if r["model"] == m]
        if rs:
            t = sum(r["cost"] for r in rs)
            print(f"\n{m}: {len(rs)} helpers, ${t:.2f} total, start-up {sum(r['startup'] for r in rs) / t:.0%} of it, "
                  f"median first write {sorted(r['first_write'] for r in rs)[len(rs) // 2]:,} tokens, "
                  f"median steps {sorted(r['steps'] for r in rs)[len(rs) // 2]}", file=sys.stderr)


if __name__ == "__main__":
    main()
