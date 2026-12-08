#!/usr/bin/env python3
"""Throwaway M0 spike: summarize spike/out/mock-requests.jsonl.

For each request: seq, provider, validation error, simulated cache
(items reused from the previous request of the same provider), and a
one-line digest per message/input item. Pass seq numbers to dump full items.
Usage: python3 spike/show.py [--from SEQ] [--dump SEQ ...]
"""
import json
import sys
from pathlib import Path

OUT = Path(__file__).parent / "out" / "mock-requests.jsonl"


def digest(item):
    role = item.get("role") or item.get("type")
    c = item.get("content")
    if isinstance(c, str):
        parts = [f"text:{c[:70]!r}"]
    elif isinstance(c, list):
        parts = []
        for b in c:
            t = b.get("type")
            if t in ("text", "input_text", "output_text"):
                parts.append(f"{t}:{b.get('text', '')[:70]!r}")
            elif t == "tool_use":
                parts.append(f"tool_use:{b['id']}:{json.dumps(b.get('input'))}")
            elif t == "tool_result":
                inner = b.get("content")
                txt = inner if isinstance(inner, str) else "".join(x.get("text", "") for x in inner or [])
                parts.append(f"tool_result:{b['tool_use_id']}:{txt[:60]!r}")
            else:
                parts.append(t)
    else:
        parts = []
    if item.get("type") == "function_call":
        parts.append(f"{item['call_id']}:{item.get('arguments')}")
    if item.get("type") == "function_call_output":
        parts.append(f"{item['call_id']}:{str(item.get('output'))[:60]!r}")
    return f"{role} " + " | ".join(parts)


def main(argv):
    start = 0
    dump = set()
    if "--from" in argv:
        start = int(argv[argv.index("--from") + 1])
    if "--dump" in argv:
        dump = {int(x) for x in argv[argv.index("--dump") + 1:]}
    for line in OUT.read_text().splitlines():
        r = json.loads(line)
        if r["seq"] < start:
            continue
        b = r["body"]
        items = b.get("messages", b.get("input", []))
        print(f"#{r['seq']} {r['kind']} error={r['error']} cache={r['usage']}")
        for i, it in enumerate(items):
            print(f"   [{i}] {digest(it)}")
        if r["seq"] in dump:
            print(json.dumps(items, indent=1))


if __name__ == "__main__":
    main(sys.argv[1:])
