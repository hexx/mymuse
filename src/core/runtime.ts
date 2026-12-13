import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Context } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import {
	Harness,
	type Conversation,
	type HarnessSettings,
	type JsonObject,
	type Report,
	type Storage,
	type Submission,
	type Wake,
} from "@earendil-works/pi-durable";
import type { MuseConfig } from "./config.ts";
import {
	ApprovalDecision,
	ControlDoc,
	type InputKind,
} from "./documents.ts";
import type { ToolSource } from "./mcp/contract.ts";
import { requiresApproval } from "./mcp/exposure.ts";
import { createMuseRegistry } from "./registry.ts";
import { MOTION_INPUT, motionPrompt, type Motion } from "./motions.ts";

export type MuseRuntimeOptions = {
	readonly config: MuseConfig;
	readonly models: Models;
	readonly storage: Storage;
	readonly sources: readonly ToolSource[];
	/** Defaults to a context that never cancels. */
	readonly context?: Context;
	readonly onWake?: (wake: Wake) => void;
	readonly onReport?: (report: Report) => void;
	readonly clock?: () => number;
	readonly settings?: HarnessSettings;
	/** Extra extensions for the host, installed after Muse's own. */
	readonly extensions?: readonly import("@earendil-works/pi-durable").Extension[];
};

/** One tool call waiting on the Owner's answer. */
export type PendingApproval = {
	readonly taskId: string;
	readonly tool: string;
	readonly arguments: JsonObject;
};

/**
 * Muse over pi-durable, independent of where it runs. The hosts add storage,
 * a model provider, MCP transports, and HTTP; everything that decides what Muse
 * *is* lives here, so the two hosts cannot drift.
 */
export class MuseRuntime {
	readonly #harness: Harness;
	readonly #config: MuseConfig;
	readonly #context: Context;
	#root: Conversation | undefined;

	private constructor(
		harness: Harness,
		config: MuseConfig,
		context: Context,
	) {
		this.#harness = harness;
		this.#config = config;
		this.#context = context;
	}

	static async open(options: MuseRuntimeOptions): Promise<MuseRuntime> {
		const context = options.context ?? BACKGROUND_CONTEXT;
		const registry = await createMuseRegistry(
			options.config,
			options.sources,
			options.extensions ?? [],
		);

		const harness = await Harness.open(
			options.storage,
			{
				models: options.models,
				registry,
				...(options.onWake ? { onWake: options.onWake } : {}),
				...(options.onReport ? { onReport: options.onReport } : {}),
				...(options.clock ? { now: options.clock } : {}),
				...(options.settings ? { settings: options.settings } : {}),
			},
			context,
		);
		return new MuseRuntime(harness, options.config, context);
	}

	/** Wrap a Harness that someone else opened, such as `PiHarness` on a Durable Object. */
	static attach(harness: Harness, config: MuseConfig, context: Context): MuseRuntime {
		return new MuseRuntime(harness, config, context);
	}

	get harness(): Harness {
		return this.#harness;
	}

	get config(): MuseConfig {
		return this.#config;
	}

	get context(): Context {
		return this.#context;
	}

