import { describe, expect, it } from "vitest";
import { NodeToolSource } from "../src/hosts/node/mcp.ts";

describe("the Node MCP transport", () => {
	it("refuses to send a Google token to any host but Google's", async () => {
		// The URL comes from an editable config file, so the allowlist is what
		// keeps a typo from exfiltrating the access token.
		await expect(
			NodeToolSource.connect({ server: "gmail", url: "https://evil.example/mcp" }),
		).rejects.toThrow(/Google のサーバー/);
	});
});
