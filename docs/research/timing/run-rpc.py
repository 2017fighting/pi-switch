#!/usr/bin/env python3
"""RPC driver for docs/research/timing.md. Throwaway instrumentation, NOT product code.

Starts pi in --mode rpc with the timing extension, sends the probe commands in order and
records every stdout record to a JSONL file so the log written by extension.ts can be read
side by side with the protocol stream (which includes `entry_appended`, an AgentSession
event the extension event union lacks).

Why RPC and not --mode json for these probes: print/json mode awaits each supplied prompt
and then disposes (print-mode.ts:141-143, :175); a run started by an extension command via
pi.sendUserMessage is still in flight at that point. RPC lets the client wait for
`agent_settled` before closing stdin.

Usage: run-rpc.py <pi-binary> <extension.ts> <provider-ext.ts> <session-dir> <out.jsonl> [session-file]
"""
import json
import os
import subprocess
import sys
import threading
import time

pi, extension, provider_ext, session_dir, out_path = sys.argv[1:6]
session_file = sys.argv[6] if len(sys.argv) > 6 else None
log_path = os.environ["PISWITCH_TIMING_LOG"]

cwd = os.path.dirname(log_path)
cmd = [
	pi, "--mode", "rpc", "--no-extensions",
	"-e", provider_ext, "-e", extension,
	"--model", "magpie/group/default", "--thinking", "low", "--tools", "read",
	"--session-dir", session_dir, "--name", "piswitch-timing",
]
if session_file:
	cmd += ["--session", session_file]

env = dict(os.environ)
env["PI_CODING_AGENT_DIR"] = os.path.join(cwd, "agent")
env["PI_CODING_AGENT_SESSION_DIR"] = session_dir

proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=cwd, env=env)
out = open(out_path, "w")
stderr_lines: list[str] = []


def pump_stderr():
	for raw in proc.stderr:
		line = raw.decode("utf-8", "replace").rstrip("\n")
		stderr_lines.append(line)


def pump_stdout():
	for raw in proc.stdout:
		line = raw.decode("utf-8", "replace").rstrip("\n")
		out.write(line + "\n")
		out.flush()
		try:
			event = json.loads(line)
		except json.JSONDecodeError:
			continue
		if event.get("type") == "agent_settled":
			settled.set()


settled = threading.Event()
threading.Thread(target=pump_stderr, daemon=True).start()
threading.Thread(target=pump_stdout, daemon=True).start()


def send(command: dict, wait_settled: bool = False, settle_timeout: float = 120.0):
	settled.clear()
	proc.stdin.write((json.dumps(command) + "\n").encode())
	proc.stdin.flush()
	if wait_settled:
		ok = settled.wait(settle_timeout)
		print(f"[driver] {command['type']} {command.get('message', command.get('level', command.get('command', '')))!r} settled={ok}", file=sys.stderr)
	else:
		time.sleep(0.3)


time.sleep(3)  # let session_start finish
send({"id": "probe-1", "type": "prompt", "message": "/timing-probe"}, wait_settled=True)
send({"id": "think-1", "type": "set_thinking_level", "level": "medium"})
time.sleep(0.5)
send({"id": "bash-1", "type": "bash", "command": "echo timing-bash"}, wait_settled=True)
time.sleep(0.5)
send({"id": "compact-1", "type": "compact"}, wait_settled=True, settle_timeout=180.0)
time.sleep(0.5)
send({"id": "probe-2", "type": "prompt", "message": "/timing-probe-send-user"}, wait_settled=True)
time.sleep(1.0)
send({"id": "probe-3", "type": "prompt", "message": "/timing-probe-tree"}, wait_settled=True)
time.sleep(0.5)
send({"id": "state-1", "type": "get_entries"})
time.sleep(1.0)

proc.stdin.close()
try:
	proc.wait(timeout=60)
except subprocess.TimeoutExpired:
	proc.kill()
out.close()
print(f"[driver] exit={proc.returncode}", file=sys.stderr)
with open(out_path + ".stderr", "w") as fh:
	fh.write("\n".join(stderr_lines) + "\n")
