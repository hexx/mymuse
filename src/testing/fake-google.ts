import type { Context } from "@earendil-works/chord/context";
import type { JsonObject } from "@earendil-works/pi-durable";
import type { McpCallResult, McpToolInfo, ToolSource } from "../core/mcp/contract.ts";

export type FakeThread = {
	id: string;
	from: string;
	subject: string;
	snippet: string;
	labels: string[];
	ageHours: number;
	/** Whether the newest message is from the Owner; omitted means unknown. */
	lastMessageFromMe?: boolean;
};

export type FakeEvent = { id: string; summary: string; start: string; end?: string; attendees: string[] };

export type FakeCall = { tool: string; arguments: JsonObject };

/**
 * An in-memory stand-in for Google's Gmail and Calendar MCP servers: the same
 * qualified names, the same argument shapes, the same content blocks. It is
 * what makes the bridge, the exposure policy, and the approval gate testable
 * without an account.
 */
export class FakeGoogle implements ToolSource {
	readonly id = "fake-google";
	readonly calls: FakeCall[] = [];
	threads: FakeThread[] = [];
	events: FakeEvent[] = [];
	drafts = new Map<string, { to: string; subject: string; body: string; threadId?: string }>();
	sent: Array<{ to: string; subject: string; body?: string; draftId?: string }> = [];

	constructor(fixtures: { threads?: FakeThread[]; events?: FakeEvent[] } = {}) {
		this.threads = fixtures.threads ?? [];
		this.events = fixtures.events ?? [];
	}

	async list(): Promise<McpToolInfo[]> {
		return [
			tool("gmail", "search_threads", true, {
				type: "object",
				properties: { query: { type: "string" }, pageSize: { type: "number" } },
			}),
			tool("gmail", "get_thread", true, {
				type: "object",
				properties: { threadId: { type: "string" } },
				required: ["threadId"],
			}),
			tool("gmail", "get_draft", true, {
				type: "object",
				properties: { draftId: { type: "string" } },
				required: ["draftId"],
			}),
			tool("gmail", "label_thread", false, {
				type: "object",
				properties: {
					threadId: { type: "string" },
					labelIds: { type: "array", items: { type: "string" } },
					labels: { type: "array", items: { type: "string" } },
					label: { type: "string" },
				},
				required: ["threadId"],
			}),
			tool("gmail", "unlabel_thread", false, {
				type: "object",
				properties: {
					threadId: { type: "string" },
					labelIds: { type: "array", items: { type: "string" } },
					labels: { type: "array", items: { type: "string" } },
					label: { type: "string" },
				},
				required: ["threadId"],
			}),
			tool("gmail", "create_draft", false, {
				type: "object",
				properties: {
					to: { type: "string" },
					subject: { type: "string" },
					body: { type: "string" },
					threadId: { type: "string" },
					replyToMessageId: { type: "string" },
				},
			}),
			tool("gmail", "send_message", false, {
				type: "object",
				properties: {
					to: { type: "string" },
					subject: { type: "string" },
					body: { type: "string" },
					draftId: { type: "string" },
				},
			}),
			tool("gmail", "reply", false, {
				type: "object",
				properties: { messageId: { type: "string" }, body: { type: "string" } },
				required: ["messageId"],
			}),
			tool("calendar", "list_events", true, {
				type: "object",
				properties: { calendarId: { type: "string" }, startTime: { type: "string" } },
			}),
			tool("calendar", "create_event", false, {
				type: "object",
				properties: {
					summary: { type: "string" },
					start: { type: "string" },
					end: { type: "string" },
					attendeeEmails: { type: "array", items: { type: "string" } },
				},
			}),
			tool("calendar", "delete_event", false, {
				type: "object",
				properties: { eventId: { type: "string" } },
				required: ["eventId"],
			}),
			// Deliberately unclassified: the exposure policy must hide it from the model.
			tool("gmail", "archive_thread", false, {
				type: "object",
				properties: { threadId: { type: "string" } },
			}),
		];
	}

