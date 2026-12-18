import {
	LifecycleCapability,
	type LifecycleJobContext,
	type LifecycleJobOutcome,
} from "agents/lifecycle";
import type { PisenRuntime } from "../../core/runtime.ts";

/**
 * The Lifecycle job that wakes the object for the earliest pending follow-up.
 * Lifecycle owns the single physical Durable Object alarm, so this capability
 * never touches `ctx.storage.setAlarm()` directly and coexists with PiHarness
 * (`pi-wake`) and MCPClientManager.
 */
const JOB_ID = "pisen-followup-wake";
const JOB_FN = "fire-followups";
const ERRORS_KEY = "pisen-followups:errors";
const RETRY_MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 15_000;
const RETRY_MAX_MS = 5 * 60_000;
const MAX_ERROR_BACKOFF_MS = 15 * 60_000;
const DUE_RETRY_MS = 60_000;

export class FollowupWake extends LifecycleCapability {
	readonly #getRuntime: () => Promise<PisenRuntime>;

	constructor(getRuntime: () => Promise<PisenRuntime>) {
		super("pisen-followups");
		this.#getRuntime = getRuntime;
	}

	/** Point the one follow-up job at the earliest reservation, or cancel it. */
	async arm(nextAt: number | undefined): Promise<void> {
		await this.lifecycle.ready();
		if (nextAt === undefined) {
			await this.lifecycle.jobs.cancel(JOB_ID);
			return;
		}
		this.lifecycle.storage.kv.delete(ERRORS_KEY);
		await this.lifecycle.jobs.push({
			id: JOB_ID,
			fn: JOB_FN,
			time: Math.max(nextAt, Date.now()),
			singleflight: true,
			retry: {
				maxAttempts: RETRY_MAX_ATTEMPTS,
				baseDelayMs: RETRY_BASE_MS,
				maxDelayMs: RETRY_MAX_MS,
			},
		});
	}

	async onJob(context: LifecycleJobContext): Promise<LifecycleJobOutcome | void> {
		if (context.job.fn !== JOB_FN) return;
		const runtime = await this.#getRuntime();
		const now = Date.now();
		const fired = await runtime.fireDueFollowups(now);
		const nextAt = await runtime.nextFollowupAt();
		if (await runtime.isHalted()) return;
		this.lifecycle.storage.kv.delete(ERRORS_KEY);
		if (nextAt === undefined) return;
		// A past reservation that was not consumed should not hot-loop the alarm.
		if (fired === 0 && nextAt <= now) return { rescheduleAt: now + DUE_RETRY_MS };
		return { rescheduleAt: nextAt };
	}

	onJobError(context: LifecycleJobContext, error: unknown): LifecycleJobOutcome | void {
		if (context.job.fn !== JOB_FN) return;
		const errors = (this.lifecycle.storage.kv.get<number>(ERRORS_KEY) ?? 0) + 1;
		this.lifecycle.storage.kv.put(ERRORS_KEY, errors);
		const delay = Math.min(
			RETRY_BASE_MS * 2 ** Math.max(0, errors - 1),
			MAX_ERROR_BACKOFF_MS,
		);
		// This also covers a wake whose startup failed while settledSources()
		// waited on Google MCP: the job stays due, Lifecycle arms its fallback
		// wake, and this backoff prevents a permanently lost reminder.
		console.error(
			`[pisen] follow-up wake job failed after ${context.attempt} attempt(s); retrying in ${Math.round(delay / 1000)}s`,
			error,
		);
		return { rescheduleAt: Date.now() + delay };
	}
}
