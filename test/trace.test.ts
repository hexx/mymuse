import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vitest";
import { resolveConfig } from "../src/core/config.ts";
import { MuseRuntime } from "../src/core/runtime.ts";
import type { TraceEvent } from "../src/core/trace.ts";
import { JsonlTrace } from "../src/hosts/node/trace.ts";
import { scriptedModel, type ScriptedTurn } from "../src/testing/scripted-model.ts";
import { defaultFixtures, FakeGoogle } from "../src/testing/fake-google.ts";

let dir: string | undefined;
afterEach(async () => {
	if (dir) await rm(dir, { recursive: true, force: true });
	dir = undefined;
});

async function openMuse(turns: ScriptedTurn[], sink?: (event: TraceEvent) => void | Promise<void>) {
	const google = new FakeGoogle(defaultFixtures());
	const scripted = scriptedModel(turns);
	const runtime = await MuseRuntime.open({
		config: resolveConfig({
			owner: { name: "Hexx", email: "owner@example.com" },
			model: { provider: "scripted", id: "scripted-turn" },
		}),
		models: scripted.models,
		storage: new MemoryStorage(),
		sources: [google],
		context: BACKGROUND_CONTEXT,
		...(sink ? { onTrace: sink } : {}),
	});
	return { google, scripted, runtime };
}

describe("structured traces", () => {
	it("records a normal run, its tools, and the unanswered-thread KPI", async () => {
		const events: TraceEvent[] = [];
		const { runtime } = await openMuse(
			[
				{ toolCalls: [{ name: "gmail__search_threads", arguments: { query: "in:inbox" } }] },
				{ text: "1件です。" },
			],
			(event) => {
				events.push(event);
			},
		);
		await runtime.run("digest").then((submission) => submission.wait(BACKGROUND_CONTEXT));

		expect(events.find((event) => event.kind === "run.submitted")).toMatchObject({
			kind: "run.submitted",
			inputKind: "app.motion.digest",
			motion: "digest",
		});
		expect(
			events.some(
				(event) =>
					event.kind === "tool.call" &&
					event.tool === "gmail__search_threads" &&
					event.nested === false,
			),
		).toBe(true);
		expect(
			events.some(
				(event) => event.kind === "tool.result" && event.tool === "gmail__search_threads" && !event.isError,
			),
		).toBe(true);
		expect(events.find((event) => event.kind === "kpi")).toMatchObject({
			kind: "kpi",
			metric: "unanswered_threads",
			value: 1,
		});
		await waitFor(async () =>
			events.some((event) => event.kind === "run.end" && event.reason === "answer")
				? true
				: undefined,
		);
		await runtime.close();
	});

	it("records an Approval request, the Owner's answer, and the decision", async () => {
		const events: TraceEvent[] = [];
		const { runtime, google } = await openMuse(
			[
				{ toolCalls: [{ name: "gmail__send_message", arguments: { draftId: "draft-1" } }] },
				{ text: "送りました。" },
			],
			(event) => {
				events.push(event);
			},
		);
		const submission = await runtime.say("送って", { steer: true });
		const approval = await waitFor(async () => (await runtime.pending())[0]);
		expect(events.some((event) => event.kind === "approval.requested")).toBe(true);

		await runtime.approve(approval.taskId, true, "ok");
		await submission.wait(BACKGROUND_CONTEXT);
		expect(google.sent).toHaveLength(1);
		expect(events.some((event) => event.kind === "approval.answer" && event.allow)).toBe(true);
		expect(
			events.some((event) => event.kind === "approval.decided" && event.allow && event.taskId === approval.taskId),
		).toBe(true);
		await runtime.close();
	});

	it("writes serialized JSONL through JsonlTrace", async () => {
		dir = await mkdtemp(join(tmpdir(), "mymuse-trace-"));
		const path = join(dir, "trace.jsonl");
		const trace = new JsonlTrace(path);
		await Promise.all([
			trace.emit({ at: 1, kind: "run.submitted", inputKind: "app.followup", submissionId: "1" }),
			trace.emit({ at: 2, kind: "kpi", metric: "unanswered_threads", value: 3, tool: "gmail__search_threads" }),
		]);
		await trace.flush();
		const lines = (await readFile(path, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as TraceEvent);
		expect(lines).toHaveLength(2);
		expect(lines[1]).toMatchObject({ kind: "kpi", value: 3 });
	});
});

async function waitFor<T>(probe: () => Promise<T | undefined>, timeoutMs = 3000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = await probe();
		if (value !== undefined) return value;
		if (Date.now() > deadline) throw new Error("timed out waiting for a condition");
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}
