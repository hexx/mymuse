import type { Context } from "@earendil-works/chord/context";
import {
	defineExtension,
	type Extension,
	type JsonObject,
	type ToolExecutionApi,
	type ToolRegistration,
} from "@earendil-works/pi-durable";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { todayIn, type MuseConfig } from "../config.ts";
import { BudgetDoc } from "../documents.ts";
import type { McpContent, McpToolInfo, ToolSource } from "./contract.ts";
import { exposureFor, isRegistrableTool } from "./exposure.ts";

type Output = ToolResultMessage["content"];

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

/**
 * Admits one call against the day's budget in the call's own commit. The policy
 * hook reads the same document before the call runs, so a call that would go
 * over is blocked before this increments it.
 */
async function spendOne(config: MuseConfig, api: ToolExecutionApi, context: Context): Promise<void> {
	await api.commit(async (tx) => {
		const budget = await tx.doc(BudgetDoc, api.conversationId);
		const day = todayIn(config.timezone, api.now());
		if (budget.day !== day) {
			budget.day = day;
			budget.calls = 0;
		}
		budget.calls += 1;
	}, context);
}

function toRegistration(tool: McpToolInfo, source: ToolSource, config: MuseConfig): ToolRegistration | undefined {
	const exposure = exposureFor(tool);
	if (!isRegistrableTool(exposure)) return undefined;

	return {
		name: exposure.qualifiedName,
		description: `[${tool.server}] ${tool.description}`.trim(),
		parameters: tool.inputSchema as object,
		replay: exposure.replay,
		callers: exposure.offeredToModel ? (["model", "tools"] as const) : (["tools"] as const),
		...(exposure.deferred ? { deferred: true as const } : {}),
		outputLimits: { maxBytes: 48_000, retain: "head" as const },
		execute: async (args: JsonObject, api: ToolExecutionApi, context: Context) => {
			await spendOne(config, api, context);
			const result = await source.call(tool.name, args, context);
			return {
				output: toOutput(result.content),
				isError: result.isError,
				details: { server: tool.server, tool: tool.name },
			};
		},
	};
}

/**
 * One pi extension holding every tool both MCP servers expose. The exposure
 * policy decides which of them the model sees; the rest stay reachable from
 * code so a guarded tool can call them.
 */
export async function createMcpExtension(
	sources: readonly ToolSource[],
	config: MuseConfig,
): Promise<Extension> {
	const tools: ToolRegistration[] = [];
	for (const source of sources) {
		for (const tool of await source.list()) {
			const registration = toRegistration(tool, source, config);
			if (registration) tools.push(registration);
		}
	}
	return defineExtension({ name: "muse.mcp", tools });
}
