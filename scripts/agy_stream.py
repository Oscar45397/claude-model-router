#!/usr/bin/env python3
"""Filter for `agy -p ... --output-format stream-json`: live activity for the claude-overlay.

    agy -p "..." --output-format stream-json | python3 agy_stream.py <agents file> [<result file>]

Reads agy's events from stdin, one JSON object per line. While the run works it updates
`activity`, `tokens` and `updated` in the overlay's agents file (claude-overlay docs/ADDONS.md,
Contract 4), which model-router wrote before the run. It never creates that file: with no
overlay there is nothing to update. On stdout it prints only what `--output-format json` would:
the final result as one JSON line (plus any line that is not JSON, such as an error). A run
that ends without a result prints {"conversation_id", "status": "INCOMPLETE", "response", "usage"}.
That line also goes to the result file, so a run that went on in the background is still found.

Local only: no network, no model calls. Never fails the pipe: any error here only stops the
live updates.
"""
import json
import os
import sys
import tempfile
import time

MIN_GAP_S = 0.5           # write the file at most this often (a final write always goes out)
PARAM_KEYS = ("Path", "path", "AbsolutePath", "TargetFile", "File", "file", "CommandLine",
              "command", "Command", "Query", "query", "Url", "url", "Pattern", "pattern")


def one_line(text, limit=120):
    text = " ".join(str(text).split())
    return text if len(text) <= limit else text[:limit - 1].rstrip() + "…"


def short_path(p):
    parts = [x for x in str(p).replace("\\", "/").split("/") if x]
    return "/".join(parts[-2:]) if parts else str(p)


def tool_activity(step):
    name = step.get("tool_name") or (step.get("tool_info") or {}).get("name") or "tool"
    params = (step.get("tool_info") or {}).get("parameters") or {}
    arg = ""
    if isinstance(params, dict):
        for key in PARAM_KEYS:
            v = params.get(key)
            if isinstance(v, str) and v.strip():
                arg = short_path(v) if "ath" in key or "ile" in key else v
                break
    return one_line(f"{name} {arg}".strip())


class Live:
    def __init__(self, path):
        self.path = path
        self.base = None          # the record model-router wrote
        self.activity = None
        self.tokens = {"input": 0, "cache_read": 0, "output": 0}
        self.texts = {}           # step index -> reply text so far
        self.last_text = ""
        self.conversation = None
        self.written_at = 0.0
        self.dirty = False
        self.broken = path is None

    def add_usage(self, u):
        if not isinstance(u, dict):
            return
        self.tokens["input"] += int(u.get("input_tokens") or 0)
        self.tokens["cache_read"] += int(u.get("cache_read_tokens") or 0)
        self.tokens["output"] += int(u.get("output_tokens") or 0) + int(u.get("thinking_tokens") or 0)
        self.dirty = True

    def set_activity(self, text):
        if text and text != self.activity:
            self.activity = text
            self.dirty = True

    def write(self, force=False):
        if self.broken or not (self.dirty or force):
            return
        now = time.time()
        if not force and now - self.written_at < MIN_GAP_S:
            return
        try:
            if self.base is None:
                if not os.path.exists(self.path):
                    return            # no overlay file: nothing to keep live
                with open(self.path, encoding="utf-8") as f:
                    base = json.load(f)
                if not isinstance(base, dict):
                    self.broken = True
                    return
                self.base = base
            rec = dict(self.base)
            if self.activity:
                rec["activity"] = self.activity
            rec["tokens"] = dict(self.tokens)
            rec["updated"] = now
            folder = os.path.dirname(self.path) or "."
            fd, tmp = tempfile.mkstemp(dir=folder, prefix=".agy-", suffix=".tmp")
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    json.dump(rec, f)
                os.replace(tmp, self.path)
            except BaseException:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
                raise
            self.written_at, self.dirty = now, False
        except (OSError, ValueError, TypeError):
            self.broken = True        # e.g. a sandbox that may not write there: just stop

    def event(self, ev):
        """Handle one agy event; returns the final result dict for the result event."""
        kind = ev.get("event")
        if kind == "init":
            init = ev.get("init") or {}
            self.conversation = ev.get("conversation_id") or self.conversation
            self.set_activity(f"Starting {init.get('model') or 'Gemini'}")
        elif kind == "step_update":
            step = ev.get("step_update") or {}
            self.conversation = step.get("conversation_id") or self.conversation
            stype, state = step.get("step_type"), step.get("state")
            if stype == "tool":
                if state == "ACTIVE":
                    self.set_activity(tool_activity(step))
            elif stype == "agent_response":
                idx = step.get("step_index")
                delta = step.get("text_delta")
                if isinstance(delta, str) and delta:
                    text = self.texts.get(idx, "") + delta
                    self.texts[idx] = text
                    self.last_text = text
                    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
                    if lines:
                        self.set_activity(one_line(lines[-1]))
                elif state == "ACTIVE":
                    self.set_activity("Thinking")
            if state == "DONE":
                self.add_usage(step.get("usage"))
        elif kind == "result":
            res = ev.get("result") or {}
            u = res.get("usage") or {}
            self.tokens = {"input": int(u.get("input_tokens") or 0),
                           "cache_read": int(u.get("cache_read_tokens") or 0),
                           "output": int(u.get("output_tokens") or 0) + int(u.get("thinking_tokens") or 0)}
            status = res.get("status")
            self.set_activity("Gemini finished: checking its work" if status == "SUCCESS"
                              else f"Gemini ended: {status or 'no status'}")
            self.dirty = True
            return res
        return None


def keep(path, line):
    """The result beside the brief, whole or not at all."""
    if not path:
        return
    try:
        with open(path + ".part", "w", encoding="utf-8") as f:
            f.write(line + "\n")
        os.replace(path + ".part", path)
    except OSError:
        pass


def main(argv):
    live = Live(argv[1] if len(argv) > 1 else None)
    result_file = argv[2] if len(argv) > 2 else None
    result = None
    for line in iter(sys.stdin.readline, ""):
        text = line.strip()
        if not text:
            continue
        try:
            ev = json.loads(text)
        except ValueError:
            ev = None
        if not isinstance(ev, dict) or "event" not in ev:
            print(text, flush=True)   # not one of agy's events: an error, say. Pass it on.
            continue
        try:
            res = live.event(ev)
        except Exception:
            res = ev.get("result") if ev.get("event") == "result" else None
        if res is not None:
            result = res
            text = json.dumps(res, ensure_ascii=False)
            keep(result_file, text)
            print(text, flush=True)
            live.write(force=True)
        else:
            live.write()
    if result is None:
        live.set_activity("Gemini stopped without a result")
        live.write(force=True)
        t = live.tokens
        text = json.dumps({"conversation_id": live.conversation or "", "status": "INCOMPLETE",
                           "response": live.last_text.strip()[-2000:],
                           "usage": {"input_tokens": t["input"], "output_tokens": t["output"],
                                     "thinking_tokens": 0, "cache_read_tokens": t["cache_read"]}},
                          ensure_ascii=False)
        keep(result_file, text)
        print(text, flush=True)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:
        sys.exit(130)
