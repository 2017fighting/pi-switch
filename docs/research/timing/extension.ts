// Throwaway instrumentation for docs/research/timing.md. NOT product code.
//
// Question: at which extension hook does the entry id of a just-produced message become
// observable through ctx.sessionManager.getLeafId()? For every hook below it writes one
// JSONL line per observation to $PISWITCH_TIMING_LOG (stdout is reserved in --mode json):
//
//   { t, seq, hook, role, where: "handler"|"microtask"|"immediate"|"timeout", leafId, count, extra }
//
// `count` is ctx.sessionManager.getEntries().length at that instant. Deferred samples
// (queueMicrotask / setImmediate / setTimeout 0) are scheduled from inside the handler.
// At session_shutdown it dumps the entries it can still see so the final ids can be matched.
import { appendFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const LOG = process.env.PISWITCH_TIMING_LOG;
if (!LOG) throw new Error("PISWITCH_TIMING_LOG is not set");

let seq = 0;

function write(record: Record<string, unknown>): void {
	appendFileSync(LOG, `${JSON.stringify({ t: Date.now(), seq: seq++, ...record })}\n`);
}

type Ctx = { sessionManager: { getLeafId(): string | null; getEntries(): unknown[] } };

// A ctx captured by a deferred callback is invalidated when AgentSession.dispose() runs
// (agent-session.ts:1492 calls _extensionRunner.invalidate). Record that instead of throwing.
function sample(hook: string, role: string, where: string, ctx: Ctx, extra?: Record<string, unknown>): void {
	let entries: unknown[];
	try {
		entries = ctx.sessionManager.getEntries();
	} catch (error) {
		write({ hook, role, where, stale: true, error: error instanceof Error ? error.message.slice(0, 60) : String(error) });
		return;
	}
	const last = entries[entries.length - 1] as { id?: string; type?: string; message?: { role?: string } } | undefined;
	write({
		hook,
		role,
		where,
		leafId: ctx.sessionManager.getLeafId(),
		count: entries.length,
		tail: last ? `${last.type}:${last.id ?? "?"}` : null,
		tailRole: last?.message?.role ?? null,
		...(extra ?? {}),
	});
}

function defer(hook: string, role: string, ctx: Ctx, extra?: Record<string, unknown>): void {
	// Keep the ctx object alive across the handler's return: getLeafId() reads live state.
	queueMicrotask(() => sample(hook, role, "microtask", ctx, extra));
	setImmediate(() => sample(hook, role, "immediate", ctx, extra));
	setTimeout(() => sample(hook, role, "timeout", ctx, extra), 0);
}

export default function timing(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		sample("session_start", "-", "handler", ctx);
	});

	pi.on("input", (event, ctx) => {
		sample("input", "user", "handler", ctx, { text: event.text, source: event.source });
		defer("input", "user", ctx);
	});

	pi.on("before_agent_start", (_event, ctx) => {
		sample("before_agent_start", "-", "handler", ctx);
	});

	pi.on("agent_start", (_event, ctx) => {
		sample("agent_start", "-", "handler", ctx);
	});

	pi.on("turn_start", (event, ctx) => {
		sample("turn_start", "-", "handler", ctx, { turnIndex: event.turnIndex });
	});

	pi.on("message_start", (event, ctx) => {
		sample("message_start", event.message.role, "handler", ctx);
	});

	pi.on("message_end", (event, ctx) => {
		const role = event.message.role;
		const extra: Record<string, unknown> = {};
		if (role === "assistant") {
			const m = event.message as { stopReason?: string; content: Array<{ type: string }> };
			extra.stopReason = m.stopReason;
			extra.toolCalls = m.content.filter((c) => c.type === "toolCall").length;
		}
		if (role === "toolResult") {
			const m = event.message as { toolCallId?: string; toolName?: string };
			extra.toolCallId = m.toolCallId;
			extra.toolName = m.toolName;
		}
		if (role === "user") {
			const text = (event.message as { content: unknown }).content;
			extra.text = typeof text === "string" ? text : JSON.stringify(text);
		}
		if (role === "custom") {
			const m = event.message as { customType?: string };
			extra.customType = m.customType;
		}
		sample("message_end", role, "handler", ctx, extra);
		defer("message_end", role, ctx, extra);
	});

	pi.on("tool_execution_end", (event, ctx) => {
		const extra = { toolCallId: event.toolCallId, toolName: event.toolName };
		sample("tool_execution_end", "toolResult", "handler", ctx, extra);
		defer("tool_execution_end", "toolResult", ctx, extra);
	});

	pi.on("tool_result", (event, ctx) => {
		const extra = { toolCallId: event.toolCallId, toolName: event.toolName };
		sample("tool_result", "toolResult", "handler", ctx, extra);
		defer("tool_result", "toolResult", ctx, extra);
	});

	pi.on("turn_end", (event, ctx) => {
		sample("turn_end", "assistant", "handler", ctx, {
			turnIndex: event.turnIndex,
			messageEntryId: event.messageEntryId,
			toolResultEntryIds: event.toolResultEntryIds,
			toolResults: event.toolResults.length,
		});
		defer("turn_end", "assistant", ctx);
	});

	pi.on("agent_end", (event, ctx) => {
		sample("agent_end", "-", "handler", ctx, { messages: event.messages.length });
		defer("agent_end", "-", ctx);
	});

	pi.on("agent_settled", (_event, ctx) => {
		sample("agent_settled", "-", "handler", ctx);
		defer("agent_settled", "-", ctx);
	});

	pi.on("model_select", (event, ctx) => {
		sample("model_select", "model_change", "handler", ctx, { model: `${event.model.provider}/${event.model.id}` });
		defer("model_select", "model_change", ctx);
	});

	pi.on("thinking_level_select", (event, ctx) => {
		sample("thinking_level_select", "thinking_level_change", "handler", ctx, { level: event.level });
		defer("thinking_level_select", "thinking_level_change", ctx);
	});

	pi.on("session_compact", (event, ctx) => {
		sample("session_compact", "compaction", "handler", ctx, {
			compactionEntryId: event.compactionEntry.id,
			reason: event.reason,
		});
		defer("session_compact", "compaction", ctx);
	});

	pi.on("session_tree", (event, ctx) => {
		sample("session_tree", "-", "handler", ctx, {
			newLeafId: event.newLeafId,
			oldLeafId: event.oldLeafId,
			hasSummary: event.summaryEntry !== undefined,
		});
		defer("session_tree", "-", ctx);
	});

	pi.on("session_shutdown", (_event, ctx) => {
		const entries = ctx.sessionManager.getEntries() as Array<{ id: string; type: string; message?: { role?: string } }>;
		write({
			hook: "session_shutdown",
			role: "-",
			where: "handler",
			leafId: ctx.sessionManager.getLeafId(),
			count: entries.length,
			entries: entries.map((e) => `${e.type}:${e.id}${e.message?.role ? `:${e.message.role}` : ""}`),
		});
	});

	// Drive the run from a command so every producer happens in one deterministic sequence.
	// Commands run with expandPromptTemplates, so `input` is NOT fired for this invocation
	// (docs/extensions.md: "Extension commands (/cmd) run their handler. The input event does not fire.").
	pi.registerCommand("timing-probe", {
		description: "timing probe: exercise custom/message/user-message producers",
		handler: async (_args, ctx) => {
			sample("command:start", "-", "handler", ctx);

			// 1. pi.appendEntry: synchronous append, then we read the leaf.
			pi.appendEntry("piswitch-timing", { step: "appendEntry" });
			sample("pi.appendEntry", "custom", "after-call", ctx);
			defer("pi.appendEntry", "custom", ctx);

			// 2. pi.sendMessage (idle, no triggerTurn): appended immediately, message_end emitted to
			//    AgentSession listeners only (agent-session.ts _appendCustomMessage).
			pi.sendMessage({ customType: "piswitch-timing-msg", content: "hello", display: false, details: { step: "sendMessage" } });
			sample("pi.sendMessage", "custom_message", "after-call", ctx);
			defer("pi.sendMessage", "custom_message", ctx);

			// 3. pi.setThinkingLevel: appended before thinking_level_select is emitted (if it changes).
			pi.setThinkingLevel("low");
			sample("pi.setThinkingLevel", "thinking_level_change", "after-call", ctx);
			defer("pi.setThinkingLevel", "thinking_level_change", ctx);

			sample("command:end", "-", "handler", ctx);
		},
	});

	pi.registerCommand("timing-probe-send-user", {
		description: "timing probe: send a user message via pi.sendUserMessage",
		handler: async (_args, ctx) => {
			sample("command:start(sendUserMessage)", "-", "handler", ctx);
			pi.sendUserMessage("Sent through pi.sendUserMessage. Reply with exactly: ok", { deliverAs: "followUp" });
			sample("pi.sendUserMessage", "user", "after-call", ctx);
			defer("pi.sendUserMessage", "user", ctx);
			sample("command:end(sendUserMessage)", "-", "handler", ctx);
		},
	});

	// /tree navigation from an extension: ctx.navigateTree(targetId). Targets the entry the
	// extension chooses; here the first user message of the session.
	pi.registerCommand("timing-probe-tree", {
		description: "timing probe: navigate the tree to the first user entry",
		handler: async (_args, ctx) => {
			const entries = ctx.sessionManager.getEntries() as Array<{
				id: string;
				type: string;
				message?: { role?: string };
			}>;
			const target = entries.find((e) => e.type === "message" && e.message?.role === "user");
			if (!target) {
				sample("command:tree", "-", "no-target", ctx);
				return;
			}
			sample("command:tree", "-", "before-navigate", ctx, { targetId: target.id });
			const result = await ctx.navigateTree(target.id);
			sample("command:tree", "-", "after-navigate", ctx, { targetId: target.id, cancelled: result.cancelled });
			defer("command:tree", "-", ctx, { targetId: target.id });
		},
	});
}
