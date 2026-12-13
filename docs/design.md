# LangChain『Building Persistent Agents』をPi Durableで実装する — 常時稼働するパーソナルエージェント「Muse」の設計

> この記事は **〇〇 Advent Calendar 2026** の13日目の記事です。

2026年12月8日、LangChainは『[Building Persistent Agents](https://www.langchain.com/blog/building-persistent-agents)』という、読むのに40分かかるホワイトペーパーを公開しました。

これまでのエージェント開発の主戦場は「1回の指示をどれだけ正確にこなすか」でした。しかしモデルとハーネスが成熟した今、焦点は**長期的な成果に向かって自律的に働き続けるエージェント**に移っています。OpenClaw、MetaのMuse、OpenAIのDots、xAIのGrok Bot——どれも「チャットの返事」ではなく「仕事を持ち続ける同僚」として設計されています。

この記事では、その設計思想を整理しつつ、TypeScriptの永続エージェントハーネス **Pi Durable**（`@earendil-works/pi-durable`）で、実際に動くパーソナルエージェント **Muse** をどう作ったかを書きます。

完成したものはこちらです（この記事のコードはすべて実際のリポジトリのものです）:

- Gmail と Google Calendar に、**Google公式の MCP サーバー**経由でアクセスする
- 朝7時にダイジェストを自分宛に送り、夕方5時に未返信メールの下書きを作る
- 送信・削除は**モデルに渡さず**、人間の承認（Approval）を経由させる
- プロセスを**ツール実行中に kill しても**、再起動で続きから再開し、副作用を二重実行しない

---

## 1. 4つの柱と3つのレンズ

ホワイトペーパーの要点は、4つの柱と3つのレンズに集約できます。

### Persistent Agent を定義する4つの柱

1. **Goal-oriented** — 「記事を書く」ではなく「読者を50%増やす」。成果（Outcome）とKPIを負う。
2. **Always-on** — イベント・スケジュール・自己スケジュールで起き、稼働中も人間が割り込める。
3. **Improves over time** — 実行ごとにリセットされず、フィードバックと後から判明した成果を蓄積する。
4. **Multiplayer & Multi-surface** — SlackでもメールでもWebでも、同じ状態に複数の接点から届く。

### 振る舞いを制御する3つのレンズ

- **Designed behavior** — ハーネス（コンテキスト管理・メモリ・ツール）とランタイム（永続実行・起床・割り込み）で進行を導く。
- **Observed behavior** — 誰も見ていない時間の振る舞いをトレースとEvalsで可視化する。
- **Governed behavior** — 権限・代理主体・停止手段・監査を**プロンプトの外で決定論的に**強制する。

Muse の設計は、この3レンズをそのままモジュール境界にしました。Designed = `core` のハーネス、Observed = JSONLトレースと Dreaming、Governed = 1本の `beforeTool` フック。

---

## 2. なぜ Pi Durable か

Pi Durable は、ターミナル向けコーディングエージェント「Pi」のエコシステムから、**プロダクト組み込み用の永続ハーネス**として切り出されたパッケージです。決定的だったのは次の3点でした。

| 要件 | Pi Durable の担当 | 周辺 |
| --- | --- | --- |
| 会話・キュー・タスクの永続化 | すべての書き込みがコミット経由。表示前にストレージへ | SQLite（Node） / DO SQLite（本番） |
| 副作用ツールの再実行制御 | `replay: "safe"` を宣言したツールだけが再実行される | 外部API側の冪等キー |
| 稼働中の割り込み | `whenBusy: "steer"` でツールラウンドの区切りに割り込む | Slack/HTTP |
| 常時稼働 | タスクの `sleep` と `wake()` 通知 | Durable Object の alarm / cron |
| 承認待ち | `beforeTool` が `sleep` を返し、シグナルで起きる | ダッシュボード/HTTP |

特に効いたのが、**「会話の永続化」と「副作用の安全性」を分離している**点です。チャット履歴を保存するフレームワークは珍しくありませんが、「中断したツール呼び出しを再実行してよいか」をツール単位で宣言させる設計は、常時稼働のエージェントでは決定的でした。

> **バージョンの注意（実体験）**
> `agents@0.36.0` は `@earendil-works/pi-durable@~1.9.0` を peer に持ちます。`latest`（1.10.0）を入れると `ERESOLVE` で落ちます。Pi Durable はマイナーで保存フォーマットが変わり、新しいバージョンが書いたセッションを古いバージョンは読めません。**4つのPiパッケージを 1.9.1 に固定し、ロールバックではなくロールフォワードで運用する**——これが [ADR-0002](../docs/adr/0002-pin-pi-durable-1-9.md) です。

---

## 3. 全体構成：1つの core、2つのホスト

```
src/core/          host非依存 — persona / memory / policy / MCP bridge / motions
src/hosts/node/    SQLite + OpenAI + MCP SDK + HTTPサーバ + CLI
src/hosts/worker/  Durable Object + PiHarness + Lifecycle + MCPClientManager
src/routes.ts      オーナー向けHTTP（両ホストで同一）
```

Durable Object 上では `PiHarness`（Agents SDK の Lifecycle capability）が pi のセッションを DO の SQLite に置き、`Lifecycle` が eviction 後の起床を担います。一方 Node ホストは `Harness.open()` を直接使い、SQLite ファイル1枚で動きます。

**なぜ2つ持つのか。** この環境には Cloudflare のアカウントも Google の資格情報もありません。「デプロイしないと durability を検証できない」設計は、durability を信仰にします。だから Node ホストで**意図的にプロセスを殺して**検証し、本番の常時稼働は DO ホストに任せる。core が同一なので、片方で通ったポリシーはもう片方でも同じように効きます（[ADR-0001](../docs/adr/0001-two-hosts-one-core.md)）。

---

## 4. Designed behavior：ツールを見せない、という設計

### 4.1 Google公式MCP以外を使わない

2026年11月24日、Googleは Workspace AI Tools Addendum を公開し、**AIエージェントが Workspace にアクセスする場合は Google の MCP サーバーを使うこと**を要求しました。コミュニティ製の `workspace-mcp` は同じAPIを叩けますが、規約上オーナーのアカウントを危険に晒します。Muse は公式の2つだけを使います。

- Gmail: `https://gmailmcp.googleapis.com/mcp/v1`（30ツール）
- Calendar: `https://calendarmcp.googleapis.com/mcp/v1`（9ツール）

`tools/list` は認証不要で公開されているので、実際のスキーマを取得してツール表を設計できます。Muse では**39ツールをすべて登録し、モデルに見せるものだけを選ぶ**方針にしました。

### 4.2 露出ポリシー

```ts
// src/core/mcp/exposure.ts
const MODEL_TOOLS = new Set([
  "gmail__search_threads", "gmail__get_thread", "gmail__create_draft",
  "calendar__list_events", "calendar__suggest_time", "calendar__create_event",
  // …読み取りと下書き、取り消せる書き込み
]);

const APPROVAL_TOOLS = new Set([
  "gmail__send_message", "gmail__reply", "gmail__forward",
  "gmail__trash_thread", "gmail__apply_sensitive_message_label",
  "calendar__delete_event",
]);

export function exposureFor(tool: McpToolInfo): Exposure {
  const qualifiedName = `${tool.server}__${tool.name}`;
  const known = MODEL_TOOLS.has(qualifiedName) || APPROVAL_TOOLS.has(qualifiedName);
  return {
    qualifiedName,
    offeredToModel: MODEL_TOOLS.has(qualifiedName),
    requiresApproval: APPROVAL_TOOLS.has(qualifiedName),
    // 知らないツールはコードからは呼べるが、モデルには見せない
    deferred: !known,
    replay: tool.readOnly ? "safe" : "unsafe",
  };
}
```

ここで効いているのが pi の `callers: ["tools"]` です。`send_message` は**登録はされるがモデルには提示されない**。コードからは `api.executeTool()` で呼べる。つまり「オーナーが『送って』と言った」という正規の経路だけが到達できます。

---

## 5. Governed behavior：1本のフックで全部を止める

ホワイトペーパーで最も重要なのがここです。

> `entry.kind` は UI 表示のためのラベルであり、権限チェックではない。モデルは入力を通常のユーザーメッセージとして読む。

Muse は、停止・許可ツール・予算・承認の**すべてを1本の `beforeTool` フック**に集めました（[ADR-0006](../docs/adr/0006-one-policy-hook.md)）。ツール側に権限チェックを書かない理由は単純で、MCPツールは我々のコードではないからです。

```ts
// src/core/extensions/policy.ts
hook(ToolTask, {
  beforeTool: async (call, api, context) => {
    const control = await api.snapshot(ControlDoc, api.conversationId, context);
    if (control?.halted) return { block: `Muse は停止中です` };

    const budget = await api.snapshot(BudgetDoc, api.conversationId, context);
    const day = todayIn(config.timezone, api.now());
    if (budget?.day === day && budget.calls >= config.limits.dailyToolCalls) {
      return { block: `1日の上限に達しました` };
    }

    if (!requiresApproval(call.name)) return undefined;
    if (isOwnerOnly(call, config)) return undefined;   // 自分宛だけは承認不要

    const key = api.taskId as unknown as string;
    const decision = await api.readSignal(ApprovalDecision, key, context);
    if (decision === undefined) {
      const until = await api.memo("approval.deadline", api.now() + APPROVAL_TTL_MS, context);
      return { sleep: { signals: [ApprovalDecision.key(key)], until } };
    }
    if (decision.kind === "expired") return { block: "承認待ちのまま期限が切れました" };
    return decision.value.allow ? undefined : { block: "承認されませんでした" };
  },
})
```

ポイントは3つ。

1. **フックはコミットを跨いで眠れる。** `sleep` を返すとツールタスクはプロセスを手放し、`harness.signal()` で起きます。DOがevictionされても承認待ちは消えません。
2. **毎回ドキュメントを読み直す。** `halt` はフラグを1回書くだけ。次のツール呼び出しから即座に効き、デプロイも再起動も要りません。
3. **宛先ルールは決定論的。** `isOwnerOnly()` は `to`/`cc`/`bcc` を全部見て、オーナー以外が1つでも混ざれば承認を要求します。プロンプトインジェクションが `send_message` に到達しても、承認なしには送れません。

### 承認はどこで待つか

`beforeTool` の `sleep` はツールタスクを眠らせるので、ダッシュボードは `harness.inspect()` で「眠っているツールタスク」を列挙するだけで承認待ちを見つけられます。`taskId` がそのままシグナルのキーになるので、引数のハッシュを共有する必要もありません。

```ts
// src/core/runtime.ts
async approve(taskId: string, allow: boolean, note?: string) {
  const id = (/^\d+$/.test(taskId) ? Number(taskId) : taskId) as never;
  return this.#harness.signal(id, ApprovalDecision, taskId, { allow, note }, this.#context);
}
```

> **ハマりどころ:** `TaskId` は実行時には**数値**です。`String(id)` で表示しても、`signal()` には数値で渡さないと `not_found` が返ります。テストを書いていなければ気づかない類の罠でした。

---

## 6. Always-on：cron・自己スケジュール・割り込み

Muse のトリガーは3種類あります。

1. **cron** — 朝7:00に digest、夕方17:00に sweep、23:30に dreaming。
2. **自己スケジュール** — `schedule_followup` ツールが `until` 付きで park する。
3. **人間の割り込み** — `POST /api/say` が `whenBusy: "steer"` で実行中のラウンドに割り込む。

自己スケジュールは cron を増やさずに実現できます。

```ts
// src/core/extensions/muse-tools.ts
execute: async ({ at, note }, api) => {
  if (api.wake) return { output: [{ type: "text", text: `予約時刻になりました: ${note}` }] };
  const until = Date.parse(at);
  if (!Number.isFinite(until) || until <= api.now()) { /* … */ }
  return { kind: "sleep" as const, until, checkpoint: { note } };
}
```

「起きたらもう一度 `execute` が呼ばれる」という pi の契約だけで、永続的なアラームが手に入ります。`api.wake` を見て再parkを避けるのが作法です。

---

## 7. 本当に durable か、プロセスを殺して確かめる

ここが記事で一番書きたい部分です。

テストは子プロセスを起動し、ツール実行の**中で** `process.exit(9)` します。親プロセスは同じ SQLite ファイルを開き直し、`resume()` します。

```ts
// test/crash/crash.test.ts
const code = await runChild(dbPath, marker);     // ツールの中で exit(9)
expect(code).toBe(9);
expect(await readFile(marker, "utf8")).toBe("ran\n");   // 1回だけ実行された

const runtime = await MuseRuntime.open({ storage: await openNodeSqliteStorage(dbPath), ... });
runtime.resume();

const lines = projectTranscript(await waitForSettled(runtime));
expect(lines.find((l) => l.role === "tool")?.text).toContain("interrupted");
expect(lines.some((l) => l.text.includes("復旧しました"))).toBe(true);
expect(await readFile(marker, "utf8")).toBe("ran\n");   // まだ1回だけ
```

実際の出力はこうなります。

```
crashy: <harness>
[error] Tool crashy was interrupted and may have partially run
</harness>
```

ツールは `replay: "safe"` を宣言していないので、**再実行されません**。モデルには「中断された」という事実と、そこまでにコミットされた出力だけが渡り、会話はそのまま続きます。メール送信のような副作用を持つ処理にとって、これが正しいデフォルトです。

Muse 自身のMCPツールは、`readOnlyHint` が立っているものだけ `replay: "safe"` になります。読み取りは再実行してよく、書き込みはよくない——という区別を、39個のツールに手で書かずに済ませています。

---

## 8. Improves over time：Dreaming は下書きの差分を読む

LangChain の GTM Agent の例が印象的でした。営業担当が直した下書きと、エージェントが書いた下書きを比べ、**スタイルの学びを記録する**。Muse も同じです。

23:30 の Dreaming は:

1. 今日作った下書きを `gmail__get_draft` で読む
2. オーナーが編集していれば差分を取る
3. 「短く書く」「敬称はさん付け」「金額の話は自分で書かない」のような**短い1文**にして `remember` で保存する
4. 既存の Memory と重複・矛盾を整理する

Memory は2層です。**Owner memory**（この人の好み）と **Muse memory**（仕事の進め方）。混ぜると「偏好」が「規則」に化けるので、`remember` の引数で分けています。

```ts
const RememberParams = obj({ scope: oneOf(["owner", "muse"]), text: str() });
```

`remember` 自体は `replay: "unsafe"` です。クラッシュで再実行されると同じ記憶が二重に入るからです（`api.memo` を使う手もありますが、ここでは安全側に倒しました）。

---

## 9. Observed behavior：見られていない時間を見る

バックグラウンドで動くエージェントの最大の弱点は、**失敗していても誰も気づかない**ことです。Muse は3つ用意しました。

1. **`onReport` → JSONL** — pi が握りつぶす種類の失敗（タスクの fault、フックの例外）を `.mymuse/trace.jsonl` に落とす。
2. **transcript の射影** — `pi.tool-result` を人間が読める行に変換し、ダッシュボードに出す。
3. **KPI** — 未返信スレッドの数。digest のたびに「今日の未返信は N 件」と書かせる。

Evals は「最終回答が正しいか」ではなく**経路**を見る必要があります。Pi Durable のトレースは、ツール呼び出しとリトライと中断理由をすべて不変エントリとして残すので、あとからデータセットに切り出せます。

---

## 10. 実際に踏んだ制約

アドベントカレンダーらしく、現時点のリアルな制約も書きます。

1. **`agents` の peer が固定** — pi-durable は `~1.9.0`。1.10.0 は入らず、混ぜると保存フォーマットが壊れる。
2. **Google は DCR をしない** — 事前登録クライアントが必須。`agents` の既定 OAuth プロバイダは動的登録を試みるので、`createAuthProvider` の差し替えが要る。
3. **MCP の form elicitation は `callTool` の中で同期的に来る** — 人間の承認をそこで待つと、DOのリクエストを eviction をまたいで開いたままにする。Muse は elicitation を `decline` してオーナーに通知し、承認は**必ず自前のゲート**で取る。
4. **個人の `@gmail.com` は公式には未保証** — 動くという報告はありますが、Google のドキュメントは Workspace 前提です。最初の実接続は「確認作業」であって「前提」ではありません。
5. **`search_threads` は1回10 billing units** — Scaled Tier では無料枠が消えます。Muse は1日2回+指示時だけ検索します。
6. **SQLite は単一プロセス所有** — CLI の書き込み系コマンドは、走っている `serve` に HTTP で投げます。2プロセスで同じファイルを書かないためです。
7. **コンテキスト長は自動では消えない** — 会話を1本に保つ設計（[ADR-0007](../docs/adr/0007-one-continuous-conversation.md)）は記憶の連続性と引き換えに、compaction と Dreaming を必須にします。

---

## 11. おわりに

ホワイトペーパーが描いたのは、「プロンプトを工夫する時代」の終わりと、**状態管理・障害復旧・割り込み・観測・統制を組み合わせたシステムエンジニアリング**の始まりでした。

Pi Durable はまだ実験的なフレームワークです。しかし「クラッシュしても再開できる」「副作用ツールを勝手に二重実行しない」「稼働中のエージェントに人間が割り込める」という Persistent Agent の急所を、驚くほど素直なTypeScript APIに落としています。

この記事で作った Muse は、4つの柱のうち3つ（Goal / Always-on / Improves）を実装し、Multi-surface はメールとWebダッシュボードの2面に留めました。Slack連携も、複数ユーザーも、サンドボックスもありません。それでも、朝にダイジェストが届き、夕方に下書きが並び、送信の前で手が止まる——という体験は、もう「チャットボット」ではありません。

年末年始の個人開発に、自分専属の「常時稼働する同僚」を1体育ててみてはいかがでしょうか。

---

### 参考リンク

- [Building Persistent Agents — LangChain Blog](https://www.langchain.com/blog/building-persistent-agents)
- [Pi Harness on Cloudflare Agents Docs](https://developers.cloudflare.com/agents/harnesses/pi/)
- [Google Workspace MCP servers](https://developers.google.com/workspace/guides/configure-mcp-servers)
- このリポジトリの [`GLOSSARY.md`](../GLOSSARY.md) と [`docs/adr/`](../docs/adr)
