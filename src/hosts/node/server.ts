import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { MuseRuntime } from "../../core/runtime.ts";
import { handleRequest, type RouteOptions } from "../../routes.ts";

export type ServerOptions = RouteOptions & {
	readonly port: number;
	readonly host: string;
};

async function toRequest(message: IncomingMessage, host: string): Promise<Request> {
	const url = new URL(message.url ?? "/", `http://${message.headers.host ?? host}`);
	const headers = new Headers();
	for (const [key, value] of Object.entries(message.headers)) {
		if (typeof value === "string") headers.set(key, value);
		else if (Array.isArray(value)) headers.set(key, value.join(", "));
	}
	if (message.method === "GET" || message.method === "HEAD") {
		return new Request(url, { method: message.method, headers });
	}
	const chunks: Buffer[] = [];
	for await (const chunk of message) chunks.push(chunk as Buffer);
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
	const server = createServer((message, response) => {
		void (async () => {
			try {
				const request = await toRequest(message, options.host);
				await write(response, await handleRequest(request, runtime, options));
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
	return {
		url: `http://${options.host}:${port}`,
		port,
		close: () =>
			new Promise<void>((resolve, reject) =>
				server.close((error) => (error ? reject(error) : resolve())),
			),
	};
}
