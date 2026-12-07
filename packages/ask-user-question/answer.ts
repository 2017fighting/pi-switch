/**
 * The questionnaire's web contract: the payload a PiSwitch renderer draws, the
 * answer it sends back, and the resolver the plugin's gate uses to read it.
 *
 * This module is browser-safe by construction — it is the `./answer` subpath a
 * renderer package imports — so nothing here may reach the TUI graph, pi or the
 * filesystem. The resolver is the same strict, all-or-nothing one the terminal
 * path uses (`tool/external-answer.ts`), so an answer means the same thing
 * whichever window produced it.
 */

import { type Static, Type } from "typebox";
import { type ExternalAnswerOutcome, resolveExternalAnswer } from "./tool/external-answer.ts";
import type { QuestionData, QuestionnaireResult, QuestionParams } from "./tool/types.ts";

/**
 * The renderer is matched on this exact `(kind, version)` pair. The version names
 * the payload shape below, never the plugin: a payload the renderer was not
 * written for is not guessed at.
 */
export const QUESTIONNAIRE_KIND = "@piswitch/ask-user-question:questionnaire" as const;
export const QUESTIONNAIRE_VERSION = 1 as const;

export const questionnaireOptionSchema = Type.Object({
	label: Type.String(),
	description: Type.String(),
	/**
	 * The option's markdown preview, inline. The `rpiv:*` events carry only a
	 * `hasPreview` flag because their listeners forward payloads across process
	 * boundaries; a renderer has to draw the preview, so this payload ships it.
	 */
	preview: Type.Optional(Type.String()),
});

export const questionnaireQuestionSchema = Type.Object({
	question: Type.String(),
	header: Type.String(),
	multiSelect: Type.Boolean(),
	options: Type.Array(questionnaireOptionSchema),
});

/** What the plugin puts to the web: the questions as authored, normalized. */
export const questionnairePayloadSchema = Type.Object({
	questions: Type.Array(questionnaireQuestionSchema),
});

export type QuestionnaireOption = Static<typeof questionnaireOptionSchema>;
export type QuestionnaireQuestion = Static<typeof questionnaireQuestionSchema>;
export type QuestionnairePayload = Static<typeof questionnairePayloadSchema>;

/**
 * One question's answer, as a renderer builds it. Single-select takes exactly one
 * of `optionIndexes` (one index) or `text`; multi-select takes either or both.
 * `notes` is what the terminal's `n` key attaches.
 */
export const answerEntrySchema = Type.Object({
	questionIndex: Type.Integer({ minimum: 0 }),
	optionIndexes: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }))),
	text: Type.Optional(Type.String()),
	notes: Type.Optional(Type.String()),
});

/**
 * What the web submits for one questionnaire. Unknown fields are tolerated, as the
 * `rpiv:*` contract requires: the plugin's resolver ignores them rather than
 * refusing an answer a newer client added to.
 */
export const answerSchema = Type.Object({
	answers: Type.Optional(Type.Array(answerEntrySchema)),
	/** Note for the whole questionnaire — the Submit tab's global note. */
	globalNote: Type.Optional(Type.String()),
	/** Decline the questionnaire, as Esc does: the model is told the user declined. */
	cancel: Type.Optional(Type.Boolean()),
});

export type AnswerEntry = Static<typeof answerEntrySchema>;
export type QuestionnaireAnswer = Static<typeof answerSchema>;

/** The authored questions as the payload carries them, previews and all. */
export function questionnairePayload(params: QuestionParams): QuestionnairePayload {
	return {
		questions: params.questions.map((question) => ({
			question: question.question,
			header: question.header,
			multiSelect: question.multiSelect === true,
			options: question.options.map((option) => ({
				label: option.label,
				description: option.description,
				...(option.preview ? { preview: option.preview } : {}),
			})),
		})),
	};
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Read an untrusted answer payload against the questions this call asked. The
 * single entry point both the SDK's `validate` and a renderer's pre-check use, so
 * a browser that pre-checks and a plugin that decides can never disagree.
 */
export function readAnswer(
	questions: readonly QuestionData[],
	answer: unknown,
): ExternalAnswerOutcome & { result?: QuestionnaireResult } {
	return resolveExternalAnswer(questions, isRecord(answer) ? answer : {});
}

export { type ExternalAnswerOutcome, resolveExternalAnswer };