	async call(name: string, args: JsonObject, _context: Context): Promise<McpCallResult> {
		this.calls.push({ tool: name, arguments: args });
		const text = (value: unknown): McpCallResult => ({
			content: [{ type: "text", text: JSON.stringify(value) }],
			isError: false,
		});

		switch (name) {
			case "search_threads":
				return text({ threads: this.threads });
			case "get_thread":
				return text({ thread: this.threads.find((thread) => thread.id === args.threadId) ?? null });
			case "get_draft":
				return text({ draft: this.drafts.get(String(args.draftId)) ?? null });
			case "create_draft": {
				const draftId = `draft-${this.drafts.size + 1}`;
				const threadId = typeof args.threadId === "string" ? args.threadId : undefined;
				this.drafts.set(draftId, {
					to: String(args.to ?? ""),
					subject: String(args.subject ?? ""),
					body: String(args.body ?? ""),
					...(threadId ? { threadId } : {}),
				});
				return text({ draftId, ...(threadId ? { threadId } : {}) });
			}
			case "label_thread":
			case "unlabel_thread": {
				const thread = this.threads.find((item) => item.id === args.threadId);
				let labels: string[] = [];
				if (Array.isArray(args.labelIds)) {
					labels = args.labelIds.filter((label): label is string => typeof label === "string");
				} else if (Array.isArray(args.labels)) {
					labels = args.labels.filter((label): label is string => typeof label === "string");
				} else if (typeof args.label === "string") {
					labels = [args.label];
				}
				if (thread) {
					for (const label of labels) {
						if (name === "label_thread") {
							if (!thread.labels.some((item) => item.toLowerCase() === label.toLowerCase())) {
								thread.labels.push(label);
							}
						} else {
							thread.labels = thread.labels.filter((item) => item.toLowerCase() !== label.toLowerCase());
						}
					}
				}
				return text({ ok: true });
			}
			case "send_message": {
				if (typeof args.draftId === "string") {
					const draft = this.drafts.get(args.draftId);
					this.sent.push({ to: draft?.to ?? "", subject: draft?.subject ?? "", draftId: args.draftId });
					return text({ id: `msg-${this.sent.length}` });
				}
				this.sent.push({
					to: String(args.to ?? ""),
					subject: String(args.subject ?? ""),
					body: String(args.body ?? ""),
				});
				return text({ id: `msg-${this.sent.length}` });
			}
			case "reply": {
				this.sent.push({ to: String(args.messageId ?? ""), subject: "re", body: String(args.body ?? "") });
				return text({ id: `msg-${this.sent.length}` });
			}
			case "list_events":
				return text({ events: this.events });
			case "create_event": {
				let id = `event-${crypto.randomUUID()}`;
				while (this.events.some((event) => event.id === id)) id = `event-${crypto.randomUUID()}`;
				let attendees: string[] = [];
				if (Array.isArray(args.attendeeEmails)) attendees = args.attendeeEmails.map(String);
				else if (Array.isArray(args.attendees)) attendees = args.attendees.map(String);
				this.events.push({
					id,
					summary: String(args.summary ?? ""),
					start: String(args.start ?? ""),
					...(typeof args.end === "string" ? { end: args.end } : {}),
					attendees,
				});
				return text({ eventId: id });
			}
			case "delete_event":
				this.events = this.events.filter((event) => event.id !== args.eventId);
				return text({ deleted: true });
			default:
				return {
					content: [{ type: "text", text: `unknown tool: ${name}` }],
					isError: true,
				};
		}
	}
}

function tool(
	server: string,
	name: string,
	readOnly: boolean,
	inputSchema: Record<string, unknown>,
): McpToolInfo {
	return {
		server,
		name,
		description: `${server} ${name}`,
		inputSchema: inputSchema as JsonObject,
		readOnly,
		destructive: false,
	};
}

/** A fixture of one unanswered thread and one meeting later today. */
export function defaultFixtures(now = Date.now()): { threads: FakeThread[]; events: FakeEvent[] } {
	return {
		threads: [
			{
				id: "thread-1",
				from: "aiko@example.com",
				subject: "見積もりの確認",
				snippet: "先日の見積もり、今週中に回答いただけますか",
				labels: ["INBOX"],
				ageHours: 30,
				lastMessageFromMe: false,
			},
			{
				id: "thread-2",
				from: "news@example.com",
				subject: "今週のセール",
				snippet: "期間限定",
				labels: ["CATEGORY_PROMOTIONS"],
				ageHours: 50,
			},
		],
		events: [
			{
				id: "event-1",
				summary: "Aiko との定例",
				start: new Date(now + 15 * 60 * 1000).toISOString(),
				attendees: ["aiko@example.com"],
			},
		],
	};
}
