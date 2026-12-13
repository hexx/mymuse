import type { MuseRuntime } from "./core/runtime.ts";
import type { Motion } from "./core/motions.ts";
import { projectTranscript } from "./core/view.ts";
import { DASHBOARD_HTML } from "./ui/dashboard.ts";

export type RouteOptions = {
	/** Required when the server is reachable from anywhere but loopback. */
	readonly token?: string;
};

const MOTIONS = new Set<Motion>(["digest", "sweep", "briefing", "dreaming"]);

function json(value: unknown, status = 200): Response {
	return new Response(JSON.stringify(value), {
		status,
		headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
	});
}

function authorized(request: Request, options: RouteOptions): boolean {
	if (!options.token) return true;
	const header = request.headers.get("authorization") ?? "";
	return header === `Bearer ${options.token}`;
}

/**
 * The Owner's HTTP surface, shared by both hosts. Every route is the same on
 * Node and on a Durable Object, so there is one place where "who may halt
 * Muse" is decided.
 */
export async function handleRequest(
	request: Request,
	runtime: MuseRuntime,
	options: RouteOptions = {},
): Promise<Response> {
	const url = new URL(request.url);

	if (url.pathname === "/" && request.method === "GET") {
		return new Response(DASHBOARD_HTML, {
			headers: { "content-type": "text/html; charset=utf-8" },
		});
	}

	if (url.pathname === "/api/health") return json({ ok: true });
	if (!authorized(request, options)) return json({ error: "unauthorized" }, 401);

	if (url.pathname === "/api/status" && request.method === "GET") {
		return json({ ...(await runtime.status()), usage: await runtime.usage() });
	}

	if (url.pathname === "/api/transcript" && request.method === "GET") {
		const limit = Number(url.searchParams.get("limit") ?? 80);
		const entries = await runtime.transcript(Number.isFinite(limit) ? Math.min(limit, 400) : 80);
		return json({ lines: projectTranscript(entries) });
	}

	if (url.pathname === "/api/pending" && request.method === "GET") {
		return json({ pending: await runtime.pending() });
	}

	if (url.pathname === "/api/say" && request.method === "POST") {
		const body = (await request.json()) as { text?: string; steer?: boolean };
		if (!body.text?.trim()) return json({ error: "text is required" }, 400);
		const submission = await runtime.say(body.text, { steer: body.steer === true });
		return json({ id: String(submission.id), accepted: true }, 202);
	}

	if (url.pathname === "/api/motion" && request.method === "POST") {
		const body = (await request.json()) as { motion?: string };
		if (!body.motion || !MOTIONS.has(body.motion as Motion)) {
			return json({ error: "unknown motion" }, 400);
		}
		const submission = await runtime.run(body.motion as Motion);
		return json({ id: String(submission.id), accepted: true }, 202);
	}

	if (url.pathname === "/api/approve" && request.method === "POST") {
		const body = (await request.json()) as { taskId?: string; allow?: boolean; note?: string };
		if (!body.taskId || typeof body.allow !== "boolean") {
			return json({ error: "taskId and allow are required" }, 400);
		}
		const result = await runtime.approve(body.taskId, body.allow, body.note);
		return json({ result });
	}

	if (url.pathname === "/api/halt" && request.method === "POST") {
		const body = (await request.json().catch(() => ({}))) as { reason?: string };
		await runtime.halt(body.reason);
		return json({ halted: true });
	}

	if (url.pathname === "/api/resume" && request.method === "POST") {
		await runtime.unhalt();
		return json({ halted: false });
	}

	return json({ error: "not found" }, 404);
}
