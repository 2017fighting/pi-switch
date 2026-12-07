#!/usr/bin/env python3
"""Second measurement pass: per-entry sizes, distribution of bytes across entries,
and the cost of windowed reads (a ring-buffer tail, a backward page).

Usage:
    python3 docs/research/scripts/measure-stream-costs.py [ROOT]

ROOT defaults to ~/.pi/agent/sessions. Emits JSON on stdout.

Windows are counted in entries (JSONL lines) along the file order, not along the
tree branch -- see docs/research/history-sync.md for why that distinction shows
up in the recommendation.
"""

import json
import math
import os
import sys

TIER = dict(thinking=False, images=False, tool_args=False, tool_result_cap=2048)
WINDOWS = [10, 20, 50, 100, 200]
PAGE = 50
BUCKETS = [100, 1000, 8000, 64000, 512000]


def ds(obj):
    # len() of the JSON *bytes* on the wire: non-ASCII (CJK prompts, emoji in
    # tool output) is multi-byte in UTF-8, so characters would undercount.
    return len(json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode())


def blocks_of(msg):
    content = msg.get("content")
    if isinstance(content, str):
        return [{"type": "text", "text": content}]
    if isinstance(content, list):
        return [b for b in content if isinstance(b, dict)]
    return []


def visible_bytes(entry):
    etype = entry.get("type")
    msg = entry.get("message")
    if etype == "custom_message":
        msg = {"role": "custom", "content": entry.get("content"), "customType": entry.get("customType")}
    if not isinstance(msg, dict) or msg.get("role") not in {"user", "assistant", "toolResult", "bashExecution", "custom"}:
        return 0
    role = msg["role"]
    rec = {"i": entry.get("id"), "r": role, "t": entry.get("timestamp"), "b": []}
    for b in blocks_of(msg):
        bt = b.get("type")
        if bt == "thinking" or bt == "image":
            continue
        if bt == "toolCall":
            rec["b"].append({"type": "toolCall", "id": b.get("id"), "name": b.get("name")})
        elif bt == "text":
            text = b.get("text") or ""
            if role in ("toolResult", "bashExecution") and len(text) > TIER["tool_result_cap"]:
                rec["b"].append({"type": "text", "text": text[: TIER["tool_result_cap"]], "truncated": True})
            else:
                rec["b"].append({"type": "text", "text": text})
        else:
            rec["b"].append(b)
    if role == "toolResult":
        rec["n"] = msg.get("toolName")
        rec["e"] = bool(msg.get("isError"))
    return ds(rec)


def pct(vals, p):
    s = sorted(vals)
    k = math.ceil(p / 100 * len(s)) - 1
    return s[max(0, min(k, len(s) - 1))]


def stats(vals):
    s = sorted(vals)
    return {
        "n": len(s),
        "min": s[0],
        "p25": pct(s, 25),
        "median": pct(s, 50),
        "p75": pct(s, 75),
        "p90": pct(s, 90),
        "p95": pct(s, 95),
        "p99": pct(s, 99),
        "max": s[-1],
        "mean": round(sum(s) / len(s), 1),
        "total": sum(s),
    }


def main():
    group = "all"
    if "--group" in sys.argv:
        group = sys.argv[sys.argv.index("--group") + 1]
    args = [a for a in sys.argv[1:] if not a.startswith("--") and a != group]
    root = os.path.expanduser(args[0] if args else "~/.pi/agent/sessions")
    root_depth = os.path.abspath(root).rstrip(os.sep).count(os.sep)
    paths = []
    for dp, _dn, fns in os.walk(root):
        for fn in fns:
            if fn.endswith(".jsonl"):
                p = os.path.join(dp, fn)
                with open(p, "rb") as fh:
                    if not fh.readline(4096).startswith(b'{"type":"session"'):
                        continue
                depth = os.path.abspath(p).count(os.sep) - root_depth
                if group in ("all", "top" if depth == 2 else "nested"):
                    paths.append(p)
    paths.sort()

    entry_bytes_all = []
    entry_bytes_by_role = {"assistant": [], "toolResult": [], "user": [], "system": []}
    bucket_bytes = {b: 0 for b in BUCKETS}
    bucket_count = {b: 0 for b in BUCKETS}
    total_entry_bytes = 0
    tail_bytes = {w: [] for w in WINDOWS}
    tail_visible = {w: [] for w in WINDOWS}
    page_visible = {"head": [], "middle": [], "tail": []}
    first_system = []
    toolresult_over_2k = {"count": 0, "bytes": 0}
    empty_visible_sessions = 0

    for path in paths:
        entries = []
        seen_system = False
        with open(path, "rb") as fh:
            for line in fh:
                line = line.rstrip(b"\n")
                if not line.strip():
                    continue
                try:
                    entry = json.loads(line.decode("utf-8"))
                except json.JSONDecodeError:
                    continue
                n = len(line)
                entries.append((n, visible_bytes(entry), entry))
        if not entries:
            continue
        for n, v, entry in entries:
            entry_bytes_all.append(n)
            total_entry_bytes += n
            for b in BUCKETS:
                if n >= b:
                    bucket_bytes[b] += n
                    bucket_count[b] += 1
            if entry.get("type") == "message":
                role = (entry.get("message") or {}).get("role")
                if role in entry_bytes_by_role:
                    entry_bytes_by_role[role].append(n)
                if role == "system" and not seen_system:
                    first_system.append(n)
                    seen_system = True
                if role == "toolResult" and n > 2048:
                    toolresult_over_2k["count"] += 1
                    toolresult_over_2k["bytes"] += n
        vis = [v for (_n, v, _e) in entries]
        for w in WINDOWS:
            win = entries[-w:]
            tail_bytes[w].append(sum(n for (n, _v, _e) in win))
            tail_visible[w].append(sum(v for (_n, v, _e) in win))
        for name, start in (
            ("head", 0),
            ("middle", max(0, len(entries) // 2 - PAGE // 2)),
            ("tail", max(0, len(entries) - PAGE)),
        ):
            page_visible[name].append(sum(vis[start : start + PAGE]))
        if sum(vis) == 0:
            empty_visible_sessions += 1

    out = {
        "root": root,
        "files": len(paths),
        "entries_total": len(entry_bytes_all),
        "entry_bytes": stats(entry_bytes_all),
        "entry_bytes_by_role": {k: stats(v) for k, v in entry_bytes_by_role.items() if v},
        "bytes_in_entries_at_least": {
            str(b): {"count": bucket_count[b], "bytes": bucket_bytes[b], "share_of_all_entry_bytes": round(bucket_bytes[b] / total_entry_bytes, 4)}
            for b in BUCKETS
        },
        "tail_window_raw_bytes": {str(w): stats(tail_bytes[w]) for w in WINDOWS},
        "tail_window_visible_bytes": {str(w): stats(tail_visible[w]) for w in WINDOWS},
        "page_of_50_visible_bytes": {k: stats(v) for k, v in page_visible.items()},
        "first_system_message_bytes": stats(first_system),
        "toolresult_over_2k": toolresult_over_2k,
        "sessions_with_zero_visible_bytes": empty_visible_sessions,
    }
    json.dump(out, sys.stdout, indent=2)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
