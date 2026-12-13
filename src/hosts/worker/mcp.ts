import type { Context } from "@earendil-works/chord/context";
import type { JsonObject } from "@earendil-works/pi-durable";
import type { MCPClientManager } from "agents/mcp/client";
import type { McpCallResult, McpContent, McpToolInfo, ToolSource } from "../../core/mcp/contract.ts";

/**
 * `MCPClientManager` as a `ToolSource`. The manager owns the connection, the
 * OAuth flow, and the persisted server list; Muse only sees tools.
 */
export class WorkerToolSource implements ToolSource {
	readonly id: string;
	readonly #mcp: MCPClientManager;

	constructor(mcp: MCPClientManager, serverId: string) {
		this.#mcp = mcp;
		this.id = serverId;
	}

	async list(): Promise<McpToolInfo[]> {
		const tools = this.#mcp.listTools({ serverId: this.id }) as Array<{
			name: string;
			description?: string;
			inputSchema?: JsonObject;
			annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
		}>;
		return tools.map((tool) => ({
			server: this.id,
			name: tool.name,
			description: tool.description ?? "",
			inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
			readOnly: tool.annotations?.readOnlyHint === true,
			destructive: tool.annotations?.destructiveHint === true,
		}));
	}

	async call(tool: string, args: JsonObject, _context: Context): Promise<McpCallResult> {
		const result = (await this.#mcp.callTool({
			name: tool,
			arguments: args,
			serverId: this.id,
		})) as { content?: McpContent[]; isError?: boolean };
		return { content: result.content ?? [], isError: result.isError === true };
	}
}

/** Wait for restored connections before the harness reads the tool list. */
export async function settledSources(
	mcp: MCPClientManager,
	servers: readonly string[],
): Promise<WorkerToolSource[]> {
	await mcp.waitForConnections({ timeout: 10_000 }).catch(() => undefined);
	return servers.map((server) => new WorkerToolSource(mcp, server));
}
