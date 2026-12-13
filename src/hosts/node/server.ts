import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { MuseRuntime } from "../../core/runtime.ts";
import { authorized, handleRequest, type RouteOptions } from "../../routes.ts";

export type ServerOptions = RouteOptions & {
	readonly port: number;
	readonly host: string;
};

/** More than any request Muse makes; a larger body is refused before it is read. */
const MAX_BODY_BYTES = 256 * 1024;

function isLoopback(host: string): boolean {
	return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

/**
 * A loopback bind alone does not stop DNS rebinding: a hostile domain can
 * resolve to 127.0.0.1, so the browser's Origin and the request's Host both
 * carry the attacker's name and an Origin/Host comparison passes. The Host is
 * therefore checked against the address we actually bound.
 */
function trustedHost(message: IncomingMessage, port: number): boolean {
	const host = message.headers.host;
	const allowed = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
	if (!host || !allowed.has(host)) return false;
	const origin = message.headers.origin;
	return origin === undefined || origin === `http://${host}`;
}

async function toRequest(message: IncomingMessage, host: string): Promise<Request | undefined> {
	const url = new URL(message.url ?? "/", `http://${message.headers.host ?? host}`);
	const headers = new Headers();
	for (const [key, value] of Object.entries(message.headers)) {
		if (typeof value === "string") headers.set(key, value);
		else if (Array.isArray(value)) headers.set(key, value.join(", "));
	}
	if (message.method === "GET" || message.method === "HEAD") {
		return new Request(url, { method: message.method, headers });
	}
	const declared = Number(message.headers["content-length"] ?? 0);
	if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return undefined;
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of message) {
		size += (chunk as Buffer).length;
		if (size > MAX_BODY_BYTES) return undefined;
		chunks.push(chunk as Buffer);
	}
	return new Request(url, {
		method: message.method,
		headers,
		body: Buffer.concat(chunks),
	});
}

async function write(response: ServerResponse, reply: Response): Promise<void> {
	const headers: Record<string, string> = {};
	reply.headers.forEach((value, key) => {
		headers[key] = value;
	});
	response.writeHead(reply.status, headers);
	response.end(Buffer.from(await reply.arrayBuffer()));
}

/**
 * Muse's own HTTP server. It binds to loopback by default; a non-loopback bind
 * requires `MYMUSE_TOKEN`, so a misconfiguration cannot expose the kill switch.
 */
export async function startServer(
	runtime: MuseRuntime,
	options: ServerOptions,
): Promise<{ url: string; port: number; close: () => Promise<void> }> {
	if (!options.token && !isLoopback(options.host)) {
		throw new Error("loopback 以外に公開する場合は MYMUSE_TOKEN を設定してください。");
	}
	const routeOptions: RouteOptions = {
		...(options.token ? { token: options.token } : {}),
		// Anonymous access is a local convenience only: a publicly bound server
		// without a token refuses every API call.
		allowAnonymous: !options.token && isLoopback(options.host),
	};

	let boundPort = options.port;
	const server = createServer((message, response) => {
		void (async () => {
			try {
				if (routeOptions.allowAnonymous && !trustedHost(message, boundPort)) {
					response.writeHead(403, { "content-type": "application/json" });
					response.end(JSON.stringify({ error: "untrusted host" }));
					return;
				}
				// Refuse API calls before reading the body, so an unauthenticated caller
				// cannot make the process buffer anything. The dashboard shell itself
				// stays public: it is where the Owner enters the token.
				const pathname = new URL(message.url ?? "/", "http://localhost").pathname;
				const protectedPath = pathname.startsWith("/api/") && pathname !== "/api/health";
				if (protectedPath && !authorized(message.headers.authorization, routeOptions)) {
					response.writeHead(401, { "content-type": "application/json" });
					response.end(JSON.stringify({ error: "unauthorized" }));
					return;
				}
				const request = await toRequest(message, options.host);
				if (!request) {
					response.writeHead(413, { "content-type": "application/json" });
					response.end(JSON.stringify({ error: "request body too large" }));
					return;
				}
				await write(response, await handleRequest(request, runtime, routeOptions));
			} catch (error) {
				response.writeHead(500, { "content-type": "application/json" });
				response.end(JSON.stringify({ error: String(error) }));
			}
		})();
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port, options.host, () => resolve());
	});

	const address = server.address();
	const port = typeof address === "object" && address ? address.port : options.port;
	boundPort = port;
	return {
		url: `http://${options.host}:${port}`,
		port,
		close: () =>
			new Promise<void>((resolve, reject) =>
				server.close((error) => (error ? reject(error) : resolve())),
			),
	};
}
