import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/core/config.ts";
import { MemoryDoc } from "../src/core/documents.ts";
import { MuseRuntime } from "../src/core/runtime.ts";
import { scriptedModel, type ScriptedTurn } from "../src/testing/scripted-model.ts";
import { defaultFixtures, FakeGoogle } from "../src/testing/fake-google.ts";

describe("Memory editing", () => {
	it("remembers, updates, reads, and forgets notes with stable ids", async () => {
		const turns: ScriptedTurn[] = [
			{ toolCalls: [{ name: "remember", arguments: { scope: "owner", text: "短く書く" } }] },
			{ text: "覚えました。" },
		];
		const scripted = scriptedModel(turns);
		const runtime = await MuseRuntime.open({
			config: resolveConfig({
				owner: { name: "Hexx", email: "owner@example.com" },
				model: { provider: "scripted", id: "scripted-turn" },
			}),
			models: scripted.models,
			storage: new MemoryStorage(),
			sources: [new FakeGoogle(defaultFixtures())],
			context: BACKGROUND_CONTEXT,
		});
		const root = await runtime.root();

		await runtime.say("覚えて", { steer: true }).then((submission) => submission.wait(BACKGROUND_CONTEXT));
		const stored = await runtime.harness.snapshot(MemoryDoc, root.id, BACKGROUND_CONTEXT);
		expect(stored?.owner).toHaveLength(1);
		const id = stored!.owner[0]!.id;

		turns.push(
			{
				toolCalls: [
					{
						name: "update_memory",
						arguments: { scope: "owner", id, text: "短く書く。絵文字なし" },
					},
				],
			},
			{ text: "更新しました。" },
		);
		await runtime.say("直して", { steer: true }).then((submission) => submission.wait(BACKGROUND_CONTEXT));
		expect(
			(await runtime.harness.snapshot(MemoryDoc, root.id, BACKGROUND_CONTEXT))?.owner[0]?.text,
		).toBe("短く書く。絵文字なし");

		turns.push(
			{ toolCalls: [{ name: "read_memory", arguments: { scope: "owner" } }] },
			{ text: "読みました。" },
		);
		await runtime.say("読んで", { steer: true }).then((submission) => submission.wait(BACKGROUND_CONTEXT));
		const transcript = JSON.stringify(await runtime.transcript(100));
		expect(transcript).toContain("短く書く。絵文字なし");

		turns.push(
			{ toolCalls: [{ name: "forget_memory", arguments: { scope: "owner", id } }] },
			{ text: "忘れました。" },
		);
		await runtime.say("忘れて", { steer: true }).then((submission) => submission.wait(BACKGROUND_CONTEXT));
		expect((await runtime.harness.snapshot(MemoryDoc, root.id, BACKGROUND_CONTEXT))?.owner).toHaveLength(0);
		await runtime.close();
	});
});
