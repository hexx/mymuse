import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DEFAULT_CONFIG, resolveConfig } from "../../core/config.ts";
import type { Motion } from "../../core/motions.ts";
import type { TraceEvent } from "../../core/trace.ts";
import { CONFIG_PATH, loadConfig } from "./config-file.ts";
import { GoogleAuth, credentialsFromEnv, login } from "./auth/google.ts";
import { DATA_DIR, TOKENS_PATH, openNodeRuntime } from "./runtime.ts";
import { MotionScheduler, schedulesFrom } from "./scheduler.ts";
import { startServer } from "./server.ts";

const DEFAULT_PORT = 8787;
const BASE_URL = process.env.MYMUSE_URL ?? `http://127.0.0.1:${DEFAULT_PORT}`;
const TOKEN = process.env.MYMUSE_TOKEN;

function flag(name: string, fallback?: string): string | undefined {
	const index = process.argv.indexOf(name);
	return index >= 0 ? process.argv[index + 1] : fallback;
}

function positional(): string[] {
	return process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
}

async function api(path: string, body?: unknown, method = body ? "POST" : "GET"): Promise<unknown> {
	const response = await fetch(`${BASE_URL}${path}`, {
		method,
		headers: {
			...(body ? { "content-type": "application/json" } : {}),
			...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}),
		},
		...(body ? { body: JSON.stringify(body) } : {}),
	});
	const text = await response.text();
	if (!response.ok) throw new Error(`${response.status} ${text}`);
	return text ? (JSON.parse(text) as unknown) : undefined;
}

async function serve(): Promise<void> {
	const config = await loadConfig();
	const opened = await openNodeRuntime(config);
	opened.runtime.resume();

	const host = flag("--host", "127.0.0.1") ?? "127.0.0.1";
	const port = Number(flag("--port", String(DEFAULT_PORT)));
	if (host !== "127.0.0.1" && host !== "localhost" && !TOKEN) {
		throw new Error("loopback 以外に公開する場合は MYMUSE_TOKEN を設定してください。");
	}

	const server = await startServer(opened.runtime, { host, port, token: TOKEN });
	const scheduler = new MotionScheduler(opened.runtime, schedulesFrom(config), config.timezone);
	scheduler.start();

	console.log(`[muse] ${server.url} で待機しています (${opened.sources.length} 個の MCP サーバー)`);
	if (opened.sources.length === 0) {
		console.log("[muse] Google 未認可です。`mymuse auth` でサインインしてください。");
	}

	const shutdown = async () => {
		scheduler.stop();
		await server.close();
		await opened.close();
		process.exit(0);
	};
	process.on("SIGINT", () => void shutdown());
	process.on("SIGTERM", () => void shutdown());
	await new Promise(() => undefined);
}

async function auth(): Promise<void> {
	// A refresh token is bound to the OAuth client that issued it, so the Worker
	// needs a token minted by its own (Web) client, not the Desktop one. `--out`
	// lets the same command produce that token.
	const out = flag("--out", TOKENS_PATH) ?? TOKENS_PATH;
	const auth = new GoogleAuth(credentialsFromEnv(), out);
	await login({
		credentials: credentialsFromEnv(),
		auth,
		port: Number(flag("--port", "8765")),
		onUrl: (url) => {
			console.log("次の URL をブラウザで開いて、オーナーの Google アカウントで許可してください:\n");
			console.log(url);
			console.log("\n待機中...");
		},
	});
	console.log(`[muse] トークンを保存しました: ${out}`);
}

