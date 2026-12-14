import type { TraceEvent } from "../../core/trace.ts";

const PREFIX = "mymuse:trace:";
const COUNT_KEY = "mymuse:trace-meta:writes";
const KEEP = 200;
const TRIM_EVERY = 50;

/**
 * The Worker host's Trace sink. Every event is printed as one structured JSON
 * line (Workers Logs) and kept in the Durable Object's storage, trimmed to the
 * newest 200 events so the object does not grow without bound.
 */
export class DurableTrace {
	readonly #storage: DurableObjectStorage;

	constructor(storage: DurableObjectStorage) {
		this.#storage = storage;
	}

	async emit(event: TraceEvent): Promise<void> {
		// Logs leave the object's storage boundary: drop the free-text error field
		// from the log line while the stored event keeps it for diagnosis.
		const loggable: Record<string, unknown> = { ...(event as Record<string, unknown>) };
		if (typeof loggable.error === "string") {
			loggable.errorChars = loggable.error.length;
			delete loggable.error;
		}
		console.log(JSON.stringify({ mymuseTrace: loggable }));
		// The write counter is durable: an instance evicted before 50 writes
		// must not reset the trim cadence and let the trace grow forever.
		const writes = Number((await this.#storage.get<number>(COUNT_KEY)) ?? 0) + 1;
		await this.#storage.put(COUNT_KEY, writes);
		const key = `${PREFIX}${String(event.at).padStart(13, "0")}-${crypto.randomUUID()}`;
		await this.#storage.put(key, event);
		if (writes % TRIM_EVERY !== 0) return;
		const stored = await this.#storage.list({ prefix: PREFIX });
		const keys = [...stored.keys()].sort();
		if (keys.length <= KEEP) return;
		for (const old of keys.slice(0, keys.length - KEEP)) {
			await this.#storage.delete(old);
		}
	}
}
