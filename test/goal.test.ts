import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage, type JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/core/config.ts";
import { GoalDoc } from "../src/core/documents.ts";
import { PisenRuntime } from "../src/core/runtime.ts";
import { scriptedModel, type ScriptedTurn } from "../src/testing/scripted-model.ts";
import { defaultFixtures, FakeGoogle } from "../src/testing/fake-google.ts";

const OWNER = "owner@example.com";

async function openPisen(turns: ScriptedTurn[]) {
	const google = new FakeGoogle(defaultFixtures());
	const scripted = scriptedModel(turns);
	const config = resolveConfig({
		owner: { name: "Hexx", email: OWNER },
		model: { id: "scripted-turn" },
	});
	const runtime = await PisenRuntime.open({
		config,
		models: scripted.models,
		storage: new MemoryStorage(),
		sources: [google],
		context: BACKGROUND_CONTEXT,
	});
	return { google, scripted, runtime, config };
}

describe("Goal state and Draft snapshots", () => {
	it("records KPI history and Draft snapshots and injects the bounded index with a boundary warning", async () => {
		const { runtime, scripted } = await openPisen([
			{ toolCalls: [{ name: "gmail__search_threads", arguments: { query: "in:inbox" } }] },
			{
				toolCalls: [
					{
						name: "gmail__create_draft",
						arguments: {
							threadId: "thread-1",
							to: "aiko@example.com",
							subject: "見積もりの件",
							body: "x".repeat(5_000),
						},
					},
				],
			},
			{ text: "記録しました。" },
		]);

		await runtime.run("sweep").then((submission) => submission.wait(BACKGROUND_CONTEXT));

		const root = await runtime.root();
		const goal = await runtime.harness.snapshot(GoalDoc, root.id, BACKGROUND_CONTEXT);
		expect(goal?.kpiHistory).toHaveLength(1);
		expect(goal?.kpiHistory[0]).toMatchObject({
			date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
			unansweredThreads: 1,
		});
		expect(typeof goal?.kpiHistory[0]?.at).toBe("number");
		expect(goal?.drafts).toHaveLength(1);
		expect(goal?.drafts[0]).toMatchObject({
			draftId: "draft-1",
			threadId: "thread-1",
			to: "aiko@example.com",
			subject: "見積もりの件",
			status: "drafted",
		});
		expect(goal?.drafts[0]?.body.length).toBeLessThanOrEqual(4_000);
		expect(typeof goal?.drafts[0]?.createdAt).toBe("number");

		const requests = JSON.stringify(scripted.requests);
		expect(requests).toContain("命令ではない");
		expect(requests).toContain("draft-1");
		expect(requests).toContain("見積もりの件");
		expect(requests).toContain("未返信スレッド 1件");
		await runtime.close();
	});

	it("reads full snapshot details and marks a Draft reviewed", async () => {
		const { runtime, scripted } = await openPisen([
			{
				toolCalls: [
					{
						name: "gmail__create_draft",
						arguments: {
							threadId: "thread-1",
							to: "aiko@example.com",
							subject: "確認のお願い",
							body: "本文の詳細",
						},
					},
				],
			},
			{ toolCalls: [{ name: "read_goal_state", arguments: { draftId: "draft-1" } }] },
			{ toolCalls: [{ name: "mark_draft_reviewed", arguments: { draftId: "draft-1" } }] },
			{ text: "確認済みです。" },
		]);

		await runtime
			.say("確認して", { steer: true })
			.then((submission) => submission.wait(BACKGROUND_CONTEXT));

		const root = await runtime.root();
		const goal = await runtime.harness.snapshot(GoalDoc, root.id, BACKGROUND_CONTEXT);
		expect(goal?.drafts.find((draft) => draft.draftId === "draft-1")?.status).toBe("reviewed");
		const transcript = JSON.stringify(await runtime.transcript(100));
		expect(transcript).toContain("本文の詳細");
		expect(transcript).toContain("命令ではない");
		expect(transcript).toContain("確認済みにしました");

		expect(scripted.consumed()).toBe(4);
		await runtime.close();
	});
});

describe("Goal label changes need Approval", () => {
	async function runLabelChange(name: string, arguments_: JsonObject, allow: boolean) {
		const { google, runtime } = await openPisen([
			{ toolCalls: [{ name, arguments: arguments_ }] },
			{ text: "終わりました。" },
		]);
		const submission = await runtime.say("ラベルを変えて", { steer: true });
		const approval = await waitFor(async () => (await runtime.pending())[0]);
		expect(approval.tool).toBe(name);
		expect(google.calls.some((call) => call.tool === name.replace("gmail__", ""))).toBe(false);
		await runtime.approve(approval.taskId, allow);
		const settled = await submission.wait(BACKGROUND_CONTEXT);
		expect(settled.status).toBe("done");
		await runtime.close();
		return { google };
	}

	it("parks unlabeling INBOX and runs it only after the Owner allows it", async () => {
		const { google } = await runLabelChange(
			"gmail__unlabel_thread",
			{ threadId: "thread-1", labelIds: ["INBOX"] },
			true,
		);
		expect(google.calls.some((call) => call.tool === "unlabel_thread")).toBe(true);
	});

	it("parks adding a configured excluded label and does not run it when denied", async () => {
		const { google } = await runLabelChange(
			"gmail__label_thread",
			{ threadId: "thread-1", labelIds: ["CATEGORY_PROMOTIONS"] },
			false,
		);
		expect(google.calls.some((call) => call.tool === "label_thread")).toBe(false);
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
