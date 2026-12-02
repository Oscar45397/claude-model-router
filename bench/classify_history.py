#!/usr/bin/env python3
"""Which past general-purpose subagents would the router's classifier have put on a cheaper model?

Reads every lead transcript under ~/.claude/projects, takes each general-purpose Agent call with
its brief, the model it ran on and what it cost (from its own transcript), and asks Haiku the
router's own sorting question (CLASSIFIER_SYSTEM in hooks/classify.ts). Prints what moving the
routine ones down a tier would have saved, at list prices. Resumable: verdicts are kept in
bench/results/classify_history.jsonl.

  python3 bench/classify_history.py            # classify what is not classified yet, then summarize
  python3 bench/classify_history.py --summary  # only summarize
  python3 bench/classify_history.py --dry-run  # list the briefs, ask nothing
"""
import concurrent.futures as cf
import glob
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from analyze_sessions import cost, fam, steps  # noqa: E402

OUT = os.path.join(HERE, "results", "classify_history.jsonl")
ORDER = ["haiku", "sonnet", "opus", "fable"]
NAMES_MODEL = re.compile(r"\b(opus|fable|sonnet|haiku)\b", re.I)


def ts_string(path, name):
    m = re.search(r"export const %s = `(.*?)`" % name, open(path).read(), re.S)
    return m.group(1)


def system_prompt():
    hooks = os.path.join(HERE, "..", "hooks")
    text = ts_string(os.path.join(hooks, "classify.ts"), "CLASSIFIER_SYSTEM")
    text = text.replace("${KIND_HELP}", ts_string(os.path.join(hooks, "kinds.ts"), "KIND_HELP"))
    return text.replace("${CRITICAL_HELP}", ts_string(os.path.join(hooks, "fallback.ts"), "CRITICAL_HELP"))


def briefs():
    for sub in glob.glob(os.path.expanduser("~/.claude/projects/*/*/subagents")):
        lead = os.path.dirname(sub) + ".jsonl"
        if not os.path.exists(lead):
            continue
        ran = {}
        for meta in glob.glob(sub + "/agent-*.meta.json"):
            try:
                d = json.load(open(meta))
            except (OSError, ValueError):
                continue
            st = steps(meta.replace(".meta.json", ".jsonl"))
            if st and d.get("toolUseId"):
                ran[d["toolUseId"]] = (fam(st[0]["model"]), sum(cost(s) for s in st), len(st))
        user_text = ""
        for line in open(lead, errors="replace"):
            try:
                e = json.loads(line)
            except ValueError:
                continue
            m = e.get("message") or {}
            if e.get("type") == "user" and isinstance(m.get("content"), str):
                user_text = m["content"]
            if e.get("type") != "assistant":
                continue
            for b in m.get("content") or []:
                if not (isinstance(b, dict) and b.get("type") == "tool_use" and b.get("name") in ("Agent", "Task")):
                    continue
                i = b.get("input") or {}
                if (i.get("subagent_type") or "general-purpose") != "general-purpose" or b.get("id") not in ran:
                    continue
                model, usd, n = ran[b["id"]]
                yield {
                    "id": b["id"], "session": os.path.basename(os.path.dirname(sub))[:8],
                    "description": i.get("description", ""), "prompt": i.get("prompt", ""),
                    "named": i.get("model"), "ran_on": model, "cost": round(usd, 3), "steps": n,
                    "user_named_model": bool(NAMES_MODEL.search(user_text[:4000])),
                }


def steps_by_call():
    """Every subagent's requests, by the id of the Agent call that started it."""
    out = {}
    for meta in glob.glob(os.path.expanduser("~/.claude/projects/*/*/subagents/agent-*.meta.json")):
        try:
            d = json.load(open(meta))
        except (OSError, ValueError):
            continue
        if d.get("toolUseId"):
            out[d["toolUseId"]] = meta.replace(".meta.json", ".jsonl")
    return out


def repriced(path, to):
    """What the same requests cost on `to`: every token the run used, at that model's prices."""
    return sum(cost({**s, "model": to}) for s in steps(path))


