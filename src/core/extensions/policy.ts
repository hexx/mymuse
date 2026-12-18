import type { Context } from "@earendil-works/chord/context";
import {
	defineExtension,
	hook,
	ToolTask,
	type Extension,
	type HookApi,
	type ToolHookCall,
} from "@earendil-works/pi-durable";
import type { PisenConfig } from "../config.ts";
import { ApprovalDecision, ControlDoc } from "../documents.ts";
import { isOwnerOnly, needsApproval } from "../mcp/exposure.ts";
import { emitTrace, type TraceSink } from "../trace.ts";

/** How long an Approval question stays open before the parked call gives up. */
export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Every rule that decides whether a tool may run, in one place that runs before
 * every tool call. Tool implementations carry no permission logic, so a tool
 * added from MCP at runtime is governed the moment it exists. Counters that
 * need an atomic increment (daily budget, drafts per day) are committed by the
 * tool wrappers instead, because a hook cannot write a document.
 */
export function policyExtension(config: PisenConfig, onTrace?: TraceSink): Extension {
	return defineExtension({
		name: "pisen.policy",
		hooks: [
			hook(ToolTask, {
				beforeTool: async (
					call: ToolHookCall,
					api: HookApi,
					context: Context,
				) => {
					const control = await api.snapshot(ControlDoc, api.conversationId, context);
					if (control?.halted) {
						return { block: `Pisen は停止中です（${control.reason ?? "理由なし"}）。POST /halt を解除してください。` };
					}

					const gated = needsApproval({ name: call.name, arguments: call.arguments }, config);
					if (!gated) return undefined;
					if (isOwnerOnly({ name: call.name, arguments: call.arguments }, config)) return undefined;

					const key = api.taskId as unknown as string;
					const decision = await api.readSignal(ApprovalDecision, key, context);
					if (decision === undefined) {
						const requested = await api.memo<boolean>("trace.approval.requested", context);
						if (requested !== true) {
							await api.memo("trace.approval.requested", true, context);
							await emitTrace(onTrace, {
								at: api.now(),
								kind: "approval.requested",
								taskId: String(api.taskId),
								tool: call.name,
								argumentKeys: Object.keys(call.arguments).sort(),
							});
						}
						const until = await api.memo(
							"approval.deadline",
							api.now() + APPROVAL_TTL_MS,
							context,
						);
						return { sleep: { signals: [ApprovalDecision.key(key)], until } };
					}
					const decided = await api.memo<boolean>("trace.approval.decided", context);
					if (decision.kind === "expired") {
						if (decided !== true) {
							await api.memo("trace.approval.decided", true, context);
							await emitTrace(onTrace, {
								at: api.now(),
								kind: "approval.decided",
								taskId: String(api.taskId),
								tool: call.name,
								allow: false,
								hasNote: true,
							});
						}
						return { block: "承認待ちのまま期限が切れました。もう一度依頼してください。" };
					}
					const allow = decision.value.allow;
					const note = decision.value.note;
					if (decided !== true) {
						await api.memo("trace.approval.decided", true, context);
						await emitTrace(onTrace, {
							at: api.now(),
							kind: "approval.decided",
							taskId: String(api.taskId),
							tool: call.name,
							allow,
							hasNote: Boolean(note),
						});
					}
					return allow
						? undefined
						: { block: `承認されませんでした: ${note ?? "理由は記録されていません"}` };
				},
			}),
		],
	});
}
