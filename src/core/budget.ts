import type { Context } from "@earendil-works/chord/context";
import type { ToolExecutionApi, ToolRegistration } from "@earendil-works/pi-durable";
import { todayIn, type MuseConfig } from "./config.ts";
import { BudgetDoc } from "./documents.ts";

/** Thrown when a tool call would take the day past the Owner's budget. */
export class DailyBudgetExhausted extends Error {
	constructor(limit: number) {
		super(`1日のツール呼び出し上限（${limit}回）に達しました。`);
		this.name = "DailyBudgetExhausted";
	}
}

/**
 * Admits one tool call, atomically: the read, the limit check, and the
 * increment happen inside a single commit, so a model that launches several
 * calls at once cannot pass the limit together. Commits on a Session are
 * serialized, which is what makes this a hard cap rather than a best effort.
 */
export async function reserveToolCall(
	config: MuseConfig,
	api: ToolExecutionApi,
	context: Context,
): Promise<void> {
	await api.commit(async (tx) => {
		const budget = await tx.doc(BudgetDoc, api.conversationId);
		const day = todayIn(config.timezone, api.now());
		if (budget.day !== day) {
			budget.day = day;
			budget.calls = 0;
		}
		if (budget.calls >= config.limits.dailyToolCalls) {
			throw new DailyBudgetExhausted(config.limits.dailyToolCalls);
		}
		budget.calls += 1;
	}, context);
}

/**
 * Charge every tool call to the budget, not only the MCP ones. A parked call
 * reserves once: after a wake `execute()` runs again, and the wake is not a new
 * call.
 */
export function budgeted(tool: ToolRegistration, config: MuseConfig): ToolRegistration {
	return {
		...tool,
		execute: async (args: never, api: ToolExecutionApi, context: Context) => {
			if (!api.wake) await reserveToolCall(config, api, context);
			return tool.execute(args, api, context);
		},
	} as ToolRegistration;
}
