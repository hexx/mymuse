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

	it("rolls to tomorrow when today's time has passed", () => {
		const now = Date.UTC(2026, 11, 12, 23, 30); // Tokyo: 08:30 on the 13th
		const next = nextOccurrence("Asia/Tokyo", "07:00", now);
		expect(next - now).toBe(22.5 * 60 * 60 * 1000);
	});
});
