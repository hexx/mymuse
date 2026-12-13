import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, nextOccurrence, resolveConfig, todayIn } from "../src/core/config.ts";

describe("config", () => {
	it("merges a partial file over the defaults without dropping siblings", () => {
		const config = resolveConfig({
			owner: { email: "me@example.com" },
			schedule: { digest: "06:30" },
			limits: { dailyToolCalls: 5 },
		});

		expect(config.owner.email).toBe("me@example.com");
		expect(config.owner.name).toBe(DEFAULT_CONFIG.owner.name);
		expect(config.schedule.digest).toBe("06:30");
		expect(config.schedule.sweep).toBe(DEFAULT_CONFIG.schedule.sweep);
		expect(config.limits.dailyToolCalls).toBe(5);
		expect(config.limits.draftsPerSweep).toBe(DEFAULT_CONFIG.limits.draftsPerSweep);
	});

	it("refuses a config that would fail later", () => {
		expect(() => resolveConfig({ timezone: "Mars/Olympus" })).toThrow(/timezone/);
		expect(() => resolveConfig({ limits: { dailyToolCalls: 0 } })).toThrow(/limits\.dailyToolCalls/);
		expect(() => resolveConfig({ schedule: { digest: "7am" } })).toThrow(/schedule\.digest/);
		expect(() => resolveConfig({ owner: { email: "not-an-address" } })).toThrow(/owner\.email/);
		expect(() => resolveConfig({ mcp: { gmail: "http://gmailmcp.googleapis.com/x" } })).toThrow(/https/);
	});

	it("resolves a wall clock that falls inside a spring-forward gap", () => {
		// 02:30 on 2027-03-14 does not exist in New York; the convention is the
		// first instant after the gap, 03:30 local.
		const now = Date.UTC(2027, 2, 14, 0, 0);
		const next = nextOccurrence("America/New_York", "02:30", now);
		const local = new Intl.DateTimeFormat("en-CA", {
			timeZone: "America/New_York",
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		}).format(new Date(next));
		expect(local).toBe("03:30");
	});

	it("treats a missing patch as the defaults", () => {
		expect(resolveConfig(undefined)).toEqual(DEFAULT_CONFIG);
	});

	it("names today in the Owner's timezone", () => {
		const at = Date.UTC(2026, 11, 12, 20, 0); // 2026-12-13 05:00 in Tokyo
		expect(todayIn("Asia/Tokyo", at)).toBe("2026-12-13");
		expect(todayIn("UTC", at)).toBe("2026-12-12");
	});

	it("schedules the next local occurrence, not a fixed UTC offset", () => {
		const now = Date.UTC(2026, 11, 12, 20, 0); // Tokyo: 05:00 on the 13th
		const next = nextOccurrence("Asia/Tokyo", "07:00", now);
		const local = new Intl.DateTimeFormat("en-CA", {
			timeZone: "Asia/Tokyo",
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		}).format(new Date(next));

		expect(next).toBeGreaterThan(now);
		expect(local).toBe("07:00");
		expect(next - now).toBe(2 * 60 * 60 * 1000);
	});

	it("keeps the local wall clock across a DST change", () => {
		// 2027-03-14 07:00 New York is the day after the US spring-forward.
		const now = Date.UTC(2027, 2, 13, 12, 0); // 07:00 EST on the 13th
		const next = nextOccurrence("America/New_York", "07:00", now);
		const local = new Intl.DateTimeFormat("en-CA", {
			timeZone: "America/New_York",
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		}).format(new Date(next));

		expect(local).toBe("07:00");
		// A flat +24h would land at 08:00 local, so the gap must be 23 hours.
		expect(next - now).toBe(23 * 60 * 60 * 1000);
	});

	it("rolls to tomorrow when today's time has passed", () => {
		const now = Date.UTC(2026, 11, 12, 23, 30); // Tokyo: 08:30 on the 13th
		const next = nextOccurrence("Asia/Tokyo", "07:00", now);
		expect(next - now).toBe(22.5 * 60 * 60 * 1000);
	});
});
