import type { Context } from "@earendil-works/chord/context";
import {
	defineExtension,
	type Extension,
	type JsonObject,
	type ToolExecutionApi,
	type ToolRegistration,
} from "@earendil-works/pi-durable";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { todayIn, type PisenConfig } from "../config.ts";
import { DraftsDoc, ToolOutputDoc } from "../documents.ts";
import { recordGoalDraft, recordGoalKpi } from "../extensions/goal.ts";
import { countUnansweredThreads, isGoalKpiQuery, parseThreadsOutput } from "../kpi.ts";
import type { McpContent, McpToolInfo, ToolSource } from "./contract.ts";
import { exposureFor, isRegistrableTool } from "./exposure.ts";

type Output = ToolResultMessage["content"];

/** Above this size a text tool result is stored out-of-band and replaced by a pointer. */
const OFFLOAD_THRESHOLD_BYTES = 48_000;
const OFFLOAD_KEEP = 20;
const OFFLOAD_STORE_MAX_ITEM_BYTES = 256_000;
const OFFLOAD_STORE_MAX_TOTAL_BYTES = 1_000_000;
const encoder = new TextEncoder();

function toOutput(content: McpContent[]): Output {
	const output: Output = [];
	for (const block of content) {
		if (block.type === "text" && typeof block.text === "string") {
			output.push({ type: "text", text: block.text });
		} else if (
			block.type === "image" &&
			typeof block.data === "string" &&
			typeof block.mimeType === "string"
		) {
			output.push({ type: "image", data: block.data, mimeType: block.mimeType });
		} else {
			output.push({ type: "text", text: JSON.stringify(block) });
		}
	}
	if (output.length === 0) output.push({ type: "text", text: "(no output)" });
	return output;
}

function byteLength(text: string): number {
	return encoder.encode(text).length;
}

/** Longest prefix of `text` whose UTF-8 encoding fits in `maxBytes`, never splitting a code point. */
function headByBytes(text: string, maxBytes: number): string {
	let bytes = 0;
	let end = 0;
	for (const char of text) {
		const codePoint = char.codePointAt(0) ?? 0;
		const size = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
		if (bytes + size > maxBytes) break;
		bytes += size;
		end += char.length;
	}
	return text.slice(0, end);
}

/**
 * Drafts per day, enforced rather than asked for in the prompt. The hook checks
 * the same document before execution, but only this commit-protected read and
 * increment is the hard cap when two draft calls arrive together.
 */
async function reserveDraft(config: PisenConfig, api: ToolExecutionApi, context: Context): Promise<void> {
	// A task that executes or wakes again must not consume a second slot for
	// the same Draft. Same idempotency pattern as budget.charged.
	const reserved = await api.memo<boolean>("draft.reserved", context);
	if (reserved) return;
	await api.commit(async (tx) => {
		const drafts = await tx.doc(DraftsDoc, api.conversationId);
		const day = todayIn(config.timezone, api.now());
		if (drafts.day !== day) {
			drafts.day = day;
			drafts.count = 0;
		}
		if (drafts.count >= config.limits.draftsPerSweep) {
			throw new Error(
				`下書きの上限（1日 ${config.limits.draftsPerSweep} 件）に達しました。残りは「要判断」として報告してください。`,
			);
		}
		drafts.count += 1;
	}, context);
	await api.memo("draft.reserved", true, context);
}

async function offloadIfLarge(
	tool: string,
	output: Output,
	api: ToolExecutionApi,
	context: Context,
): Promise<{ output: Output; offloaded?: { id: string; bytes: number } }> {
	const textBlocks = output.filter((block) => block.type === "text");
	if (textBlocks.length === 0) return { output };
	const text = textBlocks.map((block) => (block.type === "text" ? block.text : "")).join("\n");
	const bytes = byteLength(text);
	if (bytes <= OFFLOAD_THRESHOLD_BYTES) return { output };

	const id = `out-${crypto.randomUUID()}`;
	const storedText = headByBytes(text, OFFLOAD_STORE_MAX_ITEM_BYTES);
	const clipped = storedText.length < text.length;
	let stored = false;
	try {
		await api.commit(async (tx) => {
			const document = await tx.doc(ToolOutputDoc, api.conversationId);
			document.items.push({ id, tool, at: api.now(), text: storedText });
			while (document.items.length > OFFLOAD_KEEP) document.items.shift();
			let total = document.items.reduce((sum, item) => sum + byteLength(item.text), 0);
			while (document.items.length > 1 && total > OFFLOAD_STORE_MAX_TOTAL_BYTES) {
				const removed = document.items.shift();
				if (!removed) break;
				total -= byteLength(removed.text);
			}
		}, context);
		stored = true;
	} catch {
		// The external call already happened. Keep the bounded head instead of
		// failing the whole tool call because observability storage was full.
	}

	const suffix = clipped ? "（保存上限を超えたため後半は省略）" : "";
	const marker = stored
		? `\n\n[出力が大きいため省略しました（${bytes} bytes）。全文は read_tool_output(id="${id}") で読めます。${suffix}]`
		: `\n\n[出力が大きいため省略しました（${bytes} bytes）。全文は保存できませんでした。]`;
	const continuation = `[省略されたテキスト: read_tool_output(id="${id}")]`;
	const extraBlocks = Math.max(0, textBlocks.length - 1);
	const headBudget = Math.max(
		0,
		OFFLOAD_THRESHOLD_BYTES - byteLength(marker) - extraBlocks * byteLength(continuation) - 8,
	);
	const head = headByBytes(text, headBudget);
	const preserved: Output = [];
	let inserted = false;
	for (const block of output) {
		if (block.type !== "text") {
			preserved.push(block);
		} else if (!inserted) {
			preserved.push({ type: "text", text: `${head}${marker}` });
			inserted = true;
		} else {
			preserved.push({ type: "text", text: continuation });
		}
	}

	return {
		output: preserved,
		...(stored ? { offloaded: { id, bytes } } : {}),
	};
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function textOfContent(content: readonly unknown[]): string[] {
	const texts: string[] = [];
	for (const block of content) {
		if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
			texts.push(block.text);
		}
	}
	return texts;
}