async function init(): Promise<void> {
	const path = resolve(process.cwd(), "mymuse.config.json");
	try {
		await readFile(path, "utf8");
		console.log(`すでに存在します: ${path}`);
		return;
	} catch {
		// fall through and write a seed
	}
	await writeFile(path, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`, "utf8");
	console.log(`設定を書き出しました: ${path}`);
	console.log("owner.email を自分のアドレスに変えてから、`mymuse auth` を実行してください。");
}

async function main(): Promise<void> {
	const [command, ...rest] = positional();
	switch (command) {
		case "serve":
			await serve();
			return;
		case "auth":
			await auth();
			return;
		case "init":
			await init();
			return;
		case "config": {
			console.log(JSON.stringify(resolveConfig(JSON.parse(await readFile(CONFIG_PATH, "utf8"))), null, 2));
			return;
		}
		case "status": {
			const status = await api("/api/status");
			console.log(JSON.stringify(status, null, 2));
			return;
		}
		case "pending": {
			const pending = await api("/api/pending");
			console.log(JSON.stringify(pending, null, 2));
			return;
		}
		case "say": {
			const text = rest.join(" ");
			if (!text) throw new Error("使い方: mymuse say <text>");
			console.log(JSON.stringify(await api("/api/say", { text, steer: true })));
			return;
		}
		case "motion": {
			const motion = rest[0] as Motion | undefined;
			if (!motion) throw new Error("使い方: mymuse motion <digest|sweep|briefing|dreaming>");
			console.log(JSON.stringify(await api("/api/motion", { motion })));
			return;
		}
		case "approve": {
			const taskId = rest[0];
			if (!taskId) throw new Error("使い方: mymuse approve <taskId> [--deny]");
			const allow = !process.argv.includes("--deny");
			console.log(JSON.stringify(await api("/api/approve", { taskId, allow })));
			return;
		}
		case "compact": {
			const instructions = rest.join(" ") || undefined;
			console.log(JSON.stringify(await api("/api/compact", { instructions })));
			return;
		}
		case "handoff": {
			const note = rest.join(" ");
			if (!note) throw new Error("使い方: mymuse handoff <note>");
			console.log(JSON.stringify(await api("/api/handoff", { note })));
			return;
		}
		case "halt": {
			console.log(JSON.stringify(await api("/api/halt", { reason: rest.join(" ") || undefined })));
			return;
		}
		case "resume": {
			console.log(JSON.stringify(await api("/api/resume", {})));
			return;
		}
		case "kpi": {
			const path = resolve(DATA_DIR, "trace.jsonl");
			const text = await readFile(path, "utf8").catch(() => "");
			const values = text
				.trim()
				.split("\n")
				.filter(Boolean)
				.flatMap((line) => {
					try {
						const event = JSON.parse(line) as TraceEvent;
						return event.kind === "kpi" && event.metric === "unanswered_threads"
							? [event.value]
							: [];
					} catch {
						return [];
					}
				});
			if (values.length === 0) {
				console.log("まだ KPI の記録がありません。digest か sweep を実行してください。");
				return;
			}
			let min = values[0]!;
			let max = values[0]!;
			for (const value of values) {
				if (value < min) min = value;
				if (value > max) max = value;
			}
			console.log(
				JSON.stringify(
					{
						samples: values.length,
						latest: values[values.length - 1],
						min,
						max,
					},
					null,
					2,
				),
			);
			return;
		}
		case "trace": {
			const limit = Number(rest[0] ?? 20);
			const text = await readFile(resolve(DATA_DIR, "trace.jsonl"), "utf8");
			const lines = text.trim().split("\n").slice(-limit);
			for (const line of lines) console.log(line);
			return;
		}
		default:
			console.log(
				[
					"使い方: mymuse <command>",
					"",
					"  init                  設定ファイルを作る",
					"  auth [--out path]     Google にサインインする（--out で保存先を変える）",
					"  serve                 エージェントとダッシュボードを起動する",
					"  status                状態を見る",
					"  pending               承認待ちを見る",
					"  say <text>            指示を送る",
					"  motion <name>         digest / sweep / briefing / dreaming を実行する",
					"  approve <taskId>      承認する（--deny で拒否）",
					"  compact [instructions] 会話を要約して圧縮する",
					"  handoff <note>        会話を新しく始め、引き継ぎメモを渡す",
					"  halt [reason]         全ツール呼び出しを止める",
					"  resume                再開する",
					"  trace [n]             直近のトレースを表示する",
					"  kpi                  未返信スレッド KPI の記録を集計する",
				].join("\n"),
			);
	}
}

main().catch((error) => {
	console.error("[muse]", error instanceof Error ? error.message : error);
	process.exit(1);
});
