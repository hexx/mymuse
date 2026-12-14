import type { MuseRuntime } from "./core/runtime.ts";
import type { Motion } from "./core/motions.ts";
import { projectTranscript } from "./core/view.ts";
import { DASHBOARD_HTML } from "./ui/dashboard.ts";

export type RouteOptions = {
	/** The bearer token every API route requires. */
	readonly token?: string;
	/**
	 * Allow unauthenticated API calls. Only a host bound to loopback may set it,
	 * and the Worker host never does: a public host without a token must refuse
	 * to serve rather than expose the kill switch.
	 */
	readonly allowAnonymous?: boolean;
};

const MOTIONS = new Set<Motion>(["digest", "sweep", "briefing", "dreaming"]);

function json(value: unknown, status = 200): Response {
	return new Response(JSON.stringify(value), {
		status,
		headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
	});
}

/** Whether one request may use the API. Exported so a host can check before reading a body. */
export function authorized(header: string | undefined, options: RouteOptions): boolean {
	if (options.token) return header === `Bearer ${options.token}`;
	return options.allowAnonymous === true;
}

async function readJson(request: Request): Promise<{ ok: true; body: unknown } | { ok: false }> {
	try {
		return { ok: true, body: await request.json() };
	} catch {
		return { ok: false };
	}
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

/**
 * The Owner's HTTP surface, shared by both hosts. Every route is the same on
 * Node and on a Durable Object, so there is one place where "who may halt Muse"
 * is decided.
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

	// A hostile page can POST to a loopback server without a preflight if it uses
	// a "simple" content type, and request.json() parses the body anyway. Require
	// JSON (which forces a preflight) and refuse a foreign Origin, so opening a
	// web page cannot halt Muse or approve a send.
	if (request.method !== "GET" && request.method !== "HEAD") {
		const origin = request.headers.get("origin");
		const host = request.headers.get("host");
		if (origin && host) {
			let sameOrigin = false;
			try {
				sameOrigin = new URL(origin).host === host;
			} catch {
				sameOrigin = false;
			}
			if (!sameOrigin) return json({ error: "cross-origin request refused" }, 403);
		}
		if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) {
			return json({ error: "content-type must be application/json" }, 415);
		}
	}

	if (!authorized(request.headers.get("authorization") ?? undefined, options)) {
		return json({ error: "unauthorized" }, 401);
	}

	if (url.pathname === "/api/status" && request.method === "GET") {
		return json({ ...(await runtime.status()), usage: await runtime.usage() });
	}

	if (url.pathname === "/api/transcript" && request.method === "GET") {
		const requested = Number(url.searchParams.get("limit") ?? 80);
		const limit = Number.isFinite(requested) ? Math.min(Math.max(Math.trunc(requested), 1), 400) : 80;
		const entries = await runtime.transcript(limit);
		return json({ lines: projectTranscript(entries) });
	}

	if (url.pathname === "/api/pending" && request.method === "GET") {
		return json({ pending: await runtime.pending() });
	}

	if (url.pathname === "/api/say" && request.method === "POST") {
		const parsed = await readJson(request);
		if (!parsed.ok) return json({ error: "invalid JSON" }, 400);
		const body = asRecord(parsed.body);
		const text = typeof body?.text === "string" ? body.text.trim() : "";
		if (!text) return json({ error: "text is required" }, 400);
		const submission = await runtime.say(text, { steer: body?.steer === true });
		return json({ id: String(submission.id), accepted: true }, 202);
	}

	if (url.pathname === "/api/motion" && request.method === "POST") {
		const parsed = await readJson(request);
		if (!parsed.ok) return json({ error: "invalid JSON" }, 400);
		const motion = asRecord(parsed.body)?.motion;
		if (typeof motion !== "string" || !MOTIONS.has(motion as Motion)) {
			return json({ error: "unknown motion" }, 400);
		}
		const submission = await runtime.run(motion as Motion);
		return json({ id: String(submission.id), accepted: true }, 202);
	}

	if (url.pathname === "/api/approve" && request.method === "POST") {
		const parsed = await readJson(request);
		if (!parsed.ok) return json({ error: "invalid JSON" }, 400);
		const body = asRecord(parsed.body);
		if (typeof body?.taskId !== "string" || typeof body.allow !== "boolean") {
			return json({ error: "taskId and allow are required" }, 400);
		}
		const result = await runtime.approve(
			body.taskId,
			body.allow,
			typeof body.note === "string" ? body.note : undefined,
		);
		return json({ result });
	}

	if (url.pathname === "/api/compact" && request.method === "POST") {
		const parsed = await readJson(request);
		if (!parsed.ok) return json({ error: "invalid JSON" }, 400);
		const instructions = asRecord(parsed.body)?.instructions;
		const result = await runtime.compact(
			typeof instructions === "string" && instructions.trim() ? instructions : undefined,
		);
		return json(result);
	}

	if (url.pathname === "/api/handoff" && request.method === "POST") {
		const parsed = await readJson(request);
		if (!parsed.ok) return json({ error: "invalid JSON" }, 400);
		const note = asRecord(parsed.body)?.note;
		if (typeof note !== "string" || !note.trim()) {
			return json({ error: "note is required" }, 400);
		}
		await runtime.handoff(note.trim());
		return json({ reset: true });
	}

	if (url.pathname === "/api/halt" && request.method === "POST") {
		const parsed = await readJson(request);
		const reason = parsed.ok ? asRecord(parsed.body)?.reason : undefined;
		await runtime.halt(typeof reason === "string" ? reason : undefined);
		return json({ halted: true });
	}

	if (url.pathname === "/api/resume" && request.method === "POST") {
		await runtime.unhalt();
		return json({ halted: false });
	}

	return json({ error: "not found" }, 404);
}
