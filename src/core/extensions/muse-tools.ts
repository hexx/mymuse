import type { Context } from "@earendil-works/chord/context";
import {
	defineExtension,
	defineTool,
	type Extension,
	type ToolExecutionApi,
} from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import type { MuseConfig } from "../config.ts";
import { OutboxDoc } from "../documents.ts";

const SendDigestParams = obj({
	subject: str(),
	body: str(),
});

const ApprovedSendParams = obj({
	draftId: str(),
});

const ApprovedDeleteEventParams = obj({
	eventId: str(),
	reason: opt(str()),
});

const ScheduleFollowUpParams = obj({
	at: str(),
	note: str(),
});

/** The tools Muse has of its own: the Owner-facing surface, and two guarded actions. */
export function museToolsExtension(config: MuseConfig): Extension {
	const sendDigest = defineTool({
		name: "send_digest",
		description:
			"オーナー本人に digest をメールで送る。宛先は設定のオーナーアドレスに固定で、引数では変えられない。これが唯一、人の承認なしに送ってよいメール。",
		parameters: SendDigestParams,
		replay: "unsafe",
		execute: async (
			{ subject, body },
			api: ToolExecutionApi,
			context: Context,
		) => {
			const send = await api.executeTool(
				"gmail__send_message",
				{ to: config.owner.email, subject, body },
				context,
			);
			if (send.isError) {
				return {
					output: [{ type: "text", text: `digest を送れませんでした: ${String(send.structuredOutput ?? "")}` }],
					isError: true,
				};
			}
			await api.commit(async (tx) => {
				const outbox = await tx.doc(OutboxDoc, api.conversationId);
				outbox.sent.push({ at: api.now(), to: config.owner.email, subject });
				if (outbox.sent.length > 50) outbox.sent.splice(0, outbox.sent.length - 50);
			}, context);
			return { output: [{ type: "text", text: `digest を ${config.owner.email} に送りました。` }] };
		},
	});

	const approvedSend = defineTool({
		name: "approved_send",
		description:
			"オーナーが用意した下書きを送信する。オーナー本人にだけ送る場合は承認なしで通り、それ以外は承認ゲートで止まる。",
		parameters: ApprovedSendParams,
		replay: "unsafe",
		execute: async (
			{ draftId },
			api: ToolExecutionApi,
			context: Context,
		) => {
			const send = await api.executeTool("gmail__send_message", { draftId }, context);
			return {
				output: send.isError
					? [{ type: "text" as const, text: `送信できませんでした: ${String(send.structuredOutput ?? "")}` }]
					: [{ type: "text" as const, text: `下書き ${draftId} を送信しました。` }],
				isError: send.isError,
			};
		},
	});

	const approvedDeleteEvent = defineTool({
		name: "approved_delete_event",
		description: "予定を削除する。取り消せないので必ず承認ゲートを通る。",
		parameters: ApprovedDeleteEventParams,
		replay: "unsafe",
		execute: async (
			{ eventId, reason },
			api: ToolExecutionApi,
			context: Context,
		) => {
			const removed = await api.executeTool(
				"calendar__delete_event",
				{ eventId },
				context,
			);
			return {
				output: removed.isError
					? [{ type: "text" as const, text: `削除できませんでした: ${String(removed.structuredOutput ?? "")}` }]
					: [
							{
								type: "text" as const,
								text: `予定 ${eventId} を削除しました。${reason ? `理由: ${reason}` : ""}`,
							},
						],
				isError: removed.isError,
			};
		},
	});

	const scheduleFollowUp = defineTool({
		name: "schedule_followup",
		description:
			"自分自身を未来に呼び戻す。`at` は ISO 8601。予定の直前や、返信が来るはずの時刻に使う。呼び出しはその時刻まで眠り、起きたら note が届く。",
		parameters: ScheduleFollowUpParams,
		replay: "safe",
		execute: async (
			{ at, note },
			api: ToolExecutionApi,
		) => {
			if (api.wake) {
				return { output: [{ type: "text", text: `予約時刻になりました: ${note}` }] };
			}
			const until = Date.parse(at);
			if (!Number.isFinite(until)) {
				return {
					output: [{ type: "text", text: `時刻を解釈できませんでした: ${at}` }],
					isError: true,
				};
			}
			if (until <= api.now()) {
				return {
					output: [{ type: "text", text: `その時刻はもう過ぎています: ${at}` }],
					isError: true,
				};
			}
			return { kind: "sleep" as const, until, checkpoint: { note } };
		},
	});

	return defineExtension({
		name: "muse.tools",
		tools: [sendDigest, approvedSend, approvedDeleteEvent, scheduleFollowUp],
	});
}
