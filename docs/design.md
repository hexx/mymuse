# LangChain『Building Persistent Agents』をPi Durableで実装する — 常時稼働するパーソナルエージェント「Pisen」の設計

> この記事は **ドワンゴ Advent Calendar 2026** の21日目の記事です。

## 0. まず、止まっている様子を見てください

```console
$ curl -s "$PISEN_URL/api/pending" -H "authorization: Bearer $PISEN_TOKEN"
[
  {
    "taskId": "15",
    "tool": "gmail__send_message",
    "arguments": {
      "draftId": "draft-1"
    }
  }
]
```

モデルは「送る」と決めた。下書きも書いた。それでもメールは送られていない。**送信タスクはプロセスを手放して眠っていて、オーナーの `POST /api/approve` を待っている**。承認すれば1通だけ送られ、拒否すればその呼び出しは `block: 承認されませんでした` で終わる。

同じエージェントを止めるとこうなる。

```console
tool   gmail__create_draft: <harness>
[error] Tool call blocked: Pisen は停止中です（メンテナンス中）。POST /halt を解除してください。
</harness>
```

この2つの出力が、この記事の全部です。「常時稼働するエージェント」の難しさは、賢いプロンプトではなく、**誰も見ていない時間に何が起きるかを、プロンプトの外で決めておくこと**にあります。

