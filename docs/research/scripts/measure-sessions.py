#!/usr/bin/env python3
"""Measure pi session JSONL files: file sizes, entry counts, bytes by entry type,
and the byte cost of the "visible transcript" a web UI would actually render.

Usage:
    python3 docs/research/scripts/measure-sessions.py [ROOT]

ROOT defaults to ~/.pi/agent/sessions. Emits a JSON summary on stdout.

Definitions (kept explicit so every number in the report is reproducible):
  raw          - the .jsonl file on disk, byte-for-byte.
  entry bytes  - the raw bytes of one JSONL line (newline excluded), attributed
                 to entry["type"] / entry["message"]["role"] / block["type"].
  block bytes  - len(json.dumps(block, separators=(",", ":"))) for a content block.
  visible      - a renderable record per session entry, shaped as the web UI needs:
                 {"i":id,"r":role,"t":timestamp,"b":[blocks...]}
                 Entry types that are not rendered (session header, system
                 messages, usage, custom, label, model_change,
                 thinking_level_change, context_edit) are dropped.
                 Block/field policy is per tier, see TIERS below.
"""

import json
import math
import os
import sys

TIERS = {
    # every renderable block, full payload, images as base64
    "full": dict(thinking=True, images=True, tool_args=True, tool_result_cap=None),
    # drop thinking blocks (still stored server-side, just not sent)
    "no_thinking": dict(thinking=False, images=True, tool_args=True, tool_result_cap=None),
    # text-only-ish: tool result text capped at 2 KiB, tool args kept
    "capped_2k": dict(thinking=False, images=False, tool_args=True, tool_result_cap=2048),
    # smallest defensible: no thinking, no images, no tool args, tool results 2 KiB
    "minimal": dict(thinking=False, images=False, tool_args=False, tool_result_cap=2048),
}

RENDERABLE_ENTRY_TYPES = {"message", "custom_message"}
RENDERABLE_ROLES = {"user", "assistant", "toolResult", "bashExecution", "custom"}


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


def visible_record(entry, tier):
    etype = entry.get("type")
    msg = entry.get("message")
    if etype == "custom_message":
        msg = {
            "role": "custom",
            "content": entry.get("content"),
            "customType": entry.get("customType"),
        }
    if not isinstance(msg, dict):
        return None
    role = msg.get("role")
    if role not in RENDERABLE_ROLES:
        return None
    rec = {
        "i": entry.get("id"),
        "r": role,
        "t": entry.get("timestamp"),
        "b": [],
    }
    for b in blocks_of(msg):
        btype = b.get("type")
        if btype == "thinking" and not tier["thinking"]:
            continue
        if btype == "image" and not tier["images"]:
            rec["b"].append({"type": "image", "omitted": True})
            continue
        if btype == "toolCall":
            nb = {"type": "toolCall", "id": b.get("id"), "name": b.get("name")}
            if tier["tool_args"]:
                nb["arguments"] = b.get("arguments")
            rec["b"].append(nb)
            continue
        if btype == "text":
            text = b.get("text") or ""
            cap = tier["tool_result_cap"]
            if cap is not None and role in ("toolResult", "bashExecution") and len(text) > cap:
                text = text[:cap]
                rec["b"].append({"type": "text", "text": text, "truncated": True})
            else:
                rec["b"].append({"type": "text", "text": text})
            continue
        rec["b"].append(b)
    if role == "toolResult":
        rec["n"] = msg.get("toolName")
        rec["e"] = bool(msg.get("isError"))
    if role == "bashExecution":
        rec["cmd"] = msg.get("command")
        rec["x"] = msg.get("exitCode")
    if role == "custom":
        rec["ct"] = msg.get("customType")
    return rec


def pct(sorted_vals, p):
    if not sorted_vals:
        return None
    k = math.ceil(p / 100 * len(sorted_vals)) - 1
    return sorted_vals[max(0, min(k, len(sorted_vals) - 1))]