function parseJsonContent(content: readonly unknown[]): unknown {
	const texts = textOfContent(content);
	if (texts.length === 0) return undefined;
	for (const candidate of [texts.join("\n"), texts.join("")]) {
		try {
			return JSON.parse(candidate) as unknown;
		} catch {
			// Try the other join; a non-JSON result is not an error for tracking.
		}
	}
	return undefined;
}

function findString(value: unknown, keys: readonly string[], depth = 0): string | undefined {
	if (depth > 4) return undefined;
	if (Array.isArray(value)) {
		for (const item of value) {
			const found = findString(item, keys, depth + 1);
			if (found) return found;
		}
		return undefined;
	}
	if (!isRecord(value)) return undefined;
	for (const key of keys) {
		const field = value[key];
		if (typeof field === "string" && field.trim()) return field.trim();
	}
	for (const nested of Object.values(value)) {
		if (isRecord(nested) || Array.isArray(nested)) {
			const found = findString(nested, keys, depth + 1);
			if (found) return found;
		}
	}
	return undefined;
}

function argumentString(args: JsonObject, keys: readonly string[]): string | undefined {
	for (const key of keys) {
		const value = args[key];
		if (typeof value === "string" && value.trim()) return value.trim();
		if (Array.isArray(value)) {
			const joined = value.filter((item): item is string => typeof item === "string").join(", ");
			if (joined.trim()) return joined.trim();
		}
	}
	return undefined;
}

function draftSnapshotFrom(
	args: JsonObject,
	resultContent: McpContent[],
	now: number,
): { draftId: string; threadId?: string; to: string; subject: string; body: string; createdAt: number } | undefined {
	const parsed = parseJsonContent(resultContent);
	let draftId = findString(parsed, ["draftId", "draft_id"]);
	if (!draftId && isRecord(parsed) && isRecord(parsed.draft) && typeof parsed.draft.id === "string") {
		draftId = parsed.draft.id;
	}
	if (!draftId && isRecord(parsed) && typeof parsed.id === "string") draftId = parsed.id;
	if (!draftId) return undefined;
	const threadId =
		argumentString(args, ["threadId", "thread_id", "replyToThreadId"]) ??
		findString(parsed, ["threadId", "thread_id"]);
	return {
		draftId,
		...(threadId ? { threadId } : {}),
		to: argumentString(args, ["to"]) ?? "",
		subject: argumentString(args, ["subject"]) ?? "",
		body: argumentString(args, ["body"]) ?? "",
		createdAt: now,
	};
}

function toRegistration(tool: McpToolInfo, source: ToolSource, config: PisenConfig): ToolRegistration | undefined {
	const exposure = exposureFor(tool);
	if (!isRegistrableTool(tool, exposure)) return undefined;

	return {
		name: exposure.qualifiedName,
		description: `[${tool.server}] ${tool.description}`.trim(),
		parameters: tool.inputSchema as object,
		replay: exposure.replay,
		callers: exposure.offeredToModel ? (["model", "tools"] as const) : (["tools"] as const),
		outputLimits: { maxBytes: OFFLOAD_THRESHOLD_BYTES, retain: "head" as const },
		execute: async (args: JsonObject, api: ToolExecutionApi, context: Context) => {
			if (exposure.qualifiedName === "gmail__create_draft") {
				await reserveDraft(config, api, context);
			}
			const result = await source.call(tool.name, args, context);
			const output = toOutput(result.content);
			// Hooks cannot write documents (ADR-0006): persist Goal evidence here,
			// inside the same tool wrapper that has a commit-capable API.
			if (!result.isError) {
				try {
					if (exposure.qualifiedName === "gmail__search_threads") {
						const threads = isGoalKpiQuery(args.query) ? parseThreadsOutput(output) : undefined;
						if (threads !== undefined) {
							const value = countUnansweredThreads(threads, config, api.now());
							if (value !== undefined) {
								await recordGoalKpi(api, config, value, context);
							}
						}
					} else if (exposure.qualifiedName === "gmail__create_draft") {
						const snapshot = draftSnapshotFrom(args, result.content, api.now());
						if (snapshot) await recordGoalDraft(api, snapshot, context);
					}
				} catch (error) {
					api.diagnostic({
						severity: "warn",
						code: "goal_state_not_recorded",
						message: `Goal の状態を記録できませんでした: ${error instanceof Error ? error.message : String(error)}`,
					});
				}
			}
			const offloaded = await offloadIfLarge(tool.name, output, api, context);
			return {
				output: offloaded.output,
				isError: result.isError,
				details: {
					server: tool.server,
					tool: tool.name,
					...(offloaded.offloaded ? { offloaded: offloaded.offloaded } : {}),
				},
			};
		},
	};
}

/**
 * One pi extension holding every tool both MCP servers expose that Pisen has
 * classified. The exposure policy decides which of them the model sees; the
 * rest stay reachable from code so a guarded tool can call them.
 */
export async function createMcpExtension(
	sources: readonly ToolSource[],
	config: PisenConfig,
): Promise<Extension> {
	const tools: ToolRegistration[] = [];
	for (const source of sources) {
		for (const tool of await source.list()) {
			const registration = toRegistration(tool, source, config);
			if (registration) tools.push(registration);
		}
	}
	return defineExtension({ name: "pisen.mcp", tools });
}
