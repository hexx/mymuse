import type { EntryRecord } from "@earendil-works/pi-durable";

export type TranscriptLine = {
	readonly id: string;
	readonly kind: string;
	readonly role: "owner" | "pisen" | "tool" | "system";
	readonly text: string;
	readonly at?: number;
};

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((block) => {
			if (block && typeof block === "object" && "text" in block) return String((block as { text: unknown }).text);
			if (block && typeof block === "object" && (block as { type?: string }).type === "toolCall") {
				const call = block as { name?: string; arguments?: unknown };
				return `→ ${call.name ?? "tool"}(${JSON.stringify(call.arguments ?? {}).slice(0, 200)})`;
			}
			return "";
		})
		.filter(Boolean)
		.join("\n");
}

/**
 * A transcript as a page a person can read: who said what, and which Motion it
 * belonged to. The raw entries are pi's; this projection is the product's.
 */
export function projectTranscript(entries: readonly EntryRecord[]): TranscriptLine[] {
	const lines: TranscriptLine[] = [];
	for (const entry of entries) {
		const kind = String(entry.kind ?? "unknown");
		const messages = (entry.model ?? []) as Array<{
			role?: string;
			content?: unknown;
			toolName?: string;
			timestamp?: number;
		}>;
		for (const message of messages) {
			if (message.role === "user") {
				lines.push({
					id: String(entry.id),
					kind,
					role: kind.startsWith("app.motion") || kind === "app.followup" || kind === "app.event" ? "system" : "owner",
					text: textOf(message.content),
					...(message.timestamp ? { at: message.timestamp } : {}),
				});
			} else if (message.role === "assistant") {
				const text = textOf(message.content);
				if (text) {
					lines.push({
						id: String(entry.id),
						kind,
						role: "pisen",
						text,
						...(message.timestamp ? { at: message.timestamp } : {}),
					});
				}
			} else if (message.role === "toolResult") {
				lines.push({
					id: String(entry.id),
					kind,
					role: "tool",
					text: `${message.toolName ?? "tool"}: ${textOf(message.content).slice(0, 400)}`,
					...(message.timestamp ? { at: message.timestamp } : {}),
				});
			}
		}
	}
	return lines;
}
