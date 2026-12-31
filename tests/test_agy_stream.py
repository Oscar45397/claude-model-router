"""Tests for scripts/agy_stream.py, the live filter between `agy --output-format stream-json`
and the claude-overlay's agents file.

Run from the repo root: python3 tests/test_agy_stream.py
tests/fixtures/agy-stream.ndjson is a real agy stream (a write_file and a read_file), with paths
replaced by /work/demo.
"""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "agy_stream.py"
STREAM = (ROOT / "tests" / "fixtures" / "agy-stream.ndjson").read_text(encoding="utf-8")
sys.path.insert(0, str(ROOT / "scripts"))
import agy_stream  # noqa: E402


def run(stdin, *args):
    r = subprocess.run([sys.executable, str(SCRIPT), *args], input=stdin, capture_output=True,
                       text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    return r.stdout


BASE = {"api": 1, "session_id": "s1", "id": "gemini-x", "agent_id": "a1", "name": "Make hello.txt",
        "status": "working", "activity": "Starting", "tokens": {"input": 0, "cache_read": 0, "output": 0}}

with tempfile.TemporaryDirectory() as d:
    rec = Path(d) / "gemini-x.json"
    rec.write_text(json.dumps(BASE), encoding="utf-8")

    # stdout: only the result, one line, as --output-format json prints it
    out = run(STREAM, str(rec))
    lines = out.strip().splitlines()
    assert len(lines) == 1, lines
    assert lines[0].startswith('{"conversation_id"'), lines[0]   # what parseAgyRun looks for
    res = json.loads(lines[0])
    assert res["status"] == "SUCCESS" and res["usage"]["input_tokens"] == 15542

    # the file: the record kept, live fields updated, tokens from the result
    got = json.loads(rec.read_text(encoding="utf-8"))
    assert {k: got[k] for k in ("session_id", "agent_id", "name", "status")} == \
        {"session_id": "s1", "agent_id": "a1", "name": "Make hello.txt", "status": "working"}
    assert got["tokens"] == {"input": 15542, "cache_read": 18090, "output": 542}, got["tokens"]
    assert got["activity"] == "Gemini finished: checking its work"
    assert got["updated"] > 0
    assert not [p for p in Path(d).iterdir() if p.name.endswith(".tmp")]   # no temp files left

    # cut short (no result event): a result line saying so, with the tokens so far
    partial = "\n".join(STREAM.splitlines()[:8]) + "\n"
    rec.write_text(json.dumps(BASE), encoding="utf-8")
    res = json.loads(run(partial, str(rec)).strip())
    assert res["status"] == "INCOMPLETE" and res["usage"]["input_tokens"] == 13290, res
    assert json.loads(rec.read_text(encoding="utf-8"))["activity"] == "Gemini stopped without a result"

    # no file (no overlay): never created, output unchanged
    missing = Path(d) / "none.json"
    assert json.loads(run(STREAM, str(missing)))["status"] == "SUCCESS"
    assert not missing.exists()
    # no argument at all
    assert json.loads(run(STREAM))["status"] == "SUCCESS"

    # lines that are not agy events (an error) pass through; blank lines are dropped
    out = run("error: not signed in\n\n", str(rec)).splitlines()
    assert out[0] == "error: not signed in" and json.loads(out[1])["status"] == "INCOMPLETE"

    # a file that is not a record stops live updates, never the output
    bad = Path(d) / "bad.json"
    bad.write_text("[1, 2]", encoding="utf-8")
    assert json.loads(run(STREAM, str(bad)))["status"] == "SUCCESS"
    assert bad.read_text(encoding="utf-8") == "[1, 2]"

# activity from each kind of step
live = agy_stream.Live(None)
live.event({"event": "init", "init": {"model": "gemini-4-neon-high"}})
assert live.activity == "Starting gemini-4-neon-high"
live.event({"event": "step_update", "step_update": {"step_type": "tool", "state": "ACTIVE", "tool_name": "run_command",
                                                    "tool_info": {"parameters": {"CommandLine": "npm   test"}}}})
assert live.activity == "run_command npm test", live.activity
live.event({"event": "step_update", "step_update": {"step_type": "tool", "state": "ACTIVE", "tool_name": "view_file",
                                                    "tool_info": {"parameters": {"AbsolutePath": "/a/b/c/d.ts"}}}})
assert live.activity == "view_file c/d.ts", live.activity
live.event({"event": "step_update", "step_update": {"step_type": "agent_response", "state": "ACTIVE", "step_index": 3,
                                                    "text_delta": "First line\nSecond "}})
live.event({"event": "step_update", "step_update": {"step_type": "agent_response", "state": "ACTIVE", "step_index": 3,
                                                    "text_delta": "line done"}})
assert live.activity == "Second line done", live.activity
live.event({"event": "step_update", "step_update": {"step_type": "agent_response", "state": "DONE", "step_index": 3,
                                                    "usage": {"input_tokens": 10, "output_tokens": 2,
                                                              "thinking_tokens": 3, "cache_read_tokens": 4}}})
assert live.tokens == {"input": 10, "cache_read": 4, "output": 5}
assert agy_stream.one_line("x" * 300).endswith("…") and len(agy_stream.one_line("x" * 300)) == 120

# The result line also goes beside the brief, for a run that went on in the background.
with tempfile.TemporaryDirectory() as d:
    kept = Path(d) / "brief-x.result.json"
    printed = run(STREAM, "", str(kept))
    assert json.loads(kept.read_text(encoding="utf-8")) == json.loads(printed.strip().splitlines()[-1])
    assert not list(Path(d).glob("*.part"))
    run("", "", str(kept))
    assert json.loads(kept.read_text(encoding="utf-8"))["status"] == "INCOMPLETE"
    run(STREAM, "", str(Path(d) / "not" / "there.json"))   # can't be written: the pipe goes on

print("agy_stream ok")
