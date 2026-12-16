import type { PisenConfig } from "./config.ts";
import type { InputKind } from "./documents.ts";

export type Motion = "digest" | "sweep" | "briefing" | "dreaming";

export const MOTION_INPUT: Record<Motion, InputKind> = {
	digest: "app.motion.digest",
	sweep: "app.motion.sweep",
	briefing: "app.motion.briefing",
	dreaming: "app.motion.dreaming",
};

/**
 * The Gmail query and the words that make a thread count toward the Goal. Both
 * come from the config so changing `unanswered` changes what the model is told.
 */
function unansweredQuery(config: PisenConfig): string {
	// `newer_than` bounds the search, it is not the age rule: a thread can be
	// unanswered for 24 hours and still be two weeks old. The age test is stated
	// separately, and the model compares each thread's last message time.
	const lookbackDays = Math.max(30, Math.ceil(config.unanswered.ageHours / 24));
	const parts = ["in:inbox", "-from:me", `newer_than:${lookbackDays}d`];
	for (const label of config.unanswered.excludeLabels) parts.push(`-label:${label}`);
	for (const sender of config.unanswered.ignoreSenders) parts.push(`-from:${sender}`);
	return parts.join(" ");
}

export function unansweredRule(config: PisenConfig): string {
	return [
		`未返信スレッド = 受信トレイにあって、最新メッセージが相手からのもので、${config.unanswered.ageHours}時間以上返信がないスレッド。`,
		config.unanswered.excludeLabels.length > 0
			? `ラベル ${config.unanswered.excludeLabels.join(", ")} は数えない。`
			: "",
		config.unanswered.ignoreSenders.length > 0
			? `送信者 ${config.unanswered.ignoreSenders.join(", ")} は数えない。`
			: "",
	]
		.filter(Boolean)
		.join("\n");
}

/** The handles that make a thread too consequential for an unattended Draft. */
export function draftSkipRule(): string {
	return "金額・契約・法的な話・初対面の相手・長いスレッド・感情的な内容";
}

function isoIn(config: PisenConfig, at: number): string {
	return new Intl.DateTimeFormat("sv-SE", {
		timeZone: config.timezone,
		dateStyle: "short",
		timeStyle: "short",
	}).format(new Date(at));
}

/** Every Motion the Owner configured for this local wall-clock time. */
export function motionsAt(config: PisenConfig, at: number = Date.now()): Motion[] {
	const local = new Intl.DateTimeFormat("en-GB", {
		timeZone: config.timezone,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(new Date(at));
	return (["digest", "sweep", "dreaming"] as const).filter(
		(motion) => config.schedule[motion] === local,
	);
}

/**
 * The one thing a Motion is a Motion of: a standing instruction, not a
 * conversation turn. Each is written to be repeatable — running the same Motion
 * tomorrow must not depend on how today's went.
 */
export function motionPrompt(motion: Motion, config: PisenConfig, now: number = Date.now()): string {
	const today = isoIn(config, now);
	switch (motion) {
		case "digest":
			return [
				`朝のダイジェスト（${today}, ${config.timezone}）。`,
				"",
				"1. calendar__list_events で今日の予定を取る（calendarId は primary）。",
				`2. gmail__search_threads で未返信スレッドを探す。query は \`${unansweredQuery(config)}\`。`,
				"3. 今日の予定と、返信すべきスレッドを、オーナーが30秒で読める形にまとめる。",
				"   各スレッドには「誰から」「何を聞かれているか」「Pisen の推奨」を1行ずつ。",
				"4. まとめた本文を send_digest でオーナーに送る。件名は `[Pisen] 今日のダイジェスト`。",
				"",
				"予定がなく返信も要らない日は、その旨を短く送る。空のメールは送らない。",
			].join("\n");

		case "sweep":
			return [
				`夕方のフォローアップ（${today}, ${config.timezone}）。`,
				"",
				`1. 未返信スレッドを探す。query は \`${unansweredQuery(config)}\`。`,
				`2. 返信が要ると判断したものには gmail__create_draft で下書きを作る。1回の実行で最大 ${config.limits.draftsPerSweep} 件。`,
				"   本文は相手との過去のやり取りに合わせ、オーナーの文体を真似る。",
				`3. ${draftSkipRule()} に当たるものは下書きを作らず、「要判断」として理由付きで列挙する。`,
				"4. 結果を send_digest で報告する。件名は `[Pisen] フォローアップ`。",
				"",
				"下書きを作らなかった理由も必ず書く。それが次の学習材料になる。",
			].join("\n");

		case "briefing":
			return [
				`会議前のブリーフィング（${today}, ${config.timezone}）。`,
				"",
				"1. calendar__list_events で、これから30分以内に始まる予定を探す。",
				"2. その予定の参加者と、参加者との直近のメールを gmail__search_threads で調べる。",
				"3. 次を1画面にまとめる: 参加者 / 前回までの結論 / 未決の論点 / 今日決めるべきこと。",
				"4. send_digest で送る。件名は `[Pisen] まもなく: <予定名>`。",
				"",
				"30分以内に会議がなければ、何も送らずに終了する。",
			].join("\n");

		case "dreaming":
			return [
				`夜の振り返り（Dreaming, ${today}）。`,
				"",
				"今日の実行を振り返り、Memory を更新する。",
				"",
				"1. 今日のダイジェストとフォローアップで、オーナーが実際にどう行動したかを確認する。",
				"   自分が作った下書きは gmail__get_draft で読み、オーナーが編集していれば差分を取る。",
				"2. 差分から学べることを、具体的で短い1文にして remember で保存する。",
				"   scope=owner: 文体・長さ・言い回し・優先する相手。",
				"   scope=pisen: 仕事の進め方（このラベルはこう扱う、この種の依頼は下書きしない、など）。",
				"3. read_memory で既存の Memory を確認し、重複するものは保存しない。",
				"   矛盾する内容は update_memory で統合するか、どちらが正しいか決められなければ forget_memory で整理し、オーナーに報告する。",
				"   どちらが正しいか決められず両方を残す場合は、勝手に上書きせずオーナーに報告する。",
				"4. 何も学べない日は、何も保存しない。",
				"",
				"保存した内容は箇条書きで報告する（send_digest は使わない）。",
			].join("\n");
	}
}
