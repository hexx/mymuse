import type { Context } from "@earendil-works/chord/context";
import {
	defineExtension,
	hook,
	ToolTask,
	type Extension,
	type HookApi,
	type ToolHookCall,
} from "@earendil-works/pi-durable";
import { todayIn, type MuseConfig } from "../config.ts";
import { ApprovalDecision, ControlDoc, DraftsDoc } from "../documents.ts";
import { invitesOthers, isOwnerOnly, requiresApproval } from "../mcp/exposure.ts";

/** How long an Approval question stays open before the parked call gives up. */
export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Every rule that bounds what Muse may do, in one place that runs before every
 * tool call. Tool implementations carry no permission logic, so a tool added
 * from MCP at runtime is governed the moment it exists.
 */
export function policyExtension(config: MuseConfig): Extension {
	return defineExtension({
		name: "muse.policy",
		hooks: [
			hook(ToolTask, {
				beforeTool: async (
					call: ToolHookCall,
					api: HookApi,
					context: Context,
				) => {
					const control = await api.snapshot(ControlDoc, api.conversationId, context);
					if (control?.halted) {
						return { block: `Muse は停止中です（${control.reason ?? "理由なし"}）。POST /halt を解除してください。` };
					}

					// The budget itself is reserved atomically in the tool wrapper; a
					// check here would wrongly block a call that already reserved a slot
					// before it parked for Approval.
					const day = todayIn(config.timezone, api.now());
					if (call.name === "gmail__create_draft") {
						const drafts = await api.snapshot(DraftsDoc, api.conversationId, context);
						if (drafts?.day === day && drafts.count >= config.limits.draftsPerSweep) {
							return {
								block: `下書きの上限（1日 ${config.limits.draftsPerSweep} 件）に達しました。残りは要判断として報告してください。`,
							};
						}
					}

					const gated =
						requiresApproval(call.name) ||
						invitesOthers({ name: call.name, arguments: call.arguments });
					if (!gated) return undefined;
					if (isOwnerOnly({ name: call.name, arguments: call.arguments }, config)) return undefined;

					const key = api.taskId as unknown as string;
					const decision = await api.readSignal(ApprovalDecision, key, context);
					if (decision === undefined) {
						const until = await api.memo(
							"approval.deadline",
							api.now() + APPROVAL_TTL_MS,
							context,
						);
						return { sleep: { signals: [ApprovalDecision.key(key)], until } };
					}
					if (decision.kind === "expired") {
						return { block: "承認待ちのまま期限が切れました。もう一度依頼してください。" };
					}
					return decision.value.allow
						? undefined
						: { block: `承認されませんでした: ${decision.value.note ?? "理由は記録されていません"}` };
				},
			}),
		],
	});
}
