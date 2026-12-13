import { DurableObject } from "cloudflare:workers";
import { createModels } from "@earendil-works/pi-ai/models";
import { Harness } from "@earendil-works/pi-durable";
import { PiHarness } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";
import { MCPClientManager } from "agents/mcp/client";
import { createAI } from "agents/models/pi-ai";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { resolveConfig } from "../../core/config.ts";
import { assertGoogleMcpUrl } from "../../core/mcp/origins.ts";
import type { Motion } from "../../core/motions.ts";
import { createMuseRegistry } from "../../core/registry.ts";
import { MuseRuntime } from "../../core/runtime.ts";
import { handleRequest, type RouteOptions } from "../../routes.ts";
import { GoogleOAuthProvider } from "./google-provider.ts";
import { settledSources } from "./mcp.ts";

export interface Env {
	AI: Ai;
	Muse: DurableObjectNamespace<Muse>;
	/** `MuseConfig` as JSON. Secrets are separate bindings, never here. */
	MYMUSE_CONFIG?: string;
	/** Required: without it every API route refuses to serve. */
	MYMUSE_TOKEN?: string;
	/** The Worker's public origin, used to build the OAuth callback URL. */
	MYMUSE_CALLBACK?: string;
	GOOGLE_CLIENT_ID: string;
	GOOGLE_CLIENT_SECRET: string;
	GOOGLE_REFRESH_TOKEN: string;
}

/** The schedules this Worker declares, and the Motion each one runs. */
const CRON_MOTIONS: Record<string, Motion> = {
	"0 22 * * *": "digest", // 07:00 Asia/Tokyo
	"0 8 * * *": "sweep", // 17:00 Asia/Tokyo
	"30 14 * * *": "dreaming", // 23:30 Asia/Tokyo
};

/**
 * Muse on Cloudflare: `PiHarness` owns the durable session in this object's
 * SQLite, `MCPClientManager` owns the Google connections and their OAuth, and
 * `Lifecycle` wakes the object for pi's sleeps and timers. The core is the same
 * one the Node host runs.
 */
export class Muse extends DurableObject<Env> {
	readonly #config = resolveConfig(
		this.env.MYMUSE_CONFIG ? (JSON.parse(this.env.MYMUSE_CONFIG) as unknown) : {},
	);
	readonly #ai = createAI({ binding: this.env.AI });
	readonly #mcp: MCPClientManager;
	readonly #harness: PiHarness;
	readonly #callbackUrl: string;
	readonly lifecycle: Lifecycle;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.#callbackUrl = `${(env.MYMUSE_CALLBACK ?? "https://muse.invalid").replace(/\/$/, "")}/oauth/callback`;

		this.#mcp = new MCPClientManager("mymuse", "0.1.0", {
			createAuthProvider: () =>
				new GoogleOAuthProvider({
					clientId: env.GOOGLE_CLIENT_ID,
					clientSecret: env.GOOGLE_CLIENT_SECRET,
					refreshToken: env.GOOGLE_REFRESH_TOKEN,
					callbackUrl: this.#callbackUrl,
					read: (key) => this.ctx.storage.get(`mymuse:${key}`),
					write: (key, value) => this.ctx.storage.put(`mymuse:${key}`, value),
				}),
		});

		this.#harness = new PiHarness({
			harness: async ({ storage, context, instrument }) => {
				const models = createModels();
				models.setProvider(this.#ai.provider);
				const sources = await settledSources(this.#mcp, await this.#connectGoogle());
				const registry = await createMuseRegistry(this.#config, sources);
				return Harness.open(storage, instrument({ models, registry }), context);
			},
			defaults: {
				model: this.#ai(this.#config.model.id),
				thinkingLevel: this.#config.model.thinkingLevel,
			},
		});

		this.lifecycle = Lifecycle.install(this).use(this.#mcp).use(this.#harness);
	}

	/**
	 * Register and connect each Google server on first open. `MCPClientManager`
	 * persists the registrations, so a restored object skips this and only waits
	 * for its connections.
	 */
	async #connectGoogle(): Promise<string[]> {
		const servers: Array<[string, string]> = [
			["gmail", this.#config.mcp.gmail],
			["calendar", this.#config.mcp.calendar],
		];
		const known = new Set(this.#mcp.listServers().map((server) => server.id));
		for (const [id, url] of servers) {
			// Never hand the Google token to a host the config names but Google
			// does not own.
			assertGoogleMcpUrl(url);
			if (known.has(id)) continue;
			await this.#mcp.registerServer(id, { url, name: id, callbackUrl: this.#callbackUrl });
		}
		// A server that was registered but never discovered (its first attempt
		// failed) is retried here rather than staying tool-less forever.
		for (const [id] of servers) {
			if (this.#mcp.listTools({ serverId: id }).length === 0) {
				await this.#mcp.connectAndDiscover(id);
			}
		}
		return servers.map(([id]) => id);
	}

	async fetch(request: Request): Promise<Response> {
		const { pathname } = new URL(request.url);
		// Answer liveness before touching the harness: opening it connects to
		// Google, and a slow dependency must not make health look down.
		if (pathname === "/api/health") {
			return new Response(JSON.stringify({ ok: true }), {
				headers: { "content-type": "application/json" },
			});
		}
		// Fail closed. A public host without a token must not expose the kill
		// switch, the transcript, or `/api/approve`.
		if (!this.env.MYMUSE_TOKEN && pathname !== "/api/health") {
			return new Response(
				JSON.stringify({ error: "MYMUSE_TOKEN is not configured on this Worker" }),
				{ status: 503, headers: { "content-type": "application/json" } },
			);
		}

		const runtime = MuseRuntime.attach(
			await this.#harness.pi(),
			this.#config,
			BACKGROUND_CONTEXT,
		);
		const options: RouteOptions = this.env.MYMUSE_TOKEN
			? { token: this.env.MYMUSE_TOKEN }
			: { allowAnonymous: false };
		return handleRequest(request, runtime, options);
	}
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		return env.Muse.getByName("owner").fetch(request);
	},

	/** The developer schedules; each object wakes for its own motions. */
	async scheduled(controller: ScheduledController, env: Env): Promise<void> {
		const motion = CRON_MOTIONS[controller.cron];
		if (!motion) return;
		if (!env.MYMUSE_TOKEN) {
			console.error(`[muse] MYMUSE_TOKEN が未設定のため ${motion} を起動できません。`);
			return;
		}
		const response = await env.Muse.getByName("owner").fetch(
			new Request("https://muse.invalid/api/motion", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${env.MYMUSE_TOKEN}`,
				},
				body: JSON.stringify({ motion }),
			}),
		);
		if (!response.ok) {
			console.error(`[muse] ${motion} を起動できませんでした: ${response.status}`);
		}
	},
};
