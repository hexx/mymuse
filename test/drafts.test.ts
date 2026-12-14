import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/core/config.ts";
import { MuseRuntime } from "../src/core/runtime.ts";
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
	const runtime = await MuseRuntime.open({
		config: resolveConfig({
			owner: { name: "Hexx", email: "owner@example.com" },
			model: { provider: "scripted", id: "scripted-turn" },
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