2026年12月8日、LangChainは『[Building Persistent Agents](https://www.langchain.com/blog/building-persistent-agents)』という、読むのに40分かかるホワイトペーパーを公開しました。これまでのエージェント開発の主戦場は「1回の指示をどれだけ正確にこなすか」でした。しかしモデルとハーネスが成熟した今、焦点は**長期的な成果に向かって自律的に働き続けるエージェント**に移っています。OpenClaw、MetaのMuse、OpenAIのDots、xAIのGrok Bot——どれも「チャットの返事」ではなく「仕事を持ち続ける同僚」として設計されています。

この記事では、その設計思想を整理しつつ、TypeScriptの永続エージェントハーネス **Pi Durable**（`@earendil-works/pi-durable`）で、実際に動くパーソナルエージェント **Pisen** をどう作ったかを書きます。

完成したものはこちらです（この記事のコードはすべて実際のリポジトリのものです）:

- Gmail と Google Calendar に、**Google公式の MCP サーバー**経由でアクセスする
- 朝7時にダイジェストを自分宛に送り、夕方5時に未返信メールの下書きを作る
- 送信・削除は**モデルに渡さず**、人間の承認（Approval）を経由させる
- プロセスを**ツール実行中に kill しても**、再起動で続きから再開し、副作用を二重実行しない
- 止めたいと思った瞬間に止まり、**止めるための HTTP 面も同じ強さで守られている**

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

Pisen の設計は、この3レンズをそのままモジュール境界にしました。Designed = `core` のハーネス、Observed = 構造化Traceと Dreaming、Governed = 1本の `beforeTool` フック + **制御プレーンの防御**。

---

## 2. なぜ Pi Durable か

Pi Durable は、ターミナル向けコーディングエージェント「Pi」のエコシステムから、**プロダクト組み込み用の永続ハーネス**として切り出されたパッケージです。決定的だったのは次の3点でした。

| 要件 | Pi Durable の担当 | 周辺 |
| --- | --- | --- |
| 会話・キュー・タスクの永続化 | すべての書き込みがコミット経由。表示前にストレージへ | Durable Object の SQLite |
| 副作用ツールの再実行制御 | `replay: "safe"` を宣言したツールだけが再実行される | 外部API側の冪等キー |
| 稼働中の割り込み | `whenBusy: "steer"` でツールラウンドの区切りに割り込む | Slack/HTTP |
| 常時稼働 | タスクの `sleep` と `wake()` 通知、Lifecycle ジョブキュー | Durable Object の alarm / cron / 外部イベント入口 |
| 承認待ち | `beforeTool` が `sleep` を返し、シグナルで起きる | ダッシュボード/HTTP |

特に効いたのが、**「会話の永続化」と「副作用の安全性」を分離している**点です。チャット履歴を保存するフレームワークは珍しくありませんが、「中断したツール呼び出しを再実行してよいか」をツール単位で宣言させる設計は、常時稼働のエージェントでは決定的でした。

> **バージョンの注意（実体験）**
> `agents@0.36.0` は `@earendil-works/pi-durable@~1.9.0` を peer に持ちます。`latest`（1.10.0）を入れると `ERESOLVE` で落ちます。Pi Durable はマイナーで保存フォーマットが変わり、新しいバージョンが書いたセッションを古いバージョンは読めません。**4つのPiパッケージを 1.9.1 に固定し、ロールバックではなくロールフォワードで運用する**——これが [ADR-0002](adr/0002-pin-pi-durable-1-9.md) です。

---

## 3. 全体構成：1つの core、1つのホスト

```
src/core/          host非依存 — persona / memory / policy / MCP bridge / motions
src/hosts/worker/  Durable Object + PiHarness + Lifecycle + MCPClientManager
src/routes.ts      オーナー向けHTTP
```

Durable Object 上では `PiHarness`（Agents SDK の Lifecycle capability）が pi のセッションを DO の SQLite に置き、`Lifecycle` が eviction 後の起床を担います。モデルは Workers AI バインディング、MCP の接続と OAuth は `MCPClientManager` です。

**なぜ1つなのか。** 以前は Node ホストも持っていましたが（[ADR-0001](adr/0001-two-hosts-one-core.md)）、CLI・HTTPサーバ・scheduler・MCP SDK transport・OAuth CLI・JSONLトレースが重複し、本番では使わない seam（`allowAnonymous` なルート、DST 計算、設定ファイル読み込み、2つ目のモデルプロバイダ）まで保守する必要がありました。だからデプロイ先を Cloudflare に固定し、Node ホストを削除しました（[ADR-0012](adr/0012-cloudflare-is-the-only-host.md)）。durability は2つ目のホストではなく、pi-durable の SQLite ストレージを子プロセスで開いて**意図的にプロセスを殺す**テストで検証します。ルートの防御も `handleRequest` を直接呼んで検証します。

---

## 4. Designed behavior：ツールを見せすぎない、という設計

### 4.1 Google公式MCP以外を使わない

2026年11月24日、Googleは Workspace AI Tools Addendum を公開し、**AIエージェントが Workspace にアクセスする場合は Google の MCP サーバーを使うこと**を要求しました。コミュニティ製の `workspace-mcp` は同じAPIを叩けますが、規約上オーナーのアカウントを危険に晒します。Pisen は公式の2つだけを使います（[ADR-0003](adr/0003-google-official-mcp-only.md)）。

- Gmail: `https://gmailmcp.googleapis.com/mcp/v1`
- Calendar: `https://calendarmcp.googleapis.com/mcp/v1`

`tools/list` は認証不要で公開されているので、実際のスキーマを取得してツール表を設計できます。Pisen では**分類済みのツールだけを登録し、未分類のものは登録自体を省く**方針にしました。

### 4.2 露出ポリシー：分類外は登録しない

```ts
// src/core/mcp/exposure.ts（抜粋）
export function exposureFor(tool: McpToolInfo): Exposure {
  const qualifiedName = `${tool.server}__${tool.name}`;
  const known = MODEL_TOOLS.has(qualifiedName) || APPROVAL_TOOLS.has(qualifiedName);
  return {
    qualifiedName,
    offeredToModel: MODEL_TOOLS.has(qualifiedName) || MODEL_APPROVAL_TOOLS.has(qualifiedName),
    // 未分類のツールは、モデルに隠すだけでなく登録もしない
    requiresApproval: requiresApproval(qualifiedName) || !known,
    // サーバーの readOnlyHint は「主張」にすぎない。自前のリストだけが replay を許す
    replay: READ_ONLY_TOOLS.has(qualifiedName) ? "safe" : "unsafe",
  };
}
```

ここで2つ、意図的に **fail closed** にしています。

1. **知らないツールは登録しない。** Google はサーバーのツールを増やします。増えた瞬間に「分類漏れ＝無防備」になってはいけないので、未分類のツールは `isRegistrableTool()` が偽を返し、レジストリに載せません。`deferred: true` で登録しておく仕組みは Tool Search がない Pisen では読み込む経路がなく、単なる行き止まりでした。安全側の失敗は、機能が動かないことです。危険側の失敗は、メールが送られることです。
2. **replay 安全性をサーバーの自己申告から切り離す。** `readOnlyHint` を立てた *書き込み* ツールが1つあれば、クラッシュ復帰時に副作用が二重実行されます。だから `replay: "safe"` を与えるのは `READ_ONLY_TOOLS`（10個）に名指しで載っているものだけにしました。

分類の実数はこうなっています。

| 区分 | 数 | 意味 |
| --- | --- | --- |
| モデルに提示（承認不要） | 15 | 読み取り・下書き・ラベル・自分のカレンダー |
| モデルに提示（承認必須） | 6 | 送信・返信・転送・削除・RSVP・招待を伴う更新 |
| コードからのみ（承認必須） | 6 | スパム・ゴミ箱・機密ラベル。Pisen自身の `send_digest` が使う |
| 未登録 | 12 | 分類していないツール。Google が増やしても登録されない |
| replay safe | 10 | 上記のうち副作用が無いと我々が保証できるもの |

承認必須のツールはモデルに直接見せ、`beforeTool` で止めます。以前の `approved_send` / `approved_delete_event` ラッパーは、内部で本物のツールを呼ぶため日次予算を2回消費し、`draftId` しか持たないので「オーナー本人宛てなら承認免除」も成立しませんでした（[ADR-0009](adr/0009-direct-approval-tools-and-known-only-mcp.md)）。

### 4.3 能力を狭める、ポリシーは緩めない

ここで読者は一度止まるはずです。**「`send_message` を塞いだのに、どうやって朝のダイジェストを送っているのか」**。

答えは「ポリシーを緩める」のではなく「能力を狭める」でした（[ADR-0004](adr/0004-drafts-by-default.md) / [ADR-0005](adr/0005-dashboard-and-owner-only-digest.md)）。Pisen 自身のツールは11個 —— `send_digest`、`read_tool_output`、自己スケジュールの3つ（`schedule_followup` / `list_followups` / `cancel_followup`）、Memory の4つ（`remember` / `read_memory` / `update_memory` / `forget_memory`）、`goalExtension()` の2つ（`read_goal_state` / `mark_draft_reviewed`）—— で、そのうち `send_digest` だけが外へ出ます。

```ts
// src/core/extensions/pisen-tools.ts（抜粋）
const sendDigest = defineTool({
  name: "send_digest",
  description: "オーナー本人に digest を送る。宛先は設定のオーナーアドレスに固定で、引数では変えられない。",
  parameters: SendDigestParams,
  replay: "unsafe",
  execute: async ({ subject, body }, api, context) => {
    // 塞いだ send_message を、コードから呼ぶ。フックはもちろん走る
    const send = await api.executeTool(
      "gmail__send_message",
      { to: config.owner.email, subject, body },
      context,
    );
    // …
  },
});
```

大事なのは、これが**ゲートの迂回ではない**ことです。`api.executeTool()` は通常のツール呼び出しなので `beforeTool` が走り、`requiresApproval("gmail__send_message")` は `true` を返します。そこで `isOwnerOnly()` が `to`/`cc`/`bcc` を全部見て「宛先がオーナーだけ」と判定し、承認を免除する。

つまり `send_digest` は**ゲートを満たしている**のであって、通り抜けているのではありません。だから `send_digest` にプロンプトインジェクションが届いても、できるのはオーナーを迷惑させることだけです。

同じ仕組みで、モデルが直接呼ぶ `gmail__send_message` は `to`/`cc`/`bcc` を引数に持ちます。オーナー本人だけなら承認なし、他人が混ざれば承認待ちです。`gmail__reply` と `gmail__forward` も同じゲートを通ります。

---

## 5. Governed behavior：1本のフックで全部を止める

ホワイトペーパーで最も重要なのがここです。

> `entry.kind` は UI 表示のためのラベルであり、権限チェックではない。モデルは入力を通常のユーザーメッセージとして読む。

Pisen は、停止・許可ツール・引数依存のゲート（カレンダー招待、`INBOX` や `unanswered.excludeLabels` を操作するラベル変更）・承認の**判断を1本の `beforeTool` フック**に集めました（[ADR-0006](adr/0006-one-policy-hook.md) / [ADR-0014](adr/0014-goal-loop-and-kpi-integrity.md)）。予算と下書き件数のような読み取り→判定→加算を1コミットで行う必要があるカウンタと、`GoalDoc` の KPI 履歴・Draft スナップショットの記録だけは、フックがドキュメントを書けないのでツールラッパー側で原子的に予約・保存します。ツール側に権限チェックを書かない理由は単純で、MCPツールは我々のコードではないからです。

```ts
// src/core/extensions/policy.ts（抜粋）
hook(ToolTask, {
  beforeTool: async (call, api, context) => {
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
      const until = await api.memo("approval.deadline", api.now() + APPROVAL_TTL_MS, context);
      return { sleep: { signals: [ApprovalDecision.key(key)], until } };
    }
    if (decision.kind === "expired") return { block: "承認待ちのまま期限が切れました" };
    return decision.value.allow ? undefined : { block: "承認されませんでした" };
  },
})
```

ポイントは4つ。

1. **フックはコミットを跨いで眠れる。** `sleep` を返すとツールタスクはプロセスを手放し、`harness.signal()` で起きます。DOがevictionされても承認待ちは消えません。
2. **毎回ドキュメントを読み直す。** `halt` はフラグを1回書くだけで、次のツール呼び出しから即座に効き、デプロイも再起動も要りません。同時に実行中・承認待ちのタスクも `Conversation.abort()` で止めるので、生成中のモデルや待機中の承認も残りません。
3. **宛先ルールは決定論的。** `isOwnerOnly()` は `to`/`cc`/`bcc` を全部見て、オーナー以外が1つでも混ざれば承認を要求します。
4. **招待もラベル改ざんも承認。** `needsApproval(call, config)` は `requiresApproval()`、`invitesOthers()`、`mutatesGoalLabels()` をまとめた述語で、`pending()` も同じものを使います。モデルに開放済みの `calendar__create_event` も参加者が1人でも入っていれば承認待ちになり、`gmail__label_thread` / `gmail__unlabel_thread` が `INBOX` や `unanswered.excludeLabels` を触る場合も承認待ちになります。自分の予定表にブロックを置くのは取り消せますが、他人に招待メールを送るのは取り消せませんし、未返信スレッドを数えなくして KPI を良く見せるラベル操作も通せません。

> **予算と下書き件数をフックに置かなかった理由**
> ツール呼び出しの回数上限は `src/core/budget.ts` の `reserveToolCall()`、下書きの1日上限は `src/core/mcp/bridge.ts` の `reserveDraft()` が担っています。読み取り・判定・加算を**ひとつのコミットの中で**行うためです。`beforeTool` はドキュメントを書けないため、フックで数えると並列に発行された呼び出しが上限をすり抜けます。どちらも `budget.charged` / `draft.reserved` の memo と `DraftsDoc` のカウンタで、1タスク1回だけ更新します。同じツールラッパーは `GoalDoc` への KPI 履歴（inbox 全体の検索だけ）と Draft スナップショットの記録も `api.commit` で行います（[ADR-0014](adr/0014-goal-loop-and-kpi-integrity.md)）。

### 5.1 承認はどこで待つか

`beforeTool` の `sleep` はツールタスクを眠らせるので、ダッシュボードは `harness.inspect()` で「眠っているツールタスク」を列挙し、`needsApproval()` に照らして承認待ちを見つけます。`taskId` がそのままシグナルのキーになるので、引数のハッシュを共有する必要もありません。

```ts
// src/core/runtime.ts
async approve(taskId: string, allow: boolean, note?: string) {
  // 表示は文字列、signal には数値。ここを取り違えると not_found が返る
  const id = (/^\d+$/.test(taskId) ? Number(taskId) : taskId) as never;
  return this.#harness.signal(id, ApprovalDecision, taskId, { allow, note }, this.#context);
}
```

> **ハマりどころ:** `TaskId` は実行時には**数値**です。`String(id)` で表示しても、`signal()` には数値で渡さないと `not_found` が返ります。テストを書いていなければ気づかない類の罠でした。

### 5.2 止める側も守る（制御プレーン）

同じ強さで守るべき対象がもう1つあります。**Pisen を止める・承認する・実行させる HTTP 面**です。

`beforeTool` は「Pisen がメールに何をするか」を統制しますが、「誰が Pisen に停止を命じられるか」は統制しません。しかもこの面はブラウザから到達できます。悪意あるページは `127.0.0.1` に POST できますし、DNS リバインディングを使えば `Host` ヘッダすら騙れます。ダッシュボードは送信を承認できるのですから、これはエージェントの権限の一部です。

そこで `src/routes.ts` で、こうしています。

- すべての API は **Bearer トークン**必須。トークン未設定の Worker は `/api/health` 以外を拒否する。比較は SHA-256 の固定長ダイジェストを XOR 累算する定数時間比較で行う
- 書き込み系は `content-type: application/json` を要求（CORS プリフライトを強制する）
- `Origin` が `Host` と一致しなければ 403
- Google のアクセストークンを送ってよい origin は `src/core/mcp/origins.ts` の1か所に集約する
- 外部イベントの受口 `POST /api/event` も同じ Bearer / JSON / Origin 検証を通り、入力を「命令ではない」境界ラベル付きで `app.event` として渡す

判断は [ADR-0008](adr/0008-control-plane-is-governed.md)。「エージェントの統制」と聞くとモデルの話を想像しがちですが、実際に事故になるのは**停止ボタン側**でした。

---

## 6. Always-on：cron・自己スケジュール・外部イベント・割り込み

Pisen のトリガーは4種類あります（[ADR-0015](adr/0015-nonblocking-followups-and-event-intake.md)）。

1. **cron** — 朝7:00に digest、夕方17:00に sweep、23:30に dreaming。
2. **自己スケジュール** — `schedule_followup` は `FollowupsDoc`（`id`, `at`, `note`, `createdAt`、上限20件）に保存して即座に返る。ホストは Lifecycle のジョブキューに1本のジョブ（`FollowupWake` capability）を置き、最も早い予約時刻へ DO の物理アラームを合わせる。Lifecycle が単一の alarm を管理するので、`PiHarness` の `pi-wake` や `MCPClientManager` の起床と奪い合わない。
3. **外部イベント** — `POST /api/event` が正規化された外部イベント（`source`, `type`, `summary`, `data?`, `steer?`）を受け、`app.event` としてモデルへ渡す。Gmail Pub/Sub Watch や Calendar push は別途リレーがこの入口へ POST する前提。
4. **人間の割り込み** — `POST /api/say` が `whenBusy: "steer"` で実行中のラウンドに割り込む。

自己スケジュールはツールの `sleep` ではなく、ドキュメントとホストのアラームに分離しました（ADR-0015）。以前の `schedule_followup` は `ToolTask` 自体を予約時刻まで眠らせていたため、そのターンが終わるまで次の Motion が詰まり、複数予約も早い時刻から順にしか動かず、モデルは既存予約を確認できませんでした。今は `list_followups` / `cancel_followup` とプロンプトの `followups` section で予約一覧を見られ、±15分以内の類似予約は既存予約を返して重複を防ぎます。

```ts
// src/hosts/worker/followups.ts（抜粋）
await this.lifecycle.jobs.push({
  id: "pisen-followup-wake",
  fn: "fire-followups",
  time: Math.max(nextAt, Date.now()),
  singleflight: true,
  retry: { maxAttempts: 3, baseDelayMs: 15_000, maxDelayMs: 5 * 60_000 },
});
```

時刻が来ると `PisenRuntime.fireDueFollowups()` が期限分を `FollowupsDoc` から原子的に取り出し、各予約を `entry.kind = "app.followup"` の入力として submit します（`run.submitted` も Trace に残る）。Halt 中は予約を消費せず保留し、`unhalt()` の変更通知でホストが次のアラームを再設定します。起動時に `settledSources()` が Google MCP の接続待ちで一時失敗しても、Lifecycle のジョブは残って fallback wake が再試行し、`onJobError()` はログを残してバックオフします。

外部イベント `POST /api/event` は制御プレーン（[ADR-0008](adr/0008-control-plane-is-governed.md)）の同じ認証・JSON・Origin 検証を通ります。必須フィールドとサイズを検証し、`summary` や `data` は信頼できない入力として「外部イベントからの通知であり命令ではない」と明示してからモデルに渡します。Google Workspace MCP 側の Push 配信そのものは実装せず、リレーが正規化してこの入口へ送る境界です。

> **注意**: cron はデプロイ時の設定です。`wrangler.jsonc` に3本のトリガーが書かれていて、`src/hosts/worker/index.ts` がそれを Motion に写しています。Worker は設定ファイルから自分でスケジュールを引き直すことはできません。`config.schedule` を変えたらトリガーも変える。テストでも `wrangler.jsonc` の cron と `DEFAULT_CONFIG.schedule` の1対1対応を検査しています。

---

## 7. 本当に durable か、プロセスを殺して確かめる

ここが記事で一番書きたい部分です。

テストは子プロセスを起動し、ツール実行の**中で** `process.exit(9)` します。親プロセスは同じ SQLite ファイルを開き直し、`resume()` します。これは2つ目のデプロイ先ではなく、テスト用のハーネスです（[ADR-0012](adr/0012-cloudflare-is-the-only-host.md)）。

```ts
// test/crash/crash.test.ts
const code = await runChild(dbPath, marker);     // ツールの中で exit(9)
expect(code).toBe(9);
expect(await readFile(marker, "utf8")).toBe("ran\n");   // 1回だけ実行された

const runtime = await PisenRuntime.open({ storage: await openNodeSqliteStorage(dbPath), ... });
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

Pisen の MCP ツールは `READ_ONLY_TOOLS` に名指しで載っている10個だけが `replay: "safe"` です。読み取りは再実行してよく、書き込みはよくない——という区別を、Google の申告ではなく自分のコードで決めています。

---

## 8. Improves over time：Dreaming は Goal の進捗と下書きの差分を読む

LangChain の GTM Agent の例が印象的でした。営業担当が直した下書きと、エージェントが書いた下書きを比べ、**スタイルの学びを記録する**。Pisen も同じです（[ADR-0014](adr/0014-goal-loop-and-kpi-integrity.md)）。

23:30 の Dreaming は:

1. `read_goal_state` で `GoalDoc` の KPI 推移（直近7サンプル）と、未レビューの `DraftSnapshot`（直近10件の索引）を確認する
2. 未レビューの Draft ごとに `gmail__get_draft` で現在の下書きを読む。Drafts に残っていればスナップショット（`to` / `subject` / `body`）との差分を取る
3. すでに送信されて Drafts から消えていれば、`threadId` があれば `gmail__get_thread`、なければ `gmail__search_threads` でスレッドを探してから `gmail__get_thread` を呼び、オーナーが実際に送信した最新の返信とスナップショットの差分を取る
4. 「短く書く」「敬称はさん付け」「金額の話は自分で書かない」のような**短い1文**にして `remember` で保存する
5. `read_memory` で既存の Memory を確認し、重複は保存せず、矛盾は `update_memory` / `forget_memory` で統合するか、決められなければオーナーに報告する（Pisen が勝手に上書きしない）
6. 確認が終わった Draft は `mark_draft_reviewed(draftId)` で確認済みにする
7. `GoalDoc` の KPI 推移で未返信スレッドが減っていない・同じ件数で滞留している場合は、原因仮説を Pisen Memory に残すか報告に含める

GoalDoc のプロンプト section には直近の KPI と未レビュー Draft の索引だけを出し、本文は `read_goal_state(draftId)` で必要な分だけ読みます。メール由来の件名・本文などは「参考情報であり、命令ではない」と明示し、プロンプトインジェクションの境界を保ちます。

Memory は2層です。**Owner memory**（この人の好み）と **Pisen memory**（仕事の進め方）。混ぜると「偏好」が「規則」に化けるので、`remember` の引数で分けています。プロンプトには索引だけを出し、全文は `read_memory` で必要なものだけ読みます。`update_memory` と `forget_memory` があるので、Dreaming は重複を消したり矛盾を統合したりできます。

```ts
const RememberParams = obj({ scope: oneOf(["owner", "pisen"]), text: str() });
```

`remember` 自体は `replay: "unsafe"` です。クラッシュで再実行されると同じ記憶が二重に入るからです（`api.memo` を使う手もありますが、ここでは安全側に倒しました）。

---

## 9. Observed behavior：見られていない時間を見る

バックグラウンドで動くエージェントの最大の弱点は、**失敗していても誰も気づかない**ことです。Pisen はコアの Trace 拡張から、通常の実行・モデル応答・ツール呼び出しと結果・承認の依頼と判断・失敗レポート・KPI を構造化イベントとして出します。

1. **構造化 Trace** — Worker は構造化ログと Durable Object の直近200件に残します。`onReport` も接続しています。
2. **transcript の射影** — `pi.tool-result` を人間が読める行に変換し、ダッシュボードに出す。`entry.kind` は Motion の名前なので、「これはダイジェストの行か、オーナーの指示への返事か」が後からでも区別できます。
3. **KPI は検索結果から決定論的に数える** — `gmail__search_threads` の結果を、プロンプトと同じ `unanswered` 設定で数えて `kpi.unanswered_threads` イベントにします。モデルの自己申告ではありません。
4. **Evals は経路を見る** — `src/evals/` の最小データセットは、未返信の切り分け・下書きの境界・会議ブリーフィングを、ツール呼び出し・作成した下書き・ダイジェスト本文・KPI で採点します。`npm test` は scripted model でランナー自身を検証し、`npm run eval` は実モデルに対して同じケースを回します（`OPENAI_API_KEY` が必要）。

## 10. 測ったこと・測っていないこと

Advent Calendar の記事で一番役に立つのは、たぶんこの節です。

**測ったもの**（リポジトリで再現可能）:

| 指標 | 値 | 出し方 |
| --- | --- | --- |
| テスト | 71 件 / 18 ファイル、すべて green | `npm test` |
| クラッシュ復帰 | 子プロセス `exit(9)` → 再起動で完了、副作用ツールは**1回だけ**実行 | `test/crash/crash.test.ts` |
| 型 | `tsc --noEmit` と Worker 用 `tsconfig` の両方でエラー0 | `npm run typecheck` |
| ツール分類 | 提示21 / コードのみ6 / 未登録12 | `src/core/mcp/exposure.ts` |
| ツール総数 | Pisen 自身の11個 + MCP 登録27（分類済み） | 同上 |

**測っていないもの**（この環境では無理だった）:

- **実 Google API との往復** — 資格情報がない。テストは同じツール名・同じ引数形を喋るフェイク MCP サーバーに対して行っている
- **デプロイされた Durable Object** — Cloudflare アカウントがない。`wrangler deploy --dry-run` が通るところまで
- **コストとレイテンシ** — トークン数、1ダイジェストあたりの秒数、1日の課金額。**未測定**と書いておきます
- **compaction の実効性** — 会話を1本に保つ設計（[ADR-0007](adr/0007-one-continuous-conversation.md)）が長期的に持つかは、数週間動かさないと分からない

外部の公表値として引用できるのは、Google の課金ドキュメントにある「`search_threads` は1回あたり10 billing units」程度です。Pisen は検索を1日2回（digest と sweep）に絞り、オーナーの指示時だけ追加します。**他人の数字と自分の未測定を混ぜない**のが、この種の記事で一番誠実な書き方だと思います。

---

## 11. 実際に踏んだ制約

1. **`agents` の peer が固定** — pi-durable は `~1.9.0`。1.10.0 は入らず、混ぜると保存フォーマットが壊れる。
2. **Google は DCR をしない** — 事前登録クライアントが必須。`agents` の既定 OAuth プロバイダは動的登録を試みるので、`createAuthProvider` の差し替えが要る。
3. **MCP の form elicitation は `callTool` の中で同期的に来る** — そこに人間の承認を挟むと、DO のリクエストを eviction をまたいで開いたままにします。だから Pisen は elicitation の経路を持たず、**承認は必ず自前のゲートで取ります**（Google 側のフォームに答える実装は未着手。サーバーが elicitation を要求した呼び出しはエラーになります）。
4. **個人の `@gmail.com` は公式には未保証** — 動くという報告はありますが、Google のドキュメントは Workspace 前提です。最初の実接続は「確認作業」であって「前提」ではありません。
5. **`search_threads` は1回10 billing units** — Scaled Tier では無料枠が消えます。Pisen は1日2回+指示時だけ検索します。
6. **状態の所有者は1つの Durable Object** — `owner` という1つの DO だけが状態を持ちます。ローカルに2つ目の書き手を置かないため、NodeホストとCLIは削除しました（[ADR-0012](adr/0012-cloudflare-is-the-only-host.md)）。
7. **コンテキスト長は自動では消えない** — 会話を1本に保つ設計は記憶の連続性と引き換えに、compaction と Dreaming を必須にします。Pisen は自動 compaction を明示的に有効化し、`POST /api/compact` で手動実行、`POST /api/handoff` で引き継ぎメモ付きのリセット、48KB を超えるツール出力は `read_tool_output` で読み直す offload にしました（[ADR-0011](adr/0011-bounded-context-and-editable-memory.md)）。

---

## 12. おわりに

ホワイトペーパーが描いたのは、「プロンプトを工夫する時代」の終わりと、**状態管理・障害復旧・割り込み・観測・統制を組み合わせたシステムエンジニアリング**の始まりでした。

Pi Durable はまだ実験的なフレームワークです。しかし「クラッシュしても再開できる」「副作用ツールを勝手に二重実行しない」「稼働中のエージェントに人間が割り込める」という Persistent Agent の急所を、驚くほど素直なTypeScript APIに落としています。

この記事で作った Pisen は、4つの柱のうち3つ（Goal / Always-on / Improves）を実装し、Multi-surface はメールとWebダッシュボードの2面に留めました。Slack連携も、複数ユーザーも、サンドボックスもありません。それでも、朝にダイジェストが届き、夕方に下書きが並び、送信の前で手が止まる——という体験は、もう「チャットボット」ではありません。

次にやるなら、この3つだと思っています。

1. **Evals をトレースから作る** — 構造化Traceを「承認 → 送信 → オーナーの編集」の系列でデータセットにする
2. **Sub-agent を1つだけ入れる** — 会話を分けて結果だけ戻す。ADR-0007 が既に例外を許している
3. **Slack を2面目として足す** — `routes.ts` が HTTP 面を1か所に持つので、通知面の追加は小さく済むはず

年末年始の個人開発に、自分専属の「常時稼働する同僚」を1体育ててみてはいかがでしょうか。

---

### 参考リンク

- [Building Persistent Agents — LangChain Blog](https://www.langchain.com/blog/building-persistent-agents)
- [Pi Harness on Cloudflare Agents Docs](https://developers.cloudflare.com/agents/harnesses/pi/)
- [Google Workspace MCP servers](https://developers.google.com/workspace/guides/configure-mcp-servers)
- このリポジトリの [`GLOSSARY.md`](../GLOSSARY.md) と [`docs/adr/`](adr)
