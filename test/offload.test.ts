import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/core/config.ts";
import { MuseRuntime } from "../src/core/runtime.ts";
import { scriptedModel, type ScriptedTurn } from "../src/testing/scripted-model.ts";
import { FakeGoogle } from "../src/testing/fake-google.ts";

function textOf(entry: { model?: unknown }): string {
	const messages = (entry.model ?? []) as Array<{ role?: string; content?: unknown; toolName?: string }>;
	return messages
		.filter((message) => message.role === "toolResult")
		.map((message) => {
			const content = message.content;
			if (!Array.isArray(content)) return "";
			return content
				.map((block) => (block && typeof block === "object" && "text" in block ? String((block as { text: unknown }).text) : ""))
				.join("");
		})
		.join("\n");
}

describe("context offloading", () => {
	it("replaces a large tool output with an id and lets the model read it back", async () => {
		const turns: ScriptedTurn[] = [
			{ toolCalls: [{ name: "gmail__search_threads", arguments: { query: "in:inbox" } }] },
			{ text: "確認しました。" },
		];
		const scripted = scriptedModel(turns);
		const google = new FakeGoogle({
			threads: [
				{
					id: "thread-big",
					from: "aiko@example.com",
					subject: "大きな結果",
					snippet: `BEGIN-${"x".repeat(55_000)}-ENDMARK`,
					labels: ["INBOX"],
					ageHours: 30,
					lastMessageFromMe: false,
				},
			],
			events: [],
		});
		const runtime = await MuseRuntime.open({
			config: resolveConfig({
				owner: { name: "Hexx", email: "owner@example.com" },
				model: { provider: "scripted", id: "scripted-turn" },
			}),
			models: scripted.models,
			storage: new MemoryStorage(),
			sources: [google],
			context: BACKGROUND_CONTEXT,
		});

		await runtime.run("digest").then((submission) => submission.wait(BACKGROUND_CONTEXT));
		const firstResults = (await runtime.transcript(50)).map(textOf).join("\n");
		const match = firstResults.match(/read_tool_output\(id="([^"]+)"\)/);
		expect(match).not.toBeNull();
		expect(firstResults).toContain("BEGIN-");
		expect(firstResults).not.toContain("ENDMARK");
		const id = match![1]!;

		turns.push(
			{ toolCalls: [{ name: "read_tool_output", arguments: { id, offset: 45_000, limit: 20_000 } }] },
			{ text: "全文を読みました。" },
		);
		await runtime.say("省略した結果を読んで", { steer: true }).then((submission) =>
			submission.wait(BACKGROUND_CONTEXT),
		);
		const allResults = (await runtime.transcript(100)).map(textOf).join("\n");
		expect(allResults).toContain("ENDMARK");
		await runtime.close();
	});
});
