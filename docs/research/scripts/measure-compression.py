#!/usr/bin/env python3
"""Third measurement pass: how much does DEFLATE actually buy on this data?

`permessage-deflate` (RFC 7692) uses raw DEFLATE, so `zlib.compressobj(level,
zlib.DEFLATED, -zlib.MAX_WBITS)` is the right model for what the WebSocket
transport would do. This script reports ratios and absolute sizes for six
payloads per session:

  raw_file      - the .jsonl bytes as they sit on disk
  full_vis      - the whole session re-serialized as renderable records with
                  every payload kept: thinking blocks, base64 images and tool
                  arguments included (the "push everything a UI could render"
                  payload)
  no_think_vis  - same, minus thinking blocks
  minimal_vis   - no thinking, no images, tool arguments reduced to {id,name},
                  tool-result text capped at 2048 chars
  tail50_vis    - the last 50 records of no_think_vis (a full-fidelity ring tail)
  tail50_min    - the last 50 records of minimal_vis

Usage:
    python3 docs/research/scripts/measure-compression.py [ROOT] [--group top|nested|all] [--every N]

`--every N` measures every Nth session file (default 1 = all of them).
"""

import json
import math
import os
import sys
import zlib

TIER_FULL = dict(thinking=True, images=True, tool_args=True, tool_result_cap=None)
TIER_NO_THINK = dict(thinking=False, images=True, tool_args=True, tool_result_cap=None)
TIER_MINIMAL = dict(thinking=False, images=False, tool_args=False, tool_result_cap=2048)

# payload name -> (source record list, last-N records or None for the whole session)
PAYLOADS = {
    "raw_file": (None, None),
    "full_vis": ("full_vis", None),
    "no_think_vis": ("no_think_vis", None),
    "minimal_vis": ("minimal_vis", None),
    "tail50_vis": ("no_think_vis", 50),
    "tail50_min": ("minimal_vis", 50),
}


def blocks_of(msg):
    content = msg.get("content")
    if isinstance(content, str):
        return [{"type": "text", "text": content}]
    if isinstance(content, list):
        return [b for b in content if isinstance(b, dict)]
    return []


def visible_record(entry, tier):
    etype = entry.get("type")
    msg = entry.get("message")
    if etype == "custom_message":
        msg = {"role": "custom", "content": entry.get("content"), "customType": entry.get("customType")}
    if not isinstance(msg, dict) or msg.get("role") not in {"user", "assistant", "toolResult", "bashExecution", "custom"}:
        return None
    role = msg["role"]
    rec = {"i": entry.get("id"), "r": role, "t": entry.get("timestamp"), "b": []}
    for b in blocks_of(msg):
        bt = b.get("type")
        if bt == "thinking" and not tier["thinking"]:
            continue
        if bt == "image":
            rec["b"].append(b if tier["images"] else {"type": "image", "omitted": True})
            continue
        if bt == "toolCall":
            nb = {"type": "toolCall", "id": b.get("id"), "name": b.get("name")}
            if tier["tool_args"]:
                nb["arguments"] = b.get("arguments")
            rec["b"].append(nb)
        elif bt == "text":
            text = b.get("text") or ""
            cap = tier["tool_result_cap"]
            if cap is not None and role in ("toolResult", "bashExecution") and len(text) > cap:
                rec["b"].append({"type": "text", "text": text[:cap], "truncated": True})
            else:
                rec["b"].append({"type": "text", "text": text})
        else:
            rec["b"].append(b)
    if role == "toolResult":
        rec["n"] = msg.get("toolName")
        rec["e"] = bool(msg.get("isError"))
    return rec


def deflate_len(data, level=6):
    c = zlib.compressobj(level, zlib.DEFLATED, -zlib.MAX_WBITS)
    return len(c.compress(data) + c.flush())


def pct(vals, p):
    s = sorted(vals)
    k = math.ceil(p / 100 * len(s)) - 1
    return s[max(0, min(k, len(s) - 1))]


def stats(vals):
    s = sorted(vals)
    return {"n": len(s), "min": s[0], "median": pct(s, 50), "p90": pct(s, 90), "max": s[-1], "mean": round(sum(s) / len(s), 2)}


def main():
    group = "all"
    if "--group" in sys.argv:
        group = sys.argv[sys.argv.index("--group") + 1]
    every = 1
    if "--every" in sys.argv:
        every = int(sys.argv[sys.argv.index("--every") + 1])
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
    paths = paths[::every]

    sizes = {name: [] for name in PAYLOADS}
    compressed = {name: [] for name in PAYLOADS}
    ratios = {name: [] for name in PAYLOADS}
    image_block_ratios = []

    for path in paths:
        raw = open(path, "rb").read()
        recs = {"full_vis": [], "no_think_vis": [], "minimal_vis": []}
        for line in raw.split(b"\n"):
            if not line.strip():
                continue
            try:
                entry = json.loads(line.decode("utf-8"))
            except json.JSONDecodeError:
                continue
            if entry.get("type") == "message":
                msg = entry.get("message") or {}
                for b in blocks_of(msg):
                    if b.get("type") == "image" and isinstance(b.get("data"), str):
                        image_block_ratios.append(round(deflate_len(b["data"].encode()) / max(1, len(b["data"])), 4))
            for name, tier in (("full_vis", TIER_FULL), ("no_think_vis", TIER_NO_THINK), ("minimal_vis", TIER_MINIMAL)):
                rec = visible_record(entry, tier)
                if rec is not None:
                    recs[name].append(rec)

        def enc(recs):
            return json.dumps(recs, separators=(",", ":"), ensure_ascii=False).encode()

        payloads = {"raw_file": raw}
        for name, (source, window) in PAYLOADS.items():
            if source is None:
                continue
            rows = recs[source]
            payloads[name] = enc(rows[-window:] if window else rows)
        for name, data in payloads.items():
            if not data:
                continue
            comp = deflate_len(data)
            sizes[name].append(len(data))
            compressed[name].append(comp)
            ratios[name].append(round(comp / len(data), 4))

    out = {
        "root": root,
        "group": group,
        "files_measured": len(paths),
        "sample_every": every,
        "deflate_level": 6,
        "uncompressed_payload_bytes": {k: stats(v) for k, v in sizes.items() if v},
        "deflated_payload_bytes": {k: stats(v) for k, v in compressed.items() if v},
        "compression_ratio": {k: stats(v) for k, v in ratios.items() if v},
        "image_blocks_measured": len(image_block_ratios),
        "image_base64_deflate_ratio": stats(image_block_ratios) if image_block_ratios else {"n": 0},
    }
    json.dump(out, sys.stdout, indent=2)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
