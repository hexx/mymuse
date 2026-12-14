import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createModels } from "@earendil-works/pi-ai/models";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { MuseConfig } from "../../core/config.ts";
import type { ToolSource } from "../../core/mcp/contract.ts";
import { MuseRuntime } from "../../core/runtime.ts";
import { GoogleAuth, credentialsFromEnv } from "./auth/google.ts";
import { NodeToolSource } from "./mcp.ts";
import { JsonlTrace } from "./trace.ts";

export const DATA_DIR = resolve(process.cwd(), ".mymuse");
export const STORAGE_PATH = resolve(DATA_DIR, "muse.sqlite");
export const TOKENS_PATH = resolve(DATA_DIR, "google-tokens.json");
export const TRACE_PATH = resolve(DATA_DIR, "trace.jsonl");

export type OpenedRuntime = {
	readonly runtime: MuseRuntime;
	readonly sources: NodeToolSource[];
	readonly trace: JsonlTrace;
	readonly google: GoogleAuth | undefined;
	close: () => Promise<void>;
};

/**
 * The Node host: SQLite for state, an OpenAI-backed model registry, and
 * whatever Google MCP servers the Owner has authorized. Missing credentials are
 * not fatal — Muse starts, and says so — so a first run can happen before OAuth.
 */
export async function openNodeRuntime(config: MuseConfig): Promise<OpenedRuntime> {
	await mkdir(DATA_DIR, { recursive: true });
	const trace = new JsonlTrace(TRACE_PATH);

	const models = createModels();
	models.setProvider(openaiProvider());

	let google: GoogleAuth | undefined;
	const sources: NodeToolSource[] = [];
	try {
		google = new GoogleAuth(credentialsFromEnv(), TOKENS_PATH);
	} catch (error) {
		console.warn(`[muse] Google の認証情報がありません: ${String(error)}`);
	}
	if (google && (await google.load())) {
		// Connect each server on its own: one failing must not throw away the
		// other, and a connection that succeeded must still be closed later.
		for (const [server, url] of [
			["gmail", config.mcp.gmail],
			["calendar", config.mcp.calendar],
		] as const) {
			try {
				sources.push(await NodeToolSource.connect({ server, url, auth: google }));
			} catch (error) {
				console.warn(`[muse] ${server} MCP に接続できませんでした: ${String(error)}`);
			}
		}
	}

	const storage = await openNodeSqliteStorage(STORAGE_PATH);
	const runtime = await MuseRuntime.open({
		config,
		models,
		storage,
		sources,
		onTrace: (event) => trace.emit(event),
	});

	return {
		runtime,
		sources,
		trace,
		google,
		close: async () => {
			for (const source of sources) await source.close().catch(() => undefined);
			await runtime.close();
			await trace.flush();
		},
	};
}
