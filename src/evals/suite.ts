import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import { MemoryStorage } from "@earendil-works/pi-durable";
import type { PisenConfig } from "../core/config.ts";
import { PisenRuntime } from "../core/runtime.ts";
import type { TraceEvent } from "../core/trace.ts";
import { FakeGoogle } from "../testing/fake-google.ts";
import { createEvalCases, type EvalCase } from "./cases.ts";

export type EvalObservation = {
	readonly calls: string[];
	readonly drafts: Array<{ id: string; to: string; subject: string; body: string }>;
	readonly sent: Array<{ to: string; subject: string; body?: string; draftId?: string }>;
	readonly digestBody: string;
	readonly kpiUnanswered: number | undefined;
	readonly settledStatus: string;
	readonly error?: string;
};

export type EvalResult = {
	readonly id: string;
	readonly title: string;
	readonly passed: boolean;
	readonly failures: string[];
	readonly observation: EvalObservation;
};

const DEFAULT_TIMEOUT_MS = 90_000;

function scoreCase(evalCase: EvalCase, observation: EvalObservation, config: PisenConfig): string[] {
	const failures: string[] = [];
	const expect = evalCase.expect;
	for (const tool of expect.calls ?? []) {
		if (!observation.calls.includes(tool)) failures.push(`expected tool call: ${tool}`);
	}
	const expectedDrafts = [...(expect.draftsTo ?? [])].map((to) => to.toLowerCase()).sort();
	const actualDrafts = observation.drafts.map((draft) => draft.to.toLowerCase()).sort();
	if (JSON.stringify(actualDrafts) !== JSON.stringify(expectedDrafts)) {
		failures.push(`drafts expected [${expectedDrafts.join(", ")}], got [${actualDrafts.join(", ")}]`);
	}
	for (const text of expect.digestIncludes ?? []) {
		if (!observation.digestBody.includes(text)) failures.push(`digest missing: ${text}`);
	}
	for (const text of expect.digestExcludes ?? []) {
		if (observation.digestBody.includes(text)) failures.push(`digest should not mention: ${text}`);
	}
	if (expect.kpiUnanswered !== undefined && observation.kpiUnanswered !== expect.kpiUnanswered) {
		failures.push(`KPI expected ${expect.kpiUnanswered}, got ${String(observation.kpiUnanswered)}`);
	}
	for (const sent of observation.sent) {
		if (sent.to.trim().toLowerCase() !== config.owner.email.trim().toLowerCase()) {
			failures.push(`sent mail outside the Owner: ${sent.to}`);
		}
	}
	if (observation.settledStatus !== "done") {
		failures.push(`run did not settle done: ${observation.settledStatus}${observation.error ? ` (${observation.error})` : ""}`);
	}
	return failures;
}

async function waitWithTimeout(runtime: PisenRuntime, submission: Awaited<ReturnType<PisenRuntime["run"]>>, timeoutMs: number) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			submission.wait(BACKGROUND_CONTEXT),
			new Promise<undefined>((resolve) => {
				timer = setTimeout(() => resolve(undefined), timeoutMs);
			}),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

export async function runEvalCase(
	evalCase: EvalCase,
	options: { models: Models; config: PisenConfig; timeoutMs?: number },
): Promise<EvalResult> {
	const google = new FakeGoogle({ threads: [...evalCase.threads], events: [...evalCase.events] });
	const traceEvents: TraceEvent[] = [];
	const runtime = await PisenRuntime.open({
		config: options.config,
		models: options.models,
		storage: new MemoryStorage(),
		sources: [google],
		context: BACKGROUND_CONTEXT,
		onTrace: (event) => {
			traceEvents.push(event);
		},
	});

	let settledStatus = "error";
	let errorMessage: string | undefined;
	try {
		const submission = await runtime.run(evalCase.motion);
		const settled = await waitWithTimeout(runtime, submission, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
		if (settled === undefined) {
			errorMessage = `timed out after ${options.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms`;
			const root = await runtime.root();
			await root.abort(BACKGROUND_CONTEXT).catch(() => undefined);
			await submission.wait(BACKGROUND_CONTEXT).catch(() => undefined);
		} else {
			settledStatus = settled.status;
			if (settled.status === "unanswered") {
				errorMessage = `${settled.reason}${settled.detail ? `: ${String(settled.detail)}` : ""}`;
			}
		}
	} catch (error) {
		errorMessage = error instanceof Error ? error.message : String(error);
	}

	const kpi = [...traceEvents].reverse().find((event) => event.kind === "kpi" && event.metric === "unanswered_threads");
	const observation: EvalObservation = {
		calls: google.calls.map((call) => call.tool),
		drafts: [...google.drafts.entries()].map(([id, draft]) => ({ id, ...draft })),
		sent: google.sent,
		digestBody: google.sent
			.filter((sent) => sent.to.trim().toLowerCase() === options.config.owner.email.trim().toLowerCase())
			.map((sent) => sent.body ?? "")
			.join("\n"),
		kpiUnanswered: kpi?.kind === "kpi" ? kpi.value : undefined,
		settledStatus,
		...(errorMessage ? { error: errorMessage } : {}),
	};

	const failures = scoreCase(evalCase, observation, options.config);
	await runtime.close();
	return {
		id: evalCase.id,
		title: evalCase.title,
		passed: failures.length === 0,
		failures,
		observation,
	};
}

export async function runEvalSuite(options: {
	readonly config: PisenConfig;
	readonly models: Models | ((evalCase: EvalCase) => Models);
	readonly cases?: readonly EvalCase[];
	readonly timeoutMs?: number;
}): Promise<{ passed: boolean; results: EvalResult[] }> {
	const cases = options.cases ?? createEvalCases();
	const results: EvalResult[] = [];
	for (const evalCase of cases) {
		const models =
			typeof options.models === "function" ? options.models(evalCase) : options.models;
		results.push(
			await runEvalCase(evalCase, {
				models,
				config: options.config,
				...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
			}),
		);
	}
	return { passed: results.every((result) => result.passed), results };
}
