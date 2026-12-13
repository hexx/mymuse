import type { Context } from "@earendil-works/chord/context";
import type { JsonObject } from "@earendil-works/pi-durable";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { McpCallResult, McpContent, McpToolInfo, ToolSource } from "../../core/mcp/contract.ts";
import type { GoogleAuth } from "./auth/google.ts";

/**
 * The only origins allowed to receive a Google access token. The URLs come from
 * an editable config file, so an allowlist is what stops a typo (or a hostile
 * edit) from shipping the token to another host.
 */
const ALLOWED_HOSTS = new Set(["gmailmcp.googleapis.com", "calendarmcp.googleapis.com"]);

/**
 * One Google Workspace MCP server, over Streamable HTTP. Google's servers
 * authenticate with a bearer token on every request, so the transport gets a
 * fetch that asks the token store each time rather than freezing one token in
 * the headers at connect time.
 */
export class NodeToolSource implements ToolSource {
	readonly id: string;
	readonly #client: Client;

	private constructor(id: string, client: Client) {
		this.id = id;
		this.#client = client;
	}

	static async connect(options: {
		server: string;
		url: string;
		auth?: GoogleAuth;
	}): Promise<NodeToolSource> {
		const endpoint = new URL(options.url);
		if (endpoint.protocol !== "https:") {
			throw new Error("Google の MCP は https でのみ接続します。");
		}
		const { host } = endpoint;
		if (!ALLOWED_HOSTS.has(host)) {
			throw new Error(
				`${host} には接続しません。MCP の URL は Google のサーバー（${[...ALLOWED_HOSTS].join(", ")}）だけを許可しています。`,
			);
		}
		const client = new Client({ name: "mymuse", version: "0.1.0" }, { capabilities: {} });
		const auth = options.auth;
		const transport = new StreamableHTTPClientTransport(endpoint, {
			...(auth
				? {
						fetch: async (url: string | URL, init?: RequestInit) => {
							const token = await auth.accessToken();
							// `HeadersInit` may be a Headers instance or tuples; spreading
							// an object would silently drop those entries.
							const headers = new Headers(init?.headers);
							headers.set("authorization", `Bearer ${token}`);
							return fetch(url, { ...init, headers });
						},
					}
				: {}),
		});
		await client.connect(transport);
		return new NodeToolSource(options.server, client);
	}

	async list(): Promise<McpToolInfo[]> {
		const { tools } = await this.#client.listTools();
		return tools.map((tool) => ({
			server: this.id,
			name: tool.name,
			description: tool.description ?? "",
			inputSchema: (tool.inputSchema ?? { type: "object", properties: {} }) as JsonObject,
			readOnly: tool.annotations?.readOnlyHint === true,
			destructive: tool.annotations?.destructiveHint === true,
		}));
	}

	async call(tool: string, args: JsonObject, _context: Context): Promise<McpCallResult> {
		const result = (await this.#client.callTool({
			name: tool,
			arguments: args,
		})) as { content?: McpContent[]; isError?: boolean };
		return {
			content: result.content ?? [],
			isError: result.isError === true,
		};
	}

	async close(): Promise<void> {
		await this.#client.close();
	}
}
