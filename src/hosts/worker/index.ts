import { DurableObject } from "cloudflare:workers";
import { createModels } from "@earendil-works/pi-ai/models";
import { Harness } from "@earendil-works/pi-durable";
import { PiHarness } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";
import { MCPClientManager } from "agents/mcp/client";
import { createAI } from "agents/models/pi-ai";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { resolveConfig } from "../../core/config.ts";
import { createMuseRegistry } from "../../core/registry.ts";
import { MuseRuntime } from "../../core/runtime.ts";
import { handleRequest } from "../../routes.ts";
import { GoogleOAuthProvider } from "./google-provider.ts";
import { settledSources } from "./mcp.ts";

export interface Env {
	AI: Ai;
	Muse: DurableObjectNamespace<Muse>;
	/** `MuseConfig` as JSON. Secrets are separate bindings, never here. */
	MYMUSE_CONFIG?: string;
	/** The Worker's public origin, used to build the OAuth callback URL. */
	MYMUSE_CALLBACK?: string;
	MYMUSE_TOKEN?: string;
	GOOGLE_CLIENT_ID: string;
	GOOGLE_CLIENT_SECRET: string;
	GOOGLE_REFRESH_TOKEN: string;
}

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
	readonly lifecycle: Lifecycle;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		const callbackUrl = `https://${new URL(this.env.MYMUSE_CALLBACK ?? "https://muse.invalid").host}/oauth/callback`;

		this.#mcp = new MCPClientManager("mymuse", "0.1.0", {
			createAuthProvider: () =>
				new GoogleOAuthProvider({
					clientId: env.GOOGLE_CLIENT_ID,
					clientSecret: env.GOOGLE_CLIENT_SECRET,
					refreshToken: env.GOOGLE_REFRESH_TOKEN,
					callbackUrl,
					read: (key) => this.ctx.storage.get(`mymuse:${key}`),
					write: (key, value) => this.ctx.storage.put(`mymuse:${key}`, value),
				}),
		});

		this.#harness = new PiHarness({
			harness: async ({ storage, context, instrument }) => {
				const models = createModels();
				models.setProvider(this.#ai.provider);
				const sources = await settledSources(this.#mcp, ["gmail", "calendar"]);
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

	async fetch(request: Request): Promise<Response> {
		const runtime = MuseRuntime.attach(
			await this.#harness.pi(),
			this.#config,
			BACKGROUND_CONTEXT,
		);
		return handleRequest(request, runtime, {
			...(this.env.MYMUSE_TOKEN ? { token: this.env.MYMUSE_TOKEN } : {}),
		});
	}
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const object = env.Muse.getByName("owner");
		return object.fetch(request);
	},

	/** The developer schedules; each object wakes for its own motions. */
	async scheduled(controller: ScheduledController, env: Env): Promise<void> {
		const object = env.Muse.getByName("owner");
		await object.fetch(
			new Request("https://muse.invalid/api/motion", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					...(env.MYMUSE_TOKEN ? { authorization: `Bearer ${env.MYMUSE_TOKEN}` } : {}),
				},
				body: JSON.stringify({ motion: controller.cron === "30 14 * * *" ? "dreaming" : "digest" }),
			}),
		);
	},
};
