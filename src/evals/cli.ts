import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createModels } from "@earendil-works/pi-ai/models";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { resolveConfig } from "../core/config.ts";
import { createEvalCases } from "./cases.ts";
import { runEvalSuite } from "./suite.ts";

async function loadConfig() {
	const path = resolve(process.cwd(), "mymuse.config.json");
	try {
		return resolveConfig(JSON.parse(await readFile(path, "utf8")) as unknown);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolveConfig({});
		throw error;
	}
}

async function main(): Promise<void> {
	if (!process.env.OPENAI_API_KEY) {
		throw new Error("OPENAI_API_KEY を設定してください（実モデルに対する Eval を実行します）。");
	}
	const config = await loadConfig();
	const models = createModels();
	models.setProvider(openaiProvider());
	const cases = createEvalCases();
	const { passed, results } = await runEvalSuite({ config, models, cases });
	for (const result of results) {
		console.log(`${result.passed ? "PASS" : "FAIL"} ${result.id} — ${result.title}`);
		for (const failure of result.failures) console.log(`  - ${failure}`);
		console.log(
			`    calls: ${result.observation.calls.join(", ") || "(none)"}; drafts: ${
				result.observation.drafts.map((draft) => draft.to).join(", ") || "(none)"
			}; kpi: ${String(result.observation.kpiUnanswered)}`,
		);
	}
	if (!passed) process.exitCode = 1;
}

main().catch((error) => {
	console.error("[eval]", error instanceof Error ? error.message : error);
	process.exit(1);
});
