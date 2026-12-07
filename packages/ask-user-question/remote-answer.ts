import type { InteractionResolution, InteractionSettled, InteractionSource, PiSwitch } from "@piswitch/sdk";
import type { OpenQuestionnaire } from "./answer-channel.ts";
import { QUESTIONNAIRE_KIND, QUESTIONNAIRE_VERSION, answerSchema, questionnairePayload, readAnswer } from "./answer.ts";
import type { QuestionParams, QuestionnaireResult } from "./tool/types.ts";

/**
 * How long the plugin waits for the SDK's own verdict before it concludes the ask
 * never landed. `bindPiSwitch` gives the SDK the same window, so a close is never
 * owed for a request no window ever received.
 */
export const REMOTE_ASK_PROBE_TIMEOUT_MS = 30;

/**
 * One questionnaire put to the web alongside the terminal dialog.
 *
 * The web is a second answer source, not a second gate: its answers go through
 * `OpenQuestionnaire.settle` exactly as the dialog's `done` and the inbound
 * `rpiv:ask-user:answer` event do, so whichever window answers first wins and the
 * other is dismissed. The handle's `validate` is where a browser's answer meets
 * that gate, before the SDK accepts anything.
 */
export interface RemoteQuestion {
	/**
	 * The one close the plugin owes the web, called from `execute()`'s `finally`.
	 * Reports the resolution `settle` reached and the window that reached it, so the
	 * card leaves every window for the reason it actually left — and reports nothing
	 * at all when the ask never reached a window.
	 */
	close(): void;
}

const decline: QuestionnaireResult = { answers: [], cancelled: true };

/** The SDK refused to put this to a window: no request went out, so no close is owed. */
function wasRefused(settled: InteractionSettled): boolean {
	return !settled.ok && (settled.code === "unsupported" || settled.code === "unsupported_bus");
}

/**
 * Ask the web, and keep the questionnaire's gate authoritative.
 *
 * A web *cancel* arrives as a resolution rather than an answer, so the SDK settles
 * it without ever running `validate`; the questionnaire is then declined through
 * the same gate, which still refuses if the terminal answered first.
 *
 * Never awaits: the terminal dialog starts immediately. With no pi-switch extension
 * on the bus the ask settles `unsupported`, nothing is closed, and the questionnaire
 * is left to the terminal path exactly as it behaved before the web window existed.
 */
export function askRemotely(
	sdk: PiSwitch,
	params: QuestionParams,
	open: OpenQuestionnaire,
	probeTimeoutMs: number = REMOTE_ASK_PROBE_TIMEOUT_MS,
): RemoteQuestion {
	const handle = sdk.interaction.ask({
		kind: QUESTIONNAIRE_KIND,
		version: QUESTIONNAIRE_VERSION,
		payload: questionnairePayload(params),
		answerSchema,
		validate: (attempt) => {
			if (open.settled) return { ok: false, code: "not_found", reason: "this questionnaire is already answered" };
			const outcome = readAnswer(params.questions, attempt);
			if (!outcome.ok) return { ok: false, code: outcome.code, reason: outcome.reason };
			// `settle` is the gate: an answer the terminal took first is refused here
			// rather than reported to the browser as applied.
			if (!open.settle(outcome.result, "remote")) {
				return { ok: false, code: "not_found", reason: "this questionnaire is already answered" };
			}
			return { ok: true };
		},
	});

	/** The SDK's own outcome, once it has one: a refusal never reaches a window. */
	let sdkSettled: InteractionSettled | undefined;
	/** Set once the plugin is done asking and owes its close. */
	let closing = false;
	let closed = false;

	const emitClose = (resolution: InteractionResolution, source?: InteractionSource) => {
		if (closed) return;
		closed = true;
		handle.close(resolution, source ? { source } : undefined);
	};

	/** The close the plugin owes, now that the SDK has said what it can. */
	const settleClose = () => {
		if (!closing || closed) return;
		// The SDK rejected the ask outright: no window ever saw it, nothing to close.
		if (sdkSettled && wasRefused(sdkSettled)) return;
		const answered = open.settled;
		if (!answered) {
			emitClose("aborted");
			return;
		}
		emitClose(answered.cancelled ? "canceled" : "answered", open.source);
	};

	void handle.settled.then((outcome) => {
		sdkSettled = outcome;
		if (!outcome.ok && outcome.resolution === "canceled" && outcome.source === "remote") {
			open.settle(decline, "remote");
		}
		settleClose();
	});

	return {
		close() {
			closing = true;
			// A window answered, so the ask was announced and the card is on screen:
			// close now, naming whichever window settled it.
			if (open.settled || sdkSettled) {
				settleClose();
				return;
			}
			// Nobody answered and the SDK has not reported yet. It is still deciding
			// whether a window is there; give it exactly its own probe window before
			// concluding the ask never landed. An answer arriving meanwhile is settled
			// by the SDK's own callback, which closes this the moment it lands.
			const timer = setTimeout(settleClose, probeTimeoutMs);
			timer.unref?.();
		},
	};
}
