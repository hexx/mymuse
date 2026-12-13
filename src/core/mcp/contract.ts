import type { JsonObject } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";

/** One content block an MCP server returned. Anything Muse does not recognise is passed through as text. */
export type McpContent =
	| { type: "text"; text: string }
	| { type: "image"; data: string; mimeType: string }
	| { type: string; [key: string]: unknown };

export type McpToolInfo = {
	/** The server this tool belongs to, such as `gmail`. */
	readonly server: string;
	/** The server's own tool name, such as `search_threads`. */
	readonly name: string;
	readonly description: string;
	readonly inputSchema: JsonObject;
	readonly readOnly: boolean;
	readonly destructive: boolean;
};

export type McpCallResult = { content: McpContent[]; isError: boolean };

/**
 * A set of MCP tools, whichever transport delivered them. The Worker host wraps
 * `MCPClientManager`; the Node host wraps the MCP SDK client; tests wrap a fake.
 * The bridge above this seam turns any of them into pi tools, so the exposure
 * policy and the approval gate are identical on both hosts.
 */
export interface ToolSource {
	readonly id: string;
	list(): Promise<McpToolInfo[]>;
	call(tool: string, args: JsonObject, context: Context): Promise<McpCallResult>;
}
