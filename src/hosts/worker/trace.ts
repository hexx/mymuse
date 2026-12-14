import type { TraceEvent } from "../../core/trace.ts";

const PREFIX = "mymuse:trace:";
const KEEP = 200;
const TRIM_EVERY = 50;

/**
 * The Worker host's Trace sink. Every event is printed as one structured JSON
 * line (Workers Logs) and kept in the Durable Object's storage, trimmed to the
 * newest 200 events so the object does not grow without bound.
 */
export class DurableTrace {
	readonly #storage: DurableObjectStorage;
	#seq = 0;
	#writes = 0;

	constructor(storage: DurableObjectStorage) {
		this.#storage = storage;
	}

	async emit(event: TraceEvent): Promise<void> {
		console.log(JSON.stringify({ mymuseTrace: event }));
		const key = `${PREFIX}${String(event.at).padStart(13, "0")}-${String(this.#seq++).padStart(8, "0")}`;
		await this.#storage.put(key, event);
		this.#writes += 1;
		if (this.#writes % TRIM_EVERY !== 0) return;
		const stored = await this.#storage.list({ prefix: PREFIX });
		const keys = [...stored.keys()].sort();
		if (keys.length <= KEEP) return;
		for (const old of keys.slice(0, keys.length - KEEP)) {
			await this.#storage.delete(old);
		}
	}
}
