import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Report } from "@earendil-works/pi-durable";

export type TraceSign = { at: number; kind: string; detail?: Record<string, unknown> };

/**
 * Append-only JSONL trace. The whitepaper's point is that background work leaves
 * no one watching; this file is what Dreaming and evals read afterwards.
 */
export class JsonlTrace {
	readonly #path: string;

	constructor(path: string) {
		this.#path = path;
	}

	async write(sign: TraceSign): Promise<void> {
		await mkdir(dirname(this.#path), { recursive: true });
		await appendFile(this.#path, `${JSON.stringify(sign)}\n`, "utf8");
	}

	/** pi's failure reports, which otherwise only reach a log nobody reads. */
	report(report: Report): void {
		void this.write({
			at: Date.now(),
			kind: "report",
			detail: {
				type: (report as { type?: string }).type,
				kind: (report as { kind?: string }).kind,
				reason: (report as { reason?: string }).reason,
			},
		}).catch(() => undefined);
	}
}