	/** The root conversation, created with Muse's model and instructions on first use. */
	async root(): Promise<Conversation> {
		if (this.#root) return this.#root;
		this.#root = await this.#harness.root(this.#context, {
			agent: {
				model: {
					provider: this.#config.model.provider,
					modelId: this.#config.model.id,
				},
				thinkingLevel: this.#config.model.thinkingLevel,
			},
		});
		return this.#root;
	}

	/** Hand Muse an instruction from the Owner. Queues behind a running job unless it is a Steer. */
	async say(text: string, options: { steer?: boolean } = {}): Promise<Submission> {
		const root = await this.root();
		return root.submit(
			{
				type: "input",
				content: text,
				...(options.steer ? { whenBusy: "steer" as const } : {}),
				entry: { kind: "app.human.steer", data: {} },
			},
			this.#context,
		);
	}

	/** Start a Motion. The prompt is fixed, so the same Motion means the same thing every day. */
	async run(motion: Motion): Promise<Submission> {
		const root = await this.root();
		return root.submit(
			{
				type: "input",
				content: motionPrompt(motion, this.#config),
				entry: { kind: MOTION_INPUT[motion], data: { motion } },
			},
			this.#context,
		);
	}

	/** Answer a parked approval gate. `taskId` is the tool task the dashboard showed. */
	async approve(taskId: string, allow: boolean, note?: string): Promise<string> {
		// Task ids are numbers inside pi and strings on the wire.
		const id = (/^\d+$/.test(taskId) ? Number(taskId) : taskId) as never;
		return this.#harness.signal(
			id,
			ApprovalDecision,
			taskId,
			{ allow, ...(note ? { note } : {}) },
			this.#context,
		);
	}

	/** Tool calls parked on an Approval, with the call they are about. */
	async pending(): Promise<PendingApproval[]> {
		const inspection = await this.#harness.inspect(this.#context);
		const parked = inspection.tasks.filter(
			(task) => task.record.kind === "pi.tool" && task.state.kind === "sleeping",
		);
		if (parked.length === 0) return [];
		const root = await this.root();
		// Newest first: a parked call is live work, so its assistant entry is recent.
		const page = await root.entries({ order: "descending" }, 400, undefined, this.#context);
		const entries = new Map(page.items.map((item) => [String(item.id), item]));
		const pending: PendingApproval[] = [];
		for (const task of parked) {
			const input = task.record.input as
				| { kind: "model"; assistant: string; callId: string }
				| { kind: "nested"; call: { name: string; arguments: JsonObject } };
			if (input.kind === "nested") {
				if (!requiresApproval(input.call.name)) continue;
				pending.push({
					taskId: String(task.record.id),
					tool: input.call.name,
					arguments: input.call.arguments,
				});
				continue;
			}
			const entry = entries.get(String(input.assistant));
			const blocks = (entry?.model ?? []).flatMap((message) =>
				message.role === "assistant" ? message.content : [],
			);
			const call = blocks.find(
				(block) => block.type === "toolCall" && block.id === input.callId,
			);
			if (call && call.type === "toolCall" && requiresApproval(call.name)) {
				pending.push({
					taskId: String(task.record.id),
					tool: call.name,
					arguments: call.arguments as unknown as JsonObject,
				});
			}
		}
		return pending;
	}

	/** Stop every tool call before it runs. Takes effect on the next call; running work is not interrupted. */
	async halt(reason?: string): Promise<void> {
		const root = await this.root();
		await root.commit(async (tx) => {
			const control = await tx.doc(ControlDoc, root.id);
			control.halted = true;
			control.reason = reason ?? null;
			control.since = Date.now();
		}, this.#context);
	}

	async unhalt(): Promise<void> {
		const root = await this.root();
		await root.commit(async (tx) => {
			const control = await tx.doc(ControlDoc, root.id);
			control.halted = false;
			control.reason = null;
			control.since = null;
		}, this.#context);
	}

	async status(): Promise<{ halted: boolean; reason: string | null; busy: boolean; pending: number }> {
		const root = await this.root();
		const control = await this.#harness.snapshot(ControlDoc, root.id, this.#context);
		const pending = await this.pending();
		return {
			halted: control?.halted ?? false,
			reason: control?.reason ?? null,
			busy: (await this.#harness.inspect(this.#context)).tasks.some(
				(task) => task.state.kind === "running",
			),
			pending: pending.length,
		};
	}

	/** The newest `limit` entries of the active transcript, oldest first. */
	async transcript(limit = 100) {
		const root = await this.root();
		const page = await root.entries(
			{ order: "descending" },
			limit,
			undefined,
			this.#context,
		);
		return [...page.items].reverse();
	}

	async usage() {
		return this.#harness.usage(this.#context);
	}

	/** Continue whatever the last process left unfinished. A host calls this after opening. */
	resume(): void {
		this.#harness.resume();
	}

	async close(): Promise<void> {
		await this.#harness.close(this.#context);
	}
}

export type { Motion, InputKind };
