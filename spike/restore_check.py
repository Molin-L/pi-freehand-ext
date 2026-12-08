#!/usr/bin/env python3
"""Throwaway M0 spike (b): byte-equality of restored messages.

Reads spike/out/mock-requests.jsonl from a run-omit-restore.sh run. For each
provider, takes the SECOND request that holds the target A1 (first assistant
tool call) and R1 (its result) unedited as the baseline (the last pre-edit
request; in the first one R1 is the tail message and carries Anthropic's moving
`cache_control` breakpoint), then for every later request prints whether the
A1/R1 JSON bytes equal the baseline.

With a path argument it reads a live capture instead (spike/out/omit-restore.jsonl
written by capture.ts): `#n` is then the payload's index in that file, and `err`
is the next assistant message's error (provider error or connection error).
"""
import json
import sys
from pathlib import Path

OUT = Path(__file__).parent / "out" / "mock-requests.jsonl"


def find(kind, items):
    """Return (a1, r1) items: the first tool call and its result."""
    if kind == "anthropic":
        for i, m in enumerate(items):
            if m["role"] == "user" and isinstance(m["content"], list) and any(b.get("type") == "tool_result" for b in m["content"]):
                # A1 is the nearest earlier non-system message
                j = i - 1
                while items[j]["role"] == "system":
                    j -= 1
                return items[j], m
        return None, None
    for i, it in enumerate(items):
        if it.get("type") == "function_call_output":
            call = next(x for x in items if x.get("type") == "function_call" and x["call_id"] == it["call_id"]) if any(
                x.get("type") == "function_call" and x["call_id"] == it["call_id"] for x in items
            ) else None
            return call, it
    return None, None


def live_rows(path):
    rows, cur = [], None
    for line in Path(path).read_text().splitlines():
        r = json.loads(line)
        if r["kind"] == "payload":
            p = r["payload"]
            cur = {"seq": len(rows), "kind": "openai" if "input" in p else "anthropic", "error": None, "body": p}
            rows.append(cur)
        elif r["kind"] == "assistant" and cur is not None and r.get("errorMessage"):
            cur["error"] = r["errorMessage"]
    return rows


def main():
    if len(sys.argv) > 1:
        rows = live_rows(sys.argv[1])
    else:
        rows = [json.loads(l) for l in OUT.read_text().splitlines()]
    for kind in ("anthropic", "openai"):
        rs = [r for r in rows if r["kind"] == kind]
        base = None
        seen = 0
        for r in rs:
            items = r["body"].get("messages", r["body"].get("input"))
            a1, r1 = find(kind, items)
            if a1 is None and r1 is None:
                continue
            raw_a, raw_r = json.dumps(a1, sort_keys=False), json.dumps(r1, sort_keys=False)
            seen += 1
            if seen == 1:
                continue
            if base is None:
                base = (raw_a, raw_r)
                print(f"{kind} #{r['seq']} BASELINE A1={raw_a[:110]}  R1={raw_r[:110]}")
                continue
            print(f"{kind} #{r['seq']} err={bool(r['error'])} A1==base:{raw_a == base[0]} R1==base:{raw_r == base[1]}  A1={raw_a[:90]}  R1={raw_r[:90]}")


if __name__ == "__main__":
    main()
