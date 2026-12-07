import type { InteractionSettled, PiSwitch } from "@piswitch/sdk";
import type { OpenQuestionnaire } from "./answer-channel.ts";
import { QUESTIONNAIRE_KIND, QUESTIONNAIRE_VERSION, answerSchema, questionnairePayload, readAnswer } from "./answer.ts";
import type { QuestionParams, QuestionnaireResult } from "./tool/types.ts";

/**
 * One questionnaire put to the web alongside the terminal dialog.
 *
 * The web is a second answer source, not a second gate: its answers go through
 * `OpenQuestionnaire.settle` exactly as the dialog's `done` and the inbound
 * `rpiv:ask-user:answer` event do, so whichever window answers first wins and
 * the other is dismissed. The handle's `validate` is where a browser's answer
 * meets that gate, before the SDK accepts anything.
 */
export interface RemoteQuestion {
	/**
	 * The one close the plugin owes the web, called from `execute()`'s `finally`.
	 * Reports the resolution `settle` reached and the window that reached it, so
	 * the card leaves every window for the reason it actually left.
	 */
	close(): void;
}

const decline: QuestionnaireResult = { answers: [], cancelled: true };

/** A settlement that never carried the question to a window: nothing to close. */
function wasRefused(settled: InteractionSettled): boolean {
	return !settled.ok && (settled.code === "unsupported" || settled.code === "unsupported_bus");
}

/**
 * Ask the web, and keep the questionnaire's gate authoritative.
 *
 * A web *cancel* arrives as a resolution rather than an answer, so the SDK
 * settles it without ever running `validate`; the questionnaire is then declined
 * through the same gate, which still refuses if the terminal answered first.
 *
 * Never awaits: the terminal dialog starts immediately. With no pi-switch
 * extension on the bus the ask settles `unsupported`, nothing is closed, and the
 * questionnaire is left to the terminal path exactly as it behaved before the
 * web window existed.
 */
export function askRemotely(sdk: PiSwitch, params: QuestionParams, open: OpenQuestionnaire): RemoteQuestion {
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
	let settled: InteractionSettled | undefined;
	void handle.settled.then((outcome) => {
		settled = outcome;
		if (outcome.ok) return;
		if (outcome.resolution === "canceled" && outcome.source === "remote") open.settle(decline, "remote");
	});

	return {
		close() {
			// The SDK settled this before any window saw it (no extension, an
			// unserved session mode): no request went out, so no close is owed.
			if (settled && wasRefused(settled)) return;
			const answered = open.settled;
			if (!answered) {
				handle.close("aborted");
				return;
			}
			const source = open.source;
			handle.close(answered.cancelled ? "canceled" : "answered", source ? { source } : undefined);
		},
	};
}
