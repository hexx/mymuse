import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/core/config.ts";
import { MuseRuntime } from "../src/core/runtime.ts";
import { scriptedModel, type ScriptedTurn } from "../src/testing/scripted-model.ts";
import { defaultFixtures, FakeGoogle } from "./fake-google.ts";

const OWNER = "owner@example.com";

async function openMuse(turns: ScriptedTurn[], fixtures = defaultFixtures()) {
	const google = new FakeGoogle(fixtures);
	const scripted = scriptedModel(turns);
	const config = resolveConfig({
		owner: { name: "Hexx", email: OWNER },
		model: { provider: "scripted", id: "scripted-turn" },
	});
	const runtime = await MuseRuntime.open({
		config,
		models: scripted.models,
		storage: new MemoryStorage(),
		sources: [google],
		context: BACKGROUND_CONTEXT,
	});
	return { google, scripted, runtime, config };
}

async function waitFor<T>(probe: () => Promise<T | undefined>, timeoutMs = 3000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = await probe();
		if (value !== undefined) return value;
		if (Date.now() > deadline) throw new Error("timed out waiting for a condition");
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

describe("Muse over pi-durable", () => {
	it("sends the digest to the Owner without an Approval", async () => {
		const { google, runtime } = await openMuse([
			{ toolCalls: [{ name: "gmail__search_threads", arguments: { query: "in:inbox" } }] },
			{ toolCalls: [{ name: "send_digest", arguments: { subject: "[Muse] 今日のダイジェスト", body: "1件あります" } }] },
			{ text: "送りました。" },
		]);

		const submission = await runtime.run("digest");
		const settled = await submission.wait(BACKGROUND_CONTEXT);

		expect(settled.status).toBe("done");
		expect(google.sent).toHaveLength(1);
		expect(google.sent[0]?.to).toBe(OWNER);
		await runtime.close();
	});

	it("parks a send for Approval and sends only once the Owner allows it", async () => {
		const { google, runtime } = await openMuse([
			{ toolCalls: [{ name: "approved_send", arguments: { draftId: "draft-1" } }] },
			{ text: "送信しました。" },
		]);

		const submission = await runtime.say("これを送ってください", { steer: true });
		const approval = await waitFor(async () => {
			const pending = await runtime.pending();
			return pending[0];
		});

		expect(approval.tool).toBe("gmail__send_message");
		expect(google.sent).toHaveLength(0);

		await runtime.approve(approval.taskId, true);
		const settled = await submission.wait(BACKGROUND_CONTEXT);

		expect(settled.status).toBe("done");
		expect(google.sent).toHaveLength(1);
		await runtime.close();
	});

	it("does not run a tool while Muse is halted", async () => {
		const { google, runtime } = await openMuse([
			{ toolCalls: [{ name: "gmail__create_draft", arguments: { to: "aiko@example.com", body: "hi" } }] },
			{ text: "止められました。" },
		]);

		await runtime.halt("メンテナンス中");
		const submission = await runtime.run("sweep");
		await submission.wait(BACKGROUND_CONTEXT);

		expect(google.calls.map((call) => call.tool)).not.toContain("create_draft");
		await runtime.close();
	});

	it("offers only classified tools to the model", async () => {
		const { runtime } = await openMuse([{ text: "何もしません。" }]);
		const root = await runtime.root();
		const agent = await root.agent(BACKGROUND_CONTEXT);
		const names = agent.tools.map((tool) => tool.name).sort();

		expect(names).toContain("gmail__search_threads");
		expect(names).toContain("calendar__list_events");
		expect(names).not.toContain("gmail__send_message");
		expect(names).not.toContain("gmail__archive_thread");
		await runtime.close();
	});

	it("keeps an unclassified MCP tool off the model but reachable from code", async () => {
		const { runtime } = await openMuse([{ text: "ok" }]);
		const root = await runtime.root();
		const agent = await root.agent(BACKGROUND_CONTEXT);

		expect(agent.callable.map((tool) => tool.name)).toContain("gmail__archive_thread");
		await runtime.close();
	});
});
