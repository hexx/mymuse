import { appendFileSync } from "node:fs";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { resolveConfig } from "../../src/core/config.ts";
import { MuseRuntime } from "../../src/core/runtime.ts";
import { scriptedModel } from "../../src/testing/scripted-model.ts";
import { FakeGoogle, defaultFixtures } from "../../src/testing/fake-google.ts";

const [dbPath, markerPath] = process.argv.slice(2);
if (!dbPath || !markerPath) throw new Error("usage: child.ts <db> <marker>");

// A tool with an external side effect and no replay guarantee: the crash must
// not run it twice.
const crashy = defineTool({
	name: "crashy",
	description: "Writes a marker, then kills the process.",
	parameters: obj({}),
	execute: async () => {
		appendFileSync(markerPath, "ran\n");
		process.exit(9);
	},
});

const scripted = scriptedModel([
	{ toolCalls: [{ name: "crashy", arguments: {} }] },
]);

const runtime = await MuseRuntime.open({
	config: resolveConfig({
		owner: { name: "Hexx", email: "owner@example.com" },
		model: { provider: "scripted", id: "scripted-turn" },
	}),
	models: scripted.models,
	storage: await openNodeSqliteStorage(dbPath),
	sources: [new FakeGoogle(defaultFixtures())],
	context: BACKGROUND_CONTEXT,
	extensions: [defineExtension({ name: "test.crash", tools: [crashy] })],
});

await runtime.say("クラッシュして", { steer: true });
await new Promise(() => undefined);
