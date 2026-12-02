#!/usr/bin/env python3
"""A/B benchmark for model-router: the same tasks, headless, with the router on and off.

Each run copies fixture/ into a fresh git repo, runs `claude -p <task>` there with Opus as the
lead, then runs the task's hidden check. Cost and tokens per model come from Claude Code's own
JSON result (total_cost_usd, modelUsage), so both arms are priced the same way.

  python3 bench/run.py                 # every task, both arms, 1 rep
  python3 bench/run.py --reps 2 --jobs 3
  python3 bench/run.py --tasks bugfix-dates --arms off
  python3 bench/run.py --summary       # only print and write the summary
  python3 bench/run.py --dry-run

Results append to bench/results/results.jsonl; runs already there are skipped, so a rerun picks
up where it stopped. bench/results/summary.csv holds one row per task and arm.
"""
import argparse
import concurrent.futures as cf
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
FIXTURE = HERE / "fixture"
RESULTS = HERE / "results"
RESULTS_FILE = RESULTS / "results.jsonl"
LOG_DIR = RESULTS / "logs"

ARM_SETTINGS = {
    "on": {},
    "off": {"enabledPlugins": {"model-router@model-router": False}},
}
SUFFIX = (
    "\n\nNotes: tests use the standard library's unittest "
    "(`python3 -m unittest discover -s tests -t .`); pytest is not installed. "
    "Finish all the work, including anything you hand to helpers, before your final answer."
)
# Since 0.11.0 the router adds nothing to the system prompt, so the arms are told apart by its helper types.
PROBE = (
    "Answer in one line only: is a subagent type named model-router:quick-fix available to you? "
    "Format exactly: AGENT=yes|no"
)
lock = threading.Lock()


def claude(prompt, cwd, arm, model, timeout, budget):
    cmd = [
        os.environ.get("CLAUDE_BIN", "claude"), "-p", prompt,
        "--model", model,
        "--output-format", "json",
        "--permission-mode", "bypassPermissions",
        "--no-session-persistence",
        "--settings", json.dumps(ARM_SETTINGS[arm]),
    ]
    if budget:
        cmd += ["--max-budget-usd", str(budget)]
    t0 = time.time()
    p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout)
    wall = time.time() - t0
    try:
        data = json.loads(p.stdout)
    except json.JSONDecodeError:
        data = {"is_error": True, "result": (p.stdout + p.stderr)[-2000:]}
    data["_wall_s"] = round(wall, 1)
    return data


def check(task, cwd):
    p = subprocess.run(
        [sys.executable, "-I", "-c", "import sys; sys.path.insert(0, '.')\n" + task["check"]],
        cwd=cwd, capture_output=True, text=True, timeout=120,
    )
    return p.returncode == 0, (p.stderr or p.stdout)[-600:]


def tokens(model_usage):
    """Sum tokens per model family (opus, sonnet, haiku, fable, other)."""
    out = {}
    for name, u in (model_usage or {}).items():
        fam = next((f for f in ("opus", "sonnet", "haiku", "fable") if f in name.lower()), "other")
        t = out.setdefault(fam, {"tokens": 0, "output": 0, "cost": 0.0})
        t["tokens"] += sum(u.get(k, 0) for k in (
            "inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"))
        t["output"] += u.get("outputTokens", 0)
        t["cost"] += u.get("costUSD", 0.0)
    return out


def run_one(task, arm, rep, args):
    work = Path(tempfile.mkdtemp(prefix=f"mr-bench-{task['id']}-{arm}-"))
    shutil.copytree(FIXTURE, work, dirs_exist_ok=True)
    subprocess.run("git init -q && git add -A && git -c user.email=b@b -c user.name=bench commit -qm fixture",
                   shell=True, cwd=work, check=True)
    try:
        data = claude(task["prompt"] + SUFFIX, work, arm, args.model, args.timeout, args.budget)
        ok, err = check(task, work)
    except subprocess.TimeoutExpired:
        data, ok, err = {"is_error": True, "result": "timeout"}, False, "timeout"
    diff = subprocess.run(["git", "diff", "--stat"], cwd=work, capture_output=True, text=True).stdout
    rec = {
        "task": task["id"], "kind": task["kind"], "arm": arm, "rep": rep, "model": args.model,
        "passed": ok, "check_error": None if ok else err,
        "cost_usd": data.get("total_cost_usd", 0.0),
        "by_model": tokens(data.get("modelUsage")),
        "turns": data.get("num_turns"), "wall_s": data["_wall_s"] if "_wall_s" in data else None,
        "is_error": data.get("is_error", False),
        "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    (LOG_DIR / f"{task['id']}-{arm}-{rep}.json").write_text(
        json.dumps({"record": rec, "result": data.get("result"), "diffstat": diff}, indent=1))
    with lock:
        with RESULTS_FILE.open("a") as f:
            f.write(json.dumps(rec) + "\n")
    shutil.rmtree(work, ignore_errors=True)
    return rec


def probe(arm, model):
    with tempfile.TemporaryDirectory() as d:
        data = claude(PROBE, d, arm, model, 180, None)
    return str(data.get("result", "")).strip(), data.get("is_error", False)


