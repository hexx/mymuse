import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import { resolveConfig } from "../src/core/config.ts";
import { MuseRuntime } from "../src/core/runtime.ts";
import { scriptedModel, type ScriptedTurn } from "../src/testing/scripted-model.ts";
import { startServer } from "../src/hosts/node/server.ts";
import { defaultFixtures, FakeGoogle } from "../src/testing/fake-google.ts";

const OWNER = "owner@example.com";
let close: (() => Promise<void>) | undefined;

afterEach(async () => {
	await close?.();
	close = undefined;
});

async function boot(turns: ScriptedTurn[], token?: string) {
	const google = new FakeGoogle(defaultFixtures());
	const scripted = scriptedModel(turns);
	const runtime = await MuseRuntime.open({
		config: resolveConfig({
			owner: { name: "Hexx", email: OWNER },
			model: { provider: "scripted", id: "scripted-turn" },
		}),
		models: scripted.models,
		storage: new MemoryStorage(),
		sources: [google],
		context: BACKGROUND_CONTEXT,
	});
	const server = await startServer(runtime, { host: "127.0.0.1", port: 0, ...(token ? { token } : {}) });
	close = async () => {
		await server.close();
		await runtime.close();
	};
	return { runtime, google, base: server.url };
}

describe("the Owner's HTTP surface", () => {
	it("serves the dashboard and a health check without a token", async () => {
		const { base } = await boot([{ text: "ok" }]);
		expect((await fetch(`${base}/api/health`)).status).toBe(200);
		const page = await (await fetch(`${base}/`)).text();
		expect(page).toContain("Muse");
		expect(page).toContain("/api/status");
	});

	it("runs a Motion and shows it in the transcript", async () => {
		const { base, google } = await boot([
			{ toolCalls: [{ name: "gmail__search_threads", arguments: { query: "in:inbox" } }] },
			{ toolCalls: [{ name: "send_digest", arguments: { subject: "[Muse] 今日のダイジェスト", body: "1件あります" } }] },
			{ text: "送りました。" },
		]);

		const accepted = await fetch(`${base}/api/motion`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ motion: "digest" }),
		});
		expect(accepted.status).toBe(202);

		const lines = await waitForLines(base);
		expect(google.sent).toHaveLength(1);
		expect(lines.some((line) => line.text.includes("送りました"))).toBe(true);
		expect(lines.some((line) => line.role === "system" && line.kind === "app.motion.digest")).toBe(true);
	});

	it("halts on request and refuses every tool call afterwards", async () => {
		const { base, google } = await boot([
			{ toolCalls: [{ name: "gmail__search_threads", arguments: { query: "in:inbox" } }] },
			{ text: "止まっています。" },
		]);

		await fetch(`${base}/api/halt`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ reason: "テスト" }),
		});
		const status = (await (await fetch(`${base}/api/status`)).json()) as { halted: boolean };
		expect(status.halted).toBe(true);

		await fetch(`${base}/api/motion`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ motion: "sweep" }),
		});
		await waitForLines(base);
		expect(google.calls).toHaveLength(0);
	});

	it("refuses a cross-origin or non-JSON write", async () => {
		const { base } = await boot([{ text: "ok" }]);
		const crossOrigin = await fetch(`${base}/api/halt`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: "https://evil.example" },
			body: JSON.stringify({ reason: "csrf" }),
		});
		expect(crossOrigin.status).toBe(403);

		const simpleType = await fetch(`${base}/api/halt`, {
			method: "POST",
			headers: { "content-type": "text/plain" },
			body: JSON.stringify({ reason: "csrf" }),
		});
		expect(simpleType.status).toBe(415);

		const status = (await (await fetch(`${base}/api/status`)).json()) as { halted: boolean };
		expect(status.halted).toBe(false);
	});

	it("refuses a Host that resolves to loopback through another name", async () => {
		const { base } = await boot([{ text: "ok" }]);
		const port = Number(new URL(base).port);
		const { request } = await import("node:http");
		const status = await new Promise<number>((resolve, reject) => {
			const req = request(
				{
					host: "127.0.0.1",
					port,
					path: "/api/status",
					method: "GET",
					headers: { host: "attacker.example" },
				},
				(response) => {
					response.resume();
					resolve(response.statusCode ?? 0);
				},
			);
			req.on("error", reject);
			req.end();
		});
		expect(status).toBe(403);
	});

	it("refuses to bind publicly without a token", async () => {
		const scripted = scriptedModel([{ text: "ok" }]);
		const runtime = await MuseRuntime.open({
			config: resolveConfig({
				owner: { name: "Hexx", email: OWNER },
				model: { provider: "scripted", id: "scripted-turn" },
			}),
			models: scripted.models,
			storage: new MemoryStorage(),
			sources: [new FakeGoogle(defaultFixtures())],
			context: BACKGROUND_CONTEXT,
		});
		await expect(
			startServer(runtime, { host: "0.0.0.0", port: 0 }),
		).rejects.toThrow(/MYMUSE_TOKEN/);
		await runtime.close();
	});

	it("serves the dashboard shell without a token, but no API", async () => {
		const { base } = await boot([{ text: "ok" }], "s3cret");
		// The page is where the Owner enters the token, so it cannot require it.
		expect((await fetch(`${base}/`)).status).toBe(200);
		// Liveness must answer without credentials, or a monitor sees a dead host.
		expect((await fetch(`${base}/api/health`)).status).toBe(200);
		expect((await fetch(`${base}/api/status`)).status).toBe(401);
	});

	it("rejects API calls without the bearer token when one is configured", async () => {
		const { base } = await boot([{ text: "ok" }], "s3cret");
		expect((await fetch(`${base}/api/status`)).status).toBe(401);
		const authorized = await fetch(`${base}/api/status`, {
			headers: { authorization: "Bearer s3cret" },
		});
		expect(authorized.status).toBe(200);
	});
});

type Line = { role: string; kind: string; text: string };

async function waitForLines(base: string, timeoutMs = 4000): Promise<Line[]> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const body = (await (await fetch(`${base}/api/transcript`)).json()) as { lines: Line[] };
		const assistant = body.lines.filter((line) => line.role === "muse");
		const idle = await (await fetch(`${base}/api/status`)).json() as { busy: boolean };
		if (!idle.busy && assistant.length > 0) return body.lines;
		if (Date.now() > deadline) throw new Error("transcript never settled");
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}
