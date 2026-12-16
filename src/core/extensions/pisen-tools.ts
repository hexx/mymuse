import type { Context } from "@earendil-works/chord/context";
import {
	defineExtension,
	defineTool,
	type Extension,
	type ToolExecutionApi,
} from "@earendil-works/pi-durable";
import { num, obj, opt, str } from "@earendil-works/pi-schema";
import type { PisenConfig } from "../config.ts";
import { ToolOutputDoc } from "../documents.ts";

const SendDigestParams = obj({
	subject: str(),
	body: str(),
});

const ScheduleFollowUpParams = obj({
	at: str(),
	note: str(),
});

const ReadToolOutputParams = obj({
	id: str(),
	offset: opt(num()),
	limit: opt(num()),
});

const READ_OUTPUT_DEFAULT = 20_000;
const READ_OUTPUT_MAX = 48_000;

/** The tools Pisen has of its own: the Owner-facing surface and a few helpers. */
export function pisenToolsExtension(config: PisenConfig): Extension {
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
			return { output: [{ type: "text", text: `digest を ${config.owner.email} に送りました。` }] };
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

	const readToolOutput = defineTool({
		name: "read_tool_output",
		description:
			"大きすぎて省略されたツール出力の全文を読む。id は省略時に表示されたものを指定する。offset と limit で文字単位の範囲を指定できる。",
		parameters: ReadToolOutputParams,
		replay: "safe",
		execute: async ({ id, offset, limit }, api: ToolExecutionApi, context: Context) => {
			const stored = await api.snapshot(ToolOutputDoc, api.conversationId, context);
			const item = stored?.items.find((entry) => entry.id === id);
			if (!item) {
				return {
					output: [{ type: "text", text: `その id の出力は保存されていません: ${id}` }],
					isError: true,
				};
			}
			const start = Math.max(0, Math.trunc(offset ?? 0));
			const size = Math.min(READ_OUTPUT_MAX, Math.max(1, Math.trunc(limit ?? READ_OUTPUT_DEFAULT)));
			const slice = item.text.slice(start, start + size);
			if (!slice) {
				return {
					output: [{ type: "text", text: `指定位置には内容がありません（全${item.text.length}文字）。` }],
					isError: true,
				};
			}
			const end = Math.min(item.text.length, start + slice.length);
			const suffix = end < item.text.length ? `\n\n[${start}-${end} / ${item.text.length} 文字]` : "";
			return { output: [{ type: "text", text: `${slice}${suffix}` }] };
		},
	});

	return defineExtension({
		name: "pisen.tools",
		tools: [sendDigest, scheduleFollowUp, readToolOutput],
	});
}