def load_results():
    if not RESULTS_FILE.exists():
        return []
    return [json.loads(l) for l in RESULTS_FILE.read_text().splitlines() if l.strip()]


def summarize():
    recs = load_results()
    if not recs:
        print("no results yet", file=sys.stderr)
        return
    rows, by = [], {}
    for r in recs:
        by.setdefault((r["task"], r["arm"]), []).append(r)
    for (task, arm), rs in sorted(by.items()):
        n = len(rs)
        fam = {}
        for r in rs:
            for k, v in r["by_model"].items():
                fam[k] = fam.get(k, 0) + v["tokens"]
        rows.append({
            "task": task, "kind": rs[0]["kind"], "arm": arm, "runs": n,
            "passed": sum(r["passed"] for r in rs),
            "avg_cost_usd": round(sum(r["cost_usd"] for r in rs) / n, 4),
            "avg_wall_s": round(sum(r["wall_s"] or 0 for r in rs) / n, 1),
            **{f"avg_{k}_tokens": round(fam.get(k, 0) / n) for k in ("opus", "sonnet", "haiku")},
        })
    with (RESULTS / "summary.csv").open("w") as f:
        f.write(",".join(rows[0].keys()) + "\n")
        for r in rows:
            f.write(",".join(str(v) for v in r.values()) + "\n")
    tot = {a: sum(r["avg_cost_usd"] for r in rows if r["arm"] == a) for a in ("on", "off")}
    for r in rows:
        print(f"{r['task']:18} {r['arm']:3}  ${r['avg_cost_usd']:.3f}  pass {r['passed']}/{r['runs']}  "
              f"opus {r['avg_opus_tokens']:>9,} sonnet {r['avg_sonnet_tokens']:>9,} haiku {r['avg_haiku_tokens']:>9,}",
              file=sys.stderr)
    if tot["off"]:
        print(f"TOTAL avg per task set: on ${tot['on']:.2f}  off ${tot['off']:.2f}  "
              f"saving {1 - tot['on'] / tot['off']:.0%}", file=sys.stderr)
    print(RESULTS / "summary.csv")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tasks", nargs="*", help="task ids (default: all)")
    ap.add_argument("--arms", nargs="*", default=["on", "off"], choices=["on", "off"])
    ap.add_argument("--reps", type=int, default=1)
    ap.add_argument("--jobs", type=int, default=2, help="runs at the same time")
    ap.add_argument("--model", default="opus", help="lead model for both arms")
    ap.add_argument("--timeout", type=int, default=1200, help="seconds per run")
    ap.add_argument("--budget", type=float, default=5.0, help="max USD per run (0: none)")
    ap.add_argument("--skip-probe", action="store_true")
    ap.add_argument("--summary", action="store_true", help="only summarize existing results")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--suite", default="small", choices=["small", "large"],
                    help="small: tasks.json -> results/; large: tasks-large.json -> results/large/")
    args = ap.parse_args()

    global RESULTS, RESULTS_FILE, LOG_DIR
    if args.suite == "large":
        RESULTS = HERE / "results" / "large"
        RESULTS_FILE, LOG_DIR = RESULTS / "results.jsonl", RESULTS / "logs"

    RESULTS.mkdir(parents=True, exist_ok=True)
    if args.summary:
        return summarize()
    tasks = json.loads((HERE / ("tasks-large.json" if args.suite == "large" else "tasks.json")).read_text())
    if args.tasks:
        tasks = [t for t in tasks if t["id"] in args.tasks]
    done = {(r["task"], r["arm"], r["rep"]) for r in load_results()}
    todo = [(t, a, rep) for rep in range(1, args.reps + 1) for t in tasks for a in args.arms
            if (t["id"], a, rep) not in done]
    print(f"{len(todo)} runs to do, {len(done)} already done", file=sys.stderr)
    if args.dry_run:
        for t, a, rep in todo:
            print(f"  {t['id']} {a} rep{rep}", file=sys.stderr)
        return

    if not args.skip_probe:
        for arm in args.arms:
            text, err = probe(arm, args.model)
            print(f"probe {arm}: {text}", file=sys.stderr)
            if err:
                sys.exit(f"probe failed for arm {arm}: {text}")
            want = "yes" if arm == "on" else "no"
            if f"AGENT={want}" not in text.replace(" ", ""):
                sys.exit(f"arm {arm} does not look like router {arm}: {text}")

    failed = 0
    with cf.ThreadPoolExecutor(args.jobs) as ex:
        futs = {ex.submit(run_one, t, a, rep, args): (t["id"], a, rep) for t, a, rep in todo}
        for fut in cf.as_completed(futs):
            try:
                r = fut.result()
                print(f"  {r['task']} {r['arm']} rep{r['rep']}: ${r['cost_usd']:.3f} "
                      f"{'PASS' if r['passed'] else 'FAIL'}", file=sys.stderr)
                failed += 0 if r["passed"] else 1
            except Exception as e:  # keep going
                failed += 1
                print(f"  {futs[fut]} crashed: {e}", file=sys.stderr)
    summarize()
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
