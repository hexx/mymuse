import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/core/config.ts";
import { MuseRuntime } from "../src/core/runtime.ts";
import { scriptedModel, type ScriptedTurn } from "../src/testing/scripted-model.ts";
import { defaultFixtures, FakeGoogle } from "../src/testing/fake-google.ts";

const OWNER = "owner@example.com";

describe("conversation compaction and handoff", () => {
	it("summarizes older entries and keeps the model working on the summary", async () => {
		const turns: ScriptedTurn[] = [
			{ text: "1つ目の回答です。" },
			{ text: "2つ目の回答です。" },
			{ text: "要約: 1つ目と2つ目の話をまとめた。" },
			{ text: "3つ目の回答です。" },
		];
		const scripted = scriptedModel(turns);
		const runtime = await MuseRuntime.open({
			config: resolveConfig({
				owner: { name: "Hexx", email: OWNER },
				model: { provider: "scripted", id: "scripted-turn" },
			}),
			models: scripted.models,
			storage: new MemoryStorage(),
			sources: [new FakeGoogle(defaultFixtures())],
			context: BACKGROUND_CONTEXT,
			settings: { compaction: { keepRecentTokens: 0, reserveTokens: 1000 } },
		});

		await runtime.say("最初の依頼", { steer: true }).then((submission) => submission.wait(BACKGROUND_CONTEXT));
		await runtime.say("次の依頼", { steer: true }).then((submission) => submission.wait(BACKGROUND_CONTEXT));
		const compacted = await runtime.compact("短く");
		expect(compacted.status).toBe("completed");
		expect(compacted.entryId).toBeDefined();

		await runtime.say("続きの依頼", { steer: true }).then((submission) => submission.wait(BACKGROUND_CONTEXT));
		const lastRequest = JSON.stringify(scripted.requests.at(-1));
		expect(lastRequest).toContain("要約:");
		expect(lastRequest).not.toContain("最初の依頼");
		await runtime.close();
	});

	it("starts a new context from a handoff note", async () => {
		const turns: ScriptedTurn[] = [
			{ text: "1つ目の回答です。" },
			{ text: "2つ目の回答です。" },
		];
		const scripted = scriptedModel(turns);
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

		await runtime.say("古い話題", { steer: true }).then((submission) => submission.wait(BACKGROUND_CONTEXT));
		await runtime.handoff("前の会話では古い話題を話した。");
		await runtime.say("新しい依頼", { steer: true }).then((submission) => submission.wait(BACKGROUND_CONTEXT));
		const lastRequest = JSON.stringify(scripted.requests.at(-1));
		expect(lastRequest).toContain("前の会話では古い話題を話した。");
		expect(lastRequest).not.toContain("古い話題\n");
		await runtime.close();
	});
});
