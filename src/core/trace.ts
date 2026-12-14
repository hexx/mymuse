import type { Context } from "@earendil-works/chord/context";
import {
	defineExtension,
	GenerationTask,
	hook,
	ToolTask,
	type Extension,
	type HookApi,
} from "@earendil-works/pi-durable";
import type { Report } from "@earendil-works/pi-durable";
import type { MuseConfig } from "./config.ts";
import type { InputKind } from "./documents.ts";
import { countUnansweredThreads, parseThreadsOutput } from "./kpi.ts";
import type { Motion } from "./motions.ts";

export type TraceEvent =
	| {
			at: number;
			kind: "run.submitted";
			inputKind: InputKind;
			submissionId: string;
			motion?: Motion;
			text?: string;
	  }
	| {
			at: number;
			kind: "run.end";
			reason: "answer" | "terminate";
			first: string;
			answer: string;
	  }
	| {
			at: number;
			kind: "model.response";
			stopReason: string;
			provider: string;
			model: string;
			textChars: number;
			toolCalls: string[];
			usage?: Record<string, unknown>;
	  }
	| {
			at: number;
			kind: "tool.call";
			taskId: string;
			tool: string;
			nested: boolean;
			arguments: Record<string, unknown>;
	  }
	| {
			at: number;
			kind: "tool.result";
			taskId: string;
			tool: string;
			nested: boolean;
			isError: boolean;
			diagnostics: string[];
			outputPreview?: string;
	  }
	| {
			at: number;
			kind: "approval.requested";
			taskId: string;
			tool: string;
			arguments: Record<string, unknown>;
	  }
	| {
			at: number;
			kind: "approval.decided";
			taskId: string;
			tool: string;
			allow: boolean;
			note?: string;
	  }
	| {
			at: number;
			kind: "approval.answer";
			taskId: string;
			allow: boolean;
			note?: string;
			result: string;
	  }
	| {
			at: number;
			kind: "kpi";
			metric: "unanswered_threads";
			value: number;
			tool: string;
	  }
	| {
			at: number;
			kind: "report";
			reportKind: string;
			error: string;
			taskKind?: string;
			extension?: string;
	  };

export type TraceSink = (event: TraceEvent) => void | Promise<void>;

export function traceReportEvent(report: Report, at: number = Date.now()): TraceEvent {
	return {
		at,
		kind: "report",
		reportKind: report.kind,
		error: report.error instanceof Error ? report.error.message : String(report.error),
		...("task" in report && report.task ? { taskKind: report.task.kind } : {}),
		...("extension" in report && report.extension ? { extension: report.extension } : {}),
	};
}

export async function emitTrace(sink: TraceSink | undefined, event: TraceEvent): Promise<void> {
	if (!sink) return;
	try {
		await sink(event);
	} catch {
		// A trace file is observability, never a reason for the agent to fail.
	}
}

function previewOutput(output: unknown): string | undefined {
	if (!Array.isArray(output)) return undefined;
	const text = output
		.flatMap((block) => {
			if (block && typeof block === "object" && "text" in block) {
				return [String((block as { text: unknown }).text)];
			}
			return [];
		})
		.join("\n");
	if (!text) return undefined;
	return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

/** The hooks that turn a normal run, its tools, approvals, and KPI into TraceEvents. */
export function traceExtension(config: MuseConfig, sink: TraceSink): Extension {
	return defineExtension({
		name: "muse.trace",
		hooks: [
			hook(ToolTask, {
				beforeTool: async (call, api: HookApi, context: Context) => {
					const seen = await api.memo<boolean>("trace.call", context);
					if (seen !== true) {
						await api.memo("trace.call", true, context);
						await emitTrace(sink, {
							at: api.now(),
							kind: "tool.call",
							taskId: String(api.taskId),
							tool: call.name,
							nested: call.parent !== undefined,
							arguments: call.arguments,
						});
					}
					return undefined;
				},
				afterTool: async (call, result, api: HookApi, context: Context) => {
					await emitTrace(sink, {
						at: api.now(),
						kind: "tool.result",
						taskId: String(api.taskId),
						tool: call.name,
						nested: call.parent !== undefined,
						isError: result.isError === true,
						diagnostics: (result.diagnostics ?? []).map(
							(diagnostic) => `${diagnostic.code ?? diagnostic.severity}: ${diagnostic.message}`,
						),
						...(previewOutput(result.output) ? { outputPreview: previewOutput(result.output) } : {}),
					});
					if (call.name === "gmail__search_threads" && result.isError !== true) {
						const threads = parseThreadsOutput(result.output);
						if (threads !== undefined) {
							await emitTrace(sink, {
								at: api.now(),
								kind: "kpi",
								metric: "unanswered_threads",
								value: countUnansweredThreads(threads, config, api.now()),
								tool: call.name,
							});
						}
					}
					return undefined;
				},
			}),
			hook(GenerationTask, {
				afterResponse: async (message, api: HookApi) => {
					const blocks = Array.isArray(message.content) ? message.content : [];
					const text = blocks
						.map((block) => (block.type === "text" ? block.text : ""))
						.join("");
					const toolCalls = blocks
						.filter((block): block is Extract<(typeof blocks)[number], { type: "toolCall" }> => block.type === "toolCall")
						.map((block) => block.name);
					await emitTrace(sink, {
						at: api.now(),
						kind: "model.response",
						stopReason: message.stopReason,
						provider: message.provider,
						model: message.model,
						textChars: text.length,
						toolCalls,
						...(message.usage
							? { usage: message.usage as unknown as Record<string, unknown> }
							: {}),
					});
				},
				afterRun: async (run, api: HookApi) => {
					await emitTrace(sink, {
						at: api.now(),
						kind: "run.end",
						reason: run.reason,
						first: String(run.first),
						answer: String(run.answer),
					});
					return undefined;
				},
			}),
		],
	});
}
