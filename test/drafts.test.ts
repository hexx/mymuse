import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage, type ToolExecutionApi } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/core/config.ts";
import { DraftsDoc, GoalDoc, ToolOutputDoc } from "../src/core/documents.ts";
import { createMcpExtension } from "../src/core/mcp/bridge.ts";
import { PisenRuntime } from "../src/core/runtime.ts";
import { scriptedModel } from "../src/testing/scripted-model.ts";
import { defaultFixtures, FakeGoogle } from "../src/testing/fake-google.ts";

async function sweep(draftsPerSweep: number) {
	const google = new FakeGoogle(defaultFixtures());
	const scripted = scriptedModel([
		{
			toolCalls: [
				{ name: "gmail__create_draft", arguments: { to: "aiko@example.com", subject: "a", body: "b" } },
				{ name: "gmail__create_draft", arguments: { to: "aiko@example.com", subject: "c", body: "d" } },
			],
		},
		{ text: "終わり。" },
	]);
	const runtime = await PisenRuntime.open({
		config: resolveConfig({
			owner: { name: "Hexx", email: "owner@example.com" },
			model: { id: "scripted-turn" },
			limits: { draftsPerSweep },
		}),
		models: scripted.models,
		storage: new MemoryStorage(),
		sources: [google],
		context: BACKGROUND_CONTEXT,
	});
	await runtime.run("sweep").then((submission) => submission.wait(BACKGROUND_CONTEXT));
	const text = (await runtime.transcript(50))
		.flatMap((entry) => entry.model ?? [])
		.map((message) => ("content" in message ? JSON.stringify(message.content) : ""))
		.join("\n");
	await runtime.close();
	return { google, text };
}

describe("the drafts-per-sweep limit", () => {
	it("stops the second draft instead of trusting the prompt", async () => {
		const { google, text } = await sweep(1);
		expect(google.drafts.size).toBe(1);
		expect(text).toContain("上限");
	});

	it("allows as many drafts as configured", async () => {
		const { google } = await sweep(2);
		expect(google.drafts.size).toBe(2);
	});
});

describe("draft reservation idempotency", () => {
	it("counts a task's Draft reservation once even if execute runs again", async () => {
		const google = new FakeGoogle(defaultFixtures());
		const config = resolveConfig({
			owner: { name: "Hexx", email: "owner@example.com" },
			model: { id: "scripted-turn" },
			limits: { draftsPerSweep: 1 },
		});
		const extension = await createMcpExtension([google], config);
		const createDraft = extension.tools?.find((tool) => tool.name === "gmail__create_draft");
		expect(createDraft).toBeDefined();

		const drafts = { day: "", count: 0 };
		const goal = { kpiHistory: [], drafts: [] };
		const output = { items: [] };
		const docs = new Map<unknown, unknown>([
			[DraftsDoc, drafts],
			[GoalDoc, goal],
			[ToolOutputDoc, output],
		]);
		const memos = new Map<string, unknown>();
		const api = {
			conversationId: "conversation-1",
			now: () => Date.UTC(2026, 11, 13, 0, 0, 0),
			diagnostic: () => undefined,
			memo: async (name: string, ...rest: unknown[]) => {
				if (rest.length >= 2) {
					memos.set(name, rest[0]);
					return rest[0];
				}
				return memos.get(name);
			},
			commit: async (change: (tx: { doc: (token: unknown) => Promise<unknown> }) => unknown) => {
				await change({ doc: async (token) => docs.get(token) });
			},
		} as unknown as ToolExecutionApi;

		const args = { to: "aiko@example.com", subject: "a", body: "b" };
		await createDraft!.execute(args, api, BACKGROUND_CONTEXT);
		await createDraft!.execute({ ...args, subject: "retry" }, api, BACKGROUND_CONTEXT);

		expect(drafts.count).toBe(1);
		expect(google.drafts.size).toBe(2);
	});
});
