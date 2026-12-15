import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, resolveConfig, todayIn } from "../src/core/config.ts";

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

	it("treats a missing patch as the defaults", () => {
		expect(resolveConfig(undefined)).toEqual(DEFAULT_CONFIG);
	});

	it("names today in the Owner's timezone", () => {
		const at = Date.UTC(2026, 11, 12, 20, 0); // 2026-12-13 05:00 in Tokyo
		expect(todayIn("Asia/Tokyo", at)).toBe("2026-12-13");
		expect(todayIn("UTC", at)).toBe("2026-12-12");
	});

});