def stats(vals):
    s = sorted(vals)
    if not s:
        return {"n": 0}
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
    files = []
    for dirpath, _dirnames, filenames in os.walk(root):
        for fn in filenames:
            if fn.endswith(".jsonl"):
                files.append(os.path.join(dirpath, fn))
    files.sort()

    # Only pi session files count: the first record must be the `SessionHeader`
    # ({"type":"session",...}). Skipped files are subagent artifact transcripts
    # under .../subagent-artifacts/, a different JSONL format.
    skipped = []
    session_files = []
    for path in files:
        with open(path, "rb") as fh:
            head = fh.readline(4096)
        if not head.startswith(b'{"type":"session"'):
            skipped.append(path)
            continue
        # Top-level = <root>/--project--/<file>.jsonl. Deeper files are subagent
        # run sessions under <root>/--project--/<session>/<runId>/run-0/session.jsonl.
        depth = os.path.abspath(path).count(os.sep) - root_depth
        kind = "top" if depth == 2 else "nested"
        if group == "all" or kind == group:
            session_files.append(path)
    files = session_files

    file_sizes = []
    entry_counts = []
    entry_type_bytes = {}
    entry_type_count = {}
    role_bytes = {}
    role_count = {}
    block_bytes = {}
    block_count = {}
    tier_totals = {name: [] for name in TIERS}
    tier_ratios = {name: [] for name in TIERS}
    hidden = {"system_message": 0, "compaction_summary": 0, "usage_entry": 0, "other_entry": 0}
    image_block_sizes = []
    sessions_with_images = 0
    sessions_with_compaction = 0
    sessions_with_parent = 0
    sessions_with_branches = 0
    branch_point_counts = []
    active_branch_entries = []
    total_tree_entries = []
    largest_entries = []  # (bytes, path, entry type, role/toolName)

    for path in files:
        raw_total = 0
        entry_count = 0
        has_image = False
        has_compaction = False
        tier_acc = {name: 0 for name in TIERS}
        parent_of = {}   # entry id -> parentId (SessionHeader excluded)
        last_id = None
        with open(path, "rb") as fh:
            for line in fh:
                line = line.rstrip(b"\n")
                if not line.strip():
                    continue
                n = len(line)
                raw_total += n
                entry_count += 1
                try:
                    entry = json.loads(line.decode("utf-8"))
                except json.JSONDecodeError:
                    continue
                etype = entry.get("type", "<missing>")
                # The SessionHeader also carries an `id` but is not part of the
                # tree (session-format.md), so it must not enter parent_of.
                if etype != "session" and isinstance(entry.get("id"), str):
                    parent_of[entry["id"]] = entry.get("parentId")
                    last_id = entry["id"]
                entry_type_bytes[etype] = entry_type_bytes.get(etype, 0) + n
                entry_type_count[etype] = entry_type_count.get(etype, 0) + 1

                if etype == "message":
                    msg = entry.get("message") or {}
                    role = msg.get("role", "<missing>")
                    role_bytes[role] = role_bytes.get(role, 0) + n
                    role_count[role] = role_count.get(role, 0) + 1
                    if role == "system":
                        hidden["system_message"] += n
                    for b in blocks_of(msg):
                        bt = b.get("type", "<missing>")
                        bb = ds(b)
                        block_bytes[bt] = block_bytes.get(bt, 0) + bb
                        block_count[bt] = block_count.get(bt, 0) + 1
                        if bt == "image":
                            has_image = True
                            data = b.get("data")
                            if isinstance(data, str):
                                image_block_sizes.append(len(data.encode()))
                    biggest = n
                elif etype == "compaction":
                    has_compaction = True
                    hidden["compaction_summary"] += n
                    biggest = n
                elif etype == "usage":
                    hidden["usage_entry"] += n
                    biggest = n
                else:
                    hidden["other_entry"] += n
                    biggest = n

                msg_for_label = entry.get("message")
                label = msg_for_label.get("role") if isinstance(msg_for_label, dict) else ""
                if len(largest_entries) < 40:
                    largest_entries.append((n, path, etype, label))
                    largest_entries.sort(reverse=True)
                elif n > largest_entries[-1][0]:
                    largest_entries[-1] = (n, path, etype, label)
                    largest_entries.sort(reverse=True)

                for name, tier in TIERS.items():
                    rec = visible_record(entry, tier)
                    if rec is not None:
                        tier_acc[name] += ds(rec)

        # Tree shape: walk from the last written entry up its parentId chain.
        # This is the branch pi would resume on; entries off it are dead branches.
        children = {}
        for eid, pid in parent_of.items():
            children.setdefault(pid, []).append(eid)
        if parent_of:
            branch_point_counts.append(sum(1 for kids in children.values() if len(kids) > 1))
            total_tree_entries.append(len(parent_of))
            depth = 0
            cur = last_id
            seen = set()
            while cur is not None and cur not in seen:
                seen.add(cur)
                depth += 1
                cur = parent_of.get(cur)
            active_branch_entries.append(depth)
            if branch_point_counts[-1] > 0:
                sessions_with_branches += 1

        file_sizes.append(raw_total)
        entry_counts.append(entry_count)
        if has_image:
            sessions_with_images += 1
        if has_compaction:
            sessions_with_compaction += 1
        for name in TIERS:
            tier_totals[name].append(tier_acc[name])
            tier_ratios[name].append(round(tier_acc[name] / raw_total, 4) if raw_total else 0)

    out = {
        "root": root,
        "files": len(files),
        "group": group,
        "skipped_non_session_files": len(skipped),
        "file_bytes": stats(file_sizes),
        "entries_per_file": stats(entry_counts),
        "entry_type_bytes": {k: {"count": entry_type_count[k], "bytes": v} for k, v in sorted(entry_type_bytes.items(), key=lambda kv: -kv[1])},
        "message_role_bytes": {k: {"count": role_count[k], "bytes": v} for k, v in sorted(role_bytes.items(), key=lambda kv: -kv[1])},
        "block_bytes": {k: {"count": block_count[k], "bytes": v} for k, v in sorted(block_bytes.items(), key=lambda kv: -kv[1])},
        "hidden_bytes": hidden,
        "tiers": {
            name: {"bytes": stats(tier_totals[name]), "ratio_of_raw": stats(tier_ratios[name])}
            for name in TIERS
        },
        "image_block_bytes": stats(image_block_sizes) if image_block_sizes else {"n": 0},
        "sessions_at_or_below_entries": {
            str(t): {
                "count": sum(1 for c in entry_counts if c <= t),
                "share": round(sum(1 for c in entry_counts if c <= t) / len(entry_counts), 4),
            }
            for t in (50, 100, 200, 500, 1000)
        },
        "sessions_with_images": sessions_with_images,
        "sessions_with_branches": sessions_with_branches,
        "branch_points_per_session": stats(branch_point_counts),
        "active_branch_entries": stats(active_branch_entries),
        "tree_entries_total": stats(total_tree_entries),
        "off_branch_entry_share": round(
            1 - (sum(active_branch_entries) / sum(total_tree_entries)), 4
        ) if total_tree_entries else None,
        "sessions_with_compaction": sessions_with_compaction,
        "largest_entries": [
            {"bytes": b, "path": p, "type": t, "role": r} for (b, p, t, r) in largest_entries[:15]
        ],
    }
    json.dump(out, sys.stdout, indent=2)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
