#!/usr/bin/env python3
"""Throwaway M0 spike (b): byte-equality of restored messages.

Reads spike/out/mock-requests.jsonl from a run-omit-restore.sh run. For each
provider, takes the SECOND request that holds the target A1 (first assistant
tool call) and R1 (its result) unedited as the baseline (the last pre-edit
request; in the first one R1 is the tail message and carries Anthropic's moving
`cache_control` breakpoint), then for every later request prints whether the
A1/R1 JSON bytes equal the baseline.
"""
import json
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


def main():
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
