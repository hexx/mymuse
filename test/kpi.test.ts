import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/core/config.ts";
import { countUnansweredThreads, isGoalKpiQuery } from "../src/core/kpi.ts";
import { motionPrompt, unansweredQuery } from "../src/core/motions.ts";

const config = resolveConfig({ owner: { name: "Hexx", email: "owner@example.com" } });
const now = Date.UTC(2026, 11, 13, 0, 0, 0);

describe("the unanswered-thread KPI", () => {
	it("returns undefined instead of zero for an unrecognized MCP thread shape", () => {
		expect(
			countUnansweredThreads(
				[
					{ id: "thread-1", subject: "hello", snippet: "something" },
					{ id: "thread-2", messages: [{ id: "m1" }] },
				],
				config,
				now,
			),
		).toBeUndefined();
	});

	it("counts zero when the search explicitly returned no threads", () => {
		expect(countUnansweredThreads([], config, now)).toBe(0);
	});

	it("counts a recognizable unanswered thread and ignores excluded labels", () => {
		const threads = [
			{
				id: "thread-1",
				from: "aiko@example.com",
				labels: ["INBOX"],
				ageHours: 30,
				lastMessageFromMe: false,
			},
			{
				id: "thread-2",
				from: "news@example.com",
				labels: ["INBOX", "CATEGORY_PROMOTIONS"],
				ageHours: 50,
				lastMessageFromMe: false,
			},
		];
		expect(countUnansweredThreads(threads, config, now)).toBe(1);
	});

	it("still recognizes a thread with only labels as a judged zero, not an unknown shape", () => {
		expect(countUnansweredThreads([{ id: "thread-1", labels: ["CATEGORY_PROMOTIONS"] }], config, now)).toBe(0);
	});

	it("treats only the inbox-wide unanswered search as Goal KPI evidence", () => {
		expect(isGoalKpiQuery(unansweredQuery(config))).toBe(true);
		expect(isGoalKpiQuery("in:inbox")).toBe(true);
		expect(isGoalKpiQuery("from:aiko@example.com")).toBe(false);
		expect(isGoalKpiQuery("in:inbox from:aiko@example.com")).toBe(false);
		expect(isGoalKpiQuery("in:inbox {from:aiko@example.com}")).toBe(false);
		expect(isGoalKpiQuery("in:inbox (subject:foo)")).toBe(false);
	});
});

describe("Motion prompts", () => {
	it("searches threads without -from:me and tells the model to check the newest sender", () => {
		const query = unansweredQuery(config);
		expect(query).not.toContain("-from:me");
		expect(query).toContain("in:inbox");
		const digest = motionPrompt("digest", config, now);
		const sweep = motionPrompt("sweep", config, now);
		for (const prompt of [digest, sweep]) {
			expect(prompt).toContain("最新メッセージが相手からのものか");
			expect(query).not.toContain("-from:me");
		}
	});

	it("guides autonomous schedule_followup use and Goal-oriented Dreaming", () => {
		const digest = motionPrompt("digest", config, now);
		expect(digest).toContain("schedule_followup");
		expect(digest).toContain("開始30分前");
		expect(digest).toContain("briefing");
		expect(digest).toContain("重複");
		const sweeping = motionPrompt("sweep", config, now);
		expect(sweeping).toContain("schedule_followup");
		const dreaming = motionPrompt("dreaming", config, now);
		expect(dreaming).toContain("read_goal_state");
		expect(dreaming).toContain("mark_draft_reviewed");
		expect(dreaming).toContain("gmail__get_thread");
		expect(dreaming).toContain("gmail__get_draft");
		expect(dreaming).toContain("KPI");
	});
});
