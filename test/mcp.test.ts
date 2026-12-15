import { describe, expect, it } from "vitest";
import { assertGoogleMcpUrl } from "../src/core/mcp/origins.ts";

describe("the Google MCP origin allowlist", () => {
	it("refuses to send a Google token to any host but Google's", () => {
		// The URL comes from an editable config value, so the allowlist is what
		// keeps a typo from exfiltrating the access token.
		expect(() => assertGoogleMcpUrl("https://evil.example/mcp")).toThrow(/Google のサーバー/);
		expect(() => assertGoogleMcpUrl("https://gmailmcp.googleapis.com/mcp/v1")).not.toThrow();
	});
});
