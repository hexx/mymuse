import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { afterEach, describe, expect, it } from "vitest";
import { resolveConfig } from "../../src/core/config.ts";
import { MuseRuntime } from "../../src/core/runtime.ts";
import { projectTranscript } from "../../src/core/view.ts";
import { scriptedModel } from "../../src/testing/scripted-model.ts";
import { FakeGoogle, defaultFixtures } from "../../src/testing/fake-google.ts";

const CHILD = resolve(import.meta.dirname, "child.ts");
const TSX = resolve(process.cwd(), "node_modules/.bin/tsx");

let dir: string | undefined;

afterEach(async () => {
	if (dir) await rm(dir, { recursive: true, force: true });
	dir = undefined;
});

function runChild(dbPath: string, marker: string): Promise<number | null> {
	return new Promise((resolvePromise, reject) => {
		const child = spawn(TSX, [CHILD, dbPath, marker], {
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env },
		});
		let stderr = "";
		child.stderr.on("data", (chunk) => {
			stderr += String(chunk);
		});
		child.on("error", reject);
		child.on("exit", (code) => {
			if (code === 0) reject(new Error(`child exited cleanly, expected a crash:\n${stderr}`));
			else resolvePromise(code);
		});
	});
}

describe("crash recovery", () => {
	it("resumes the run, and does not re-run a tool that is not replay-safe", async () => {
		dir = await mkdtemp(join(tmpdir(), "mymuse-crash-"));
		const dbPath = join(dir, "muse.sqlite");
		const marker = join(dir, "marker.txt");

		const code = await runChild(dbPath, marker);
		expect(code).toBe(9);
		expect(await readFile(marker, "utf8")).toBe("ran\n");

		// A new process adopts the abandoned work. The next model request sees the
		// interrupted tool result, and answers without the tool running again.
		const scripted = scriptedModel([{ text: "復旧しました。" }]);
		const runtime = await MuseRuntime.open({
			config: resolveConfig({
				owner: { name: "Hexx", email: "owner@example.com" },
				model: { provider: "scripted", id: "scripted-turn" },
			}),
			models: scripted.models,
			storage: await openNodeSqliteStorage(dbPath),
			sources: [new FakeGoogle(defaultFixtures())],
			context: BACKGROUND_CONTEXT,
		});
		runtime.resume();

		const transcript = await waitForSettled(runtime);
		const lines = projectTranscript(transcript);
		const toolLine = lines.find((line) => line.role === "tool" && line.text.startsWith("crashy:"));

		expect(toolLine?.text).toContain("interrupted");
		expect(lines.some((line) => line.text.includes("復旧しました"))).toBe(true);
		expect(await readFile(marker, "utf8")).toBe("ran\n");

		await runtime.close();
	}, 30_000);
});

async function waitForSettled(runtime: MuseRuntime, timeoutMs = 15_000) {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const inspection = await runtime.harness.inspect(BACKGROUND_CONTEXT);
		const live = inspection.tasks.filter(
			(task) => task.state.kind === "running" || task.state.kind === "pending",
		);
		if (live.length === 0) return runtime.transcript(200);
		if (Date.now() > deadline) throw new Error("recovery did not finish");
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}
