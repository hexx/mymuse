import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	defineExtension,
	defineTool,
	Harness,
	createRegistry,
	MemoryStorage,
} from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { describe, expect, it } from "vitest";
import { scriptedModel } from "../src/testing/scripted-model.ts";

const echo = defineTool({
	name: "echo",
	description: "Echo a string.",
	parameters: obj({ text: str() }),
	replay: "safe",
	execute: async ({ text }) => ({ output: [{ type: "text", text: `echo:${text}` }] }),
});

describe("harness + scripted model", () => {
	it("answers through a tool round", async () => {
		const scripted = scriptedModel([
			{ toolCalls: [{ name: "echo", arguments: { text: "hi" } }] },
			{ text: "done" },
		]);
		const registry = createRegistry();
		registry.install(defineExtension({ name: "test", tools: [echo] }));

		const harness = await Harness.open(
			new MemoryStorage(),
			{ models: scripted.models, registry },
			BACKGROUND_CONTEXT,
		);
		const root = await harness.root(BACKGROUND_CONTEXT, {
			agent: { model: { provider: "scripted", modelId: "scripted-turn" } },
		});
		const submission = await root.submit(
			{ type: "input", content: "go" },
			BACKGROUND_CONTEXT,
		);
		const settled = await submission.wait(BACKGROUND_CONTEXT);

		expect(settled.status).toBe("done");
		await harness.close(BACKGROUND_CONTEXT);
	});
});
