import type { MuseRuntime } from "../../core/runtime.ts";
import type { Motion } from "../../core/motions.ts";
import { nextOccurrence, type MuseConfig } from "../../core/config.ts";

export type Schedule = { motion: Motion; at: string };

/** The developer schedules: two dailies and the nightly Dreaming. */
export function schedulesFrom(config: MuseConfig): Schedule[] {
	return [
		{ motion: "digest", at: config.schedule.digest },
		{ motion: "sweep", at: config.schedule.sweep },
		{ motion: "dreaming", at: config.schedule.dreaming },
	];
}

/**
 * Fires each Motion at its wall-clock time in the Owner's timezone. The timer
 * lives in this process; pi's own sleeps keep their deadlines in storage, so a
 * restart does not lose a scheduled `schedule_followup`.
 */
export class MotionScheduler {
	readonly #runtime: MuseRuntime;
	readonly #schedules: Schedule[];
	readonly #timezone: string;
	#timers: NodeJS.Timeout[] = [];
	#stopped = false;

	constructor(runtime: MuseRuntime, schedules: Schedule[], timezone: string) {
		this.#runtime = runtime;
		this.#schedules = schedules;
		this.#timezone = timezone;
	}

	start(): void {
		for (const schedule of this.#schedules) this.#arm(schedule);
	}

	#arm(schedule: Schedule): void {
		if (this.#stopped) return;
		const at = nextOccurrence(this.#timezone, schedule.at);
		const timer = setTimeout(() => {
			// Drop the fired handle before re-arming, or a long-lived process
			// keeps every historical timer alive.
			this.#timers = this.#timers.filter((handle) => handle !== timer);
			void this.#runtime
				.run(schedule.motion)
				.catch((error) => console.error(`[muse] ${schedule.motion} failed:`, error))
				.finally(() => this.#arm(schedule));
		}, Math.max(0, at - Date.now()));
		timer.unref();
		this.#timers.push(timer);
	}

	stop(): void {
		this.#stopped = true;
		for (const timer of this.#timers) clearTimeout(timer);
		this.#timers = [];
	}
}
