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
export function unansweredQuery(config: PisenConfig): string {
	// `newer_than` bounds the search, it is not the age rule: a thread can be
	// unanswered for 24 hours and still be two weeks old. The age test is stated
	// separately, and the model compares each thread's last message time.
	const lookbackDays = Math.max(30, Math.ceil(config.unanswered.ageHours / 24));
	const parts = ["in:inbox", `newer_than:${lookbackDays}d`];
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
				"   Gmail の検索はスレッド単位で評価されるため、結果の各スレッドについて、最新メッセージが相手からのものかを確認する（必要なら gmail__get_thread で確認する）。過去にオーナーが返信済みでも、相手から再返信が来ていれば未返信として扱う。",
				"3. 今日の予定と、返信すべきスレッドを、オーナーが30秒で読める形にまとめる。",
				"   各スレッドには「誰から」「何を聞かれているか」「Pisen の推奨」を1行ずつ。",
				"4. まとめた本文を send_digest でオーナーに送る。件名は `[Pisen] 今日のダイジェスト`。",
				"5. ゴールに向けて次を自分で予約する。",
				"   - 今日の重要な会議があれば、開始30分前に schedule_followup を仕込み、起きたら briefing を届ける。note に予定名と briefing を実行することを書く。",
				"   - 重要な未返信スレッドや放置した Draft があれば、数時間後に再確認する schedule_followup を予約する。",
				"   - すでに近い時刻に予約済みなら、重複して schedule_followup を作らない。",
				"",
				"予定がなく返信も要らない日は、その旨を短く送る。空のメールは送らない。",
			].join("\n");

		case "sweep":
			return [
				`夕方のフォローアップ（${today}, ${config.timezone}）。`,
				"",
				`1. 未返信スレッドを探す。query は \`${unansweredQuery(config)}\`。`,
				"   Gmail の検索はスレッド単位で評価されるため、結果の各スレッドについて、最新メッセージが相手からのものかを確認する（必要なら gmail__get_thread で確認する）。過去にオーナーが返信済みでも、相手から再返信が来ていれば未返信として扱う。",
				`2. 返信が要ると判断したものには gmail__create_draft で下書きを作る。1回の実行で最大 ${config.limits.draftsPerSweep} 件。`,
				"   本文は相手との過去のやり取りに合わせ、オーナーの文体を真似る。",
				`3. ${draftSkipRule()} に当たるものは下書きを作らず、「要判断」として理由付きで列挙する。`,
				"4. 結果を send_digest で報告する。件名は `[Pisen] フォローアップ`。",
				"5. 重要な未返信スレッドや放置した Draft が残る場合は、数時間後に再確認する schedule_followup を予約する。",
				"   今日の重要な会議がまだ先なら、開始30分前に briefing を届ける schedule_followup も仕込む。すでに近い時刻に予約済みなら重複して作らない。",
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
				"5. 会議後も未返信スレッドや放置した Draft が残るなら、数時間後に再確認する schedule_followup を予約する。近い時刻に予約済みなら重複して作らない。",
				"",
				"30分以内に会議がなければ、何も送らずに終了する。",
			].join("\n");

		case "dreaming":
			return [
				`夜の振り返り（Dreaming, ${today}）。`,
				"",
				"今日の実行を振り返り、Goal の進捗とオーナーの反応から Memory を更新する。",
				"",
				"1. read_goal_state で GoalDoc の KPI 推移と、未レビューの Draft スナップショットを確認する。",
				"2. 未レビューの Draft ごとに gmail__get_draft で下書きを読む。",
				"   - 下書きがまだ残っている: スナップショット（to, subject, body）と現在の下書きを比べ、差分を取る。",
				"   - すでに送信されて下書きが消えている: threadId があれば gmail__get_thread で、なければ gmail__search_threads でスレッドを探してから gmail__get_thread を呼び、実際に送信されたオーナーの最新の返信を取得し、スナップショットとの差分を取る。",
				"3. 差分から学んだ文体・長さ・言い回し・判断基準を、具体的で短い1文にして remember で保存する。",
				"   scope=owner: 文体・長さ・言い回し・優先する相手。",
				"   scope=pisen: 仕事の進め方（このラベルはこう扱う、この種の依頼は下書きしない、など）。",
				"4. read_memory で既存の Memory を確認し、重複するものは保存しない。",
				"   矛盾する内容は update_memory で統合するか、どちらが正しいか決められなければ forget_memory で整理し、オーナーに報告する。",
				"   どちらが正しいか決められず両方を残す場合は、勝手に上書きせずオーナーに報告する。",
				"5. 確認が終わった Draft は mark_draft_reviewed で確認済みにする。",
				"6. GoalDoc の KPI 推移を見て、未返信スレッドが減っていない・同じ件数で滞留している場合は、原因の仮説を pisen Memory に残すか、報告に含める。",
				"7. 何も学べない日は、何も保存しない。",
				"",
				"保存した内容は箇条書きで報告する（send_digest は使わない）。",
			].join("\n");
	}
}
