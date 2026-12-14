import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { TraceEvent } from "../../core/trace.ts";

/**
 * Append-only JSONL trace. The whitepaper's point is that background work leaves
 * no one watching; this file is what Dreaming, evals, and the Owner read
 * afterwards. Writes are serialized so concurrent events cannot interleave.
 */
export class JsonlTrace {
	readonly #path: string;
	#queue: Promise<void> = Promise.resolve();

	constructor(path: string) {
		this.#path = path;
	}

	emit(event: TraceEvent): Promise<void> {
		const line = `${JSON.stringify(event)}\n`;
		const write = this.#queue
			.catch(() => undefined)
			.then(async () => {
				await mkdir(dirname(this.#path), { recursive: true });
				await appendFile(this.#path, line, "utf8");
			});
		this.#queue = write;
		return write;
	}

	/** Wait until every queued line has reached the file. */
	flush(): Promise<void> {
		return this.#queue.catch(() => undefined);
	}
}