def ask(system, b):
    prompt = "Task:\n%s\n\nWhich tier?" % b["prompt"][:4000]
    p = subprocess.run(
        [os.environ.get("CLAUDE_BIN", "claude"), "-p", prompt, "--model", "haiku", "--system-prompt", system,
         "--output-format", "json", "--no-session-persistence", "--settings", '{"enabledPlugins":{"model-router@model-router":false}}'],
        capture_output=True, text=True, timeout=180, cwd="/tmp")
    try:
        d = json.loads(p.stdout)
    except ValueError:
        return None, 0.0
    return str(d.get("result", "")).strip().split("\n")[0], d.get("total_cost_usd", 0.0)


def summarize():
    rows = [json.loads(l) for l in open(OUT)] if os.path.exists(OUT) else []
    rows = [r for r in rows if r.get("verdict")]
    if not rows:
        sys.exit("nothing classified yet")
    total = sum(r["cost"] for r in rows)
    saved = kept_user = kept_critical = 0.0
    moved, paths = [], steps_by_call()
    for r in rows:
        m = re.match(r"\s*(haiku|sonnet|opus|fable)\b(.*)", r["verdict"], re.I)
        if not m or r["ran_on"] not in ORDER:
            continue
        to = m.group(1).lower()
        if ORDER.index(to) >= ORDER.index(r["ran_on"]):
            continue
        if "critical" in m.group(2).lower():
            kept_critical += r["cost"]
            continue
        if r["named"] and r["user_named_model"]:
            kept_user += r["cost"]
            continue
        # The same tokens at the lower model's prices. Cache reads cost the same on Fable and Opus, so that
        # move saves on input, output and cache writes only. It assumes the cheaper model needs no more steps.
        path = paths.get(r["id"])
        if not path or not os.path.exists(path):
            continue
        gain = r["cost"] - repriced(path, to)
        saved += gain
        moved.append((r["cost"], gain, r["ran_on"], to, r["description"][:50], m.group(2).strip(" |")[:50]))
    print(f"{len(rows)} general-purpose subagents, ${total:,.0f} at list prices")
    print(f"the classifier would start {len(moved)} of them a tier or more lower: about ${saved:,.0f} saved ({saved / total:.0%})")
    print(f"left alone: ${kept_critical:,.0f} judged critical, ${kept_user:,.0f} where the person's prompt named a model")
    for c, g, a, b, d, why in sorted(moved, reverse=True)[:25]:
        print(f"  ${c:>7.2f}  saves ${g:>6.2f}  {a:>6} -> {b:<6}  {d:50}  {why}")


def main():
    if "--summary" in sys.argv:
        return summarize()
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    done = {json.loads(l)["id"] for l in open(OUT)} if os.path.exists(OUT) else set()
    todo = [b for b in briefs() if b["id"] not in done and b["ran_on"] in ("opus", "fable")]
    print(f"{len(todo)} briefs to classify, {len(done)} done", file=sys.stderr)
    if "--dry-run" in sys.argv:
        for b in todo:
            print(f"  {b['session']} {b['ran_on']:6} ${b['cost']:>7.2f} {b['description'][:60]}", file=sys.stderr)
        return
    system, spent = system_prompt(), 0.0
    with cf.ThreadPoolExecutor(5) as ex, open(OUT, "a") as f:
        futs = {ex.submit(ask, system, b): b for b in todo}
        for fut in cf.as_completed(futs):
            b = futs[fut]
            try:
                verdict, usd = fut.result()
            except Exception as e:  # keep going
                verdict, usd = None, 0.0
                print(f"  failed: {b['description'][:40]} ({e})", file=sys.stderr)
            spent += usd
            if verdict:
                f.write(json.dumps({**{k: v for k, v in b.items() if k != "prompt"}, "verdict": verdict}) + "\n")
                f.flush()
    print(f"classifier calls cost ${spent:.2f}", file=sys.stderr)
    summarize()


if __name__ == "__main__":
    main()
