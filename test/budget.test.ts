import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/core/config.ts";
import { MuseRuntime } from "../src/core/runtime.ts";
import { scriptedModel } from "../src/testing/scripted-model.ts";
import { defaultFixtures, FakeGoogle } from "./fake-google.ts";

function config(dailyToolCalls: number) {
	return resolveConfig({
		owner: { name: "Hexx", email: "owner@example.com" },
		model: { provider: "scripted", id: "scripted-turn" },
		limits: { dailyToolCalls },
	});
}

describe("the daily tool budget", () => {
	it("caps MCP calls and lets the model see the refusal", async () => {
		const google = new FakeGoogle(defaultFixtures());
		const scripted = scriptedModel([
			{
				toolCalls: [
					{ name: "gmail__search_threads", arguments: { query: "in:inbox" } },
					{ name: "gmail__search_threads", arguments: { query: "in:inbox" } },
				],
			},
			{ text: "上限に達しました。" },
		]);
		const runtime = await MuseRuntime.open({
			config: config(1),
			models: scripted.models,
			storage: new MemoryStorage(),
			sources: [google],
			context: BACKGROUND_CONTEXT,
		});

		const settled = await runtime.run("digest").then((submission) =>
			submission.wait(BACKGROUND_CONTEXT),
		);
		expect(settled.status).toBe("done");
		expect(google.calls).toHaveLength(1);

		const text = (await runtime.transcript(50))
			.flatMap((entry) => entry.model ?? [])
			.map((message) => ("content" in message ? JSON.stringify(message.content) : ""))
			.join("\n");
		expect(text).toContain("上限");
		await runtime.close();
	});

	it("charges Muse's own tools too, not only MCP calls", async () => {
		const google = new FakeGoogle(defaultFixtures());
		const scripted = scriptedModel([
			{ toolCalls: [{ name: "remember", arguments: { scope: "owner", text: "短く書く" } }] },
			{ toolCalls: [{ name: "remember", arguments: { scope: "owner", text: "敬称はさん付け" } }] },
			{ text: "終わり。" },
		]);
		const runtime = await MuseRuntime.open({
			config: config(1),
			models: scripted.models,
			storage: new MemoryStorage(),
			sources: [google],
			context: BACKGROUND_CONTEXT,
		});

		await runtime.run("dreaming").then((submission) => submission.wait(BACKGROUND_CONTEXT));

		const text = (await runtime.transcript(50))
			.flatMap((entry) => entry.model ?? [])
			.map((message) => ("content" in message ? JSON.stringify(message.content) : ""))
			.join("\n");
		// The first remember is admitted, the second is refused by the budget.
		expect(text).toContain("短く書く");
		expect(text).toContain("上限");
		await runtime.close();
	});
});
