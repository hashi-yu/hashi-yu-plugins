# 外部の席

pstack-external-seats が足すモデルは、設定項目 `external_models` で決まります（「外部モデルを変える」を参照）。各席は、OpenCode、Pi、Cursor CLI のうち、設定で選んだクライアントで動きます。既定では、OpenCode で動く無料モデル 2 つと、Cursor CLI で動く Grok 1 つです。

## しくみ

セッションの開始時と再開時、`/clear` の後、コンパクションの後に、SessionStart フックが `plugins/pstack-external-seats/hooks/external-seats.md` を出力します。Claude Code はフックの出力をセッションのコンテキストに入れます。pstack も同じ方法で poteto-mode の指示を入れています。

`external-seats.md` の中の `{{SEAT_RUNNER}}` は、フックが出力するときに `scripts/seat_runner.py` の絶対パスに置き換わります。`seat_runner.py` は 1 席分のモデルを OpenCode、Pi、Cursor CLI のどれかで実行するスクリプトです。席の最後の応答を標準出力に書き、成功すると 0、失敗すると 0 以外の終了コードで終わります。

このプラグインを有効にしたプロジェクトでは、どのプロジェクトでもルールが入ります。ユーザースコープでインストールすると、すべてのプロジェクトが対象になります。

## 前提

- pstack プラグインがインストールされていること。このプラグインは pstack のパネルに席を足すだけで、単体では何もしません。
- `python3` が `PATH` にあること。`seat_runner.py` は Python 3 の標準ライブラリだけを使います。
- `opencode:` の席を使うなら、OpenCode v2 がインストールされていること。`seat_runner.py` は、環境変数 `OPENCODE_BIN`、`PATH`、`~/.opencode/bin/opencode` の順に `opencode` を探します。
- `pi:` の席を使うなら、`pi` コマンドが `PATH` にあり、席のモデルのプロバイダーにサインインしていること。
- `cursor:` の席を使うなら、Cursor CLI がインストールされ、`cursor-agent login` でサインインしていること。`seat_runner.py` は、環境変数 `CURSOR_AGENT_BIN`、`PATH`、`~/.local/bin/cursor-agent` の順に `cursor-agent` を探します。既定値には `cursor:` の席が 1 つ入っています。
- `/seats` で席を選ぶなら、hooks モジュール (`hooks/hooks.json` の `modules`) を読み込める Claude Code。動作を確かめたのは Claude Code 2.1.311 です。ほかのバージョンでは確かめていません。

## インストールする

pstack 本体と外部の席をまとめて 1 つのリポジトリで使うときは、この節ではなく [README の手順](../README.md#他のリポジトリで使う) に従います。

このリポジトリは非公開です。Claude Code はマーケットプレイスを HTTPS で取得するので、git が github.com の HTTPS 認証を使える状態にしておきます。`gh` を使うなら、`gh auth login` のあとに `gh auth setup-git` を一度実行します。

1. マーケットプレイスを追加します。

	```sh
	claude plugin marketplace add hashi-yu/hashi-yu-plugins
	```

2. プラグインをインストールします。

	```sh
	claude plugin install pstack-external-seats@hashi-yu-plugins
	```

3. Claude Code を再起動します。

1 つのプロジェクトだけで使うときは、手順 1 と 2 のコマンドに `--scope project` を付けて、そのプロジェクトのディレクトリで実行します。

## 外部モデルを変える

外部の席に座るモデルは、プラグインの設定項目 `external_models` で決まります。値は、エントリをカンマで区切った並びです。エントリの形は `opencode:provider/model`、`pi:provider/model`、`dsh:provider/model`、`cursor:model`、`codex:model`、`agy:model` のどれかです。エントリ 1 つにつき、パネルに外部の席が 1 つ加わります。リポジトリを編集する必要はありません。

エントリの `:` より前の部分 (`runner`) は、その席を動かすクライアントです。`:` より後ろは、そのクライアントが受け付けるモデル ID です。

| `runner` | クライアント | モデル ID の調べ方 | 例 |
| --- | --- | --- | --- |
| `opencode` | OpenCode v2 | `opencode models --standalone` | `opencode:opencode/glm-5.3-flash-free` |
| `pi` | Pi | `pi --list-models` | `pi:opencode-go/kimi-k3` |
| `cursor` | Cursor CLI (`cursor-agent`) | `cursor-agent --list-models` | `cursor:grok-4.7-high` |
| `codex` | Codex (`codex exec`) | `codex debug models` | `codex:gpt-6.1-sol` |
| `agy` | Antigravity CLI (`agy`) | `agy models` | `agy:gemini-4-neon-high` |
| `dsh` | DeepSeek Harness (`dsh --profile headless`) | 一覧のコマンドはない。`provider` は DeepSeek 公式なら `deepseek-official`、それ以外は pi-ai のプロバイダ名（`opencode-go` など） | `dsh:opencode-go/deepseek-v4.1-flash` |

席ごとの読み取り専用と書き込みの守り方は次のとおりです。

| `runner` | `readonly` の席 | `write` の席 |
| --- | --- | --- |
| `codex` | sandbox `read-only` | sandbox `workspace-write`。`/tmp` と `$TMPDIR` への書き込みも閉じる |
| `agy` | plan モード。headless では書き込みの許可を求められないので、書き込みは自動で拒否される | 確認なし（`--dangerously-skip-permissions --sandbox`） |
| `dsh` | permission preset `read-only` | permission preset `workspace-write`、承認なし |

`dsh:` の席は、API キーを起動した環境から読みます。headless のプロファイルは、web で保存したキーを読みません。`deepseek-official` は `DEEPSEEK_API_KEY` を読みます。`opencode-go` のような pi-ai のプロバイダは、そのプロバイダの変数（`opencode-go` なら `OPENCODE_API_KEY`）を読みます。

Cursor のモデル ID には `provider/` の部分がありません。推論の強さは ID の名前に入っています。たとえば Grok 4.7 には `grok-4.7-low`、`grok-4.7-medium`、`grok-4.7-high`、`grok-4.7-xhigh` があり、それぞれに末尾が `-fast` の ID もあります。

既定値は次の 3 つです。

- `opencode:opencode/deepseek-v4.1-flash-free`
- `opencode:opencode/glm-5.3-flash-free`
- `cursor:grok-4.7-high`

`opencode/` で始まる 2 つは OpenCode Zen の無料モデルです。[OpenCode Zen のドキュメント](https://opencode.ai/docs/zen/)によると、無料モデルは期間限定で無料です。また、無料のチャットモデルは OpenCode のクライアントからしか使えません。そのため、この 2 つは `pi:` ではなく `opencode:` の席で動かします。無料の期間が終わったら、既定値か設定値を別のモデルに変えてください。

`cursor:grok-4.7-high` は、Cursor CLI で Grok 4.7 を動かします。この席の利用料は、`cursor-agent` にサインインしているアカウントの Cursor のプランにかかります。

値は、`/seats` のペイン、`/config` パネル、シェルのどれでも変えられます。変更は次に始まるセッションから効きます。値を空にするか、空白とカンマだけにすると、既定値に戻ります。3 つの形のどれにも当たらないエントリが 1 つでもあると、セッション開始フックがエラーで止まります。たとえば、`pi:grok-4.7` のように `provider/` のない `pi:` のエントリや、`cursor:xai/grok-4.7` のように `provider/` の付いた `cursor:` のエントリです。そのときルールは注入されません。エラーメッセージには、その不正なエントリが入ります。

### pstack-models.md の行を外部の席に切り替える

設定項目 `role_seats` に書いた行は、Claude の代わりに外部の席で動きます。値は `行の名前=エントリ エントリ` を `;` で区切った並びです。行の名前は `pstack-models.md` の行の `:` より前の部分です。

```text
feature, refactoring=codex:gpt-6.1-sol; thermos reviewers=agy:gemini-4-neon-high dsh:deepseek-official/deepseek-pro
```

コードを変える行（`feature, refactoring`、`bug-fix`、`perf-issue`、`hillclimb`、`swarm workers`、`arena runners`、`architect runners`、`interrogate reviewers`）の席は `write` で、それぞれの worktree で動きます。席は commit せず、変更は worktree に残ります。それ以外の行の席は `readonly` です。

席の数の扱いは行の種類で変わります。パネルの行（`arena runners`、`architect runners`、`interrogate reviewers`）では、書いた席がすべて座り、`external_models` の席は加わりません。`arena cross-judge pool` では、書いた席が審判の候補になります。それ以外の行では、最初の席が受け持ち、残りの席は失敗したときの控えです。すべて失敗したら、Claude の subagent が受け持ちます。`pstack-models.md` にない行の名前を書くと、セッション開始フックが行の一覧を出して止まります。

外部のモデルは `CLAUDE.md` も pstack の skill も読みません。Claude は、Claude の subagent が読むはずのファイル（poteto-mode の `SKILL.md` や thermo-nuclear の rubric など）のパスをプロンプトに書いて、最初に読ませます。`/seats` のペインは `role_seats` を編集しません。`/config` パネルかシェルで変えます。

### `/seats` で選ぶ

Claude Code のプロンプトで `/seats` を実行すると、外部の席を選ぶペインが開きます。ペインは `opencode models --standalone`、`pi --list-models`、`cursor-agent --list-models` を実行し、3 つのモデル一覧を 1 つのリストに並べます。各行は `runner:モデル ID` の形で、後ろにクライアントが出した説明が付きます。

リストの上には、次の 3 行が並びます。

1. いまの席。パネルに並ぶ順に、`Seats 1 opencode:deepseek-v4.1-flash-free  2 opencode:glm-5.3-flash-free  3 cursor:grok-4.7-high` のように番号付きで出ます。モデル ID の `provider/` は省きます。
2. **Save**、**Revert**、**Reload** のボタン。**Save** は、いまの席を並んだ順のまま `external_models` に保存します。**Revert** は、いまの席を保存済みの席に戻します。**Reload** は、3 つのモデル一覧を読み込み直します。ボタンの右には、次の文が出ます。
	- 保存していない変更があるときは、`Unsaved: 1 added, 0 removed` のように、足した席と外した席の数が出ます。順番だけが違うときは、`Unsaved: order changed` と出ます。このとき **Save** が強調されます。
	- 保存すると、`Saved. The next session uses these seats.` と出ます。保存できなかったときは、`Save refused:` の後にその理由が出ます。
	- 読み込み中のクライアントには `loading` が出ます。読み込めなかったクライアントには、その理由が出ます。ほかのクライアントのモデルは、そのままリストに並びます。
3. **Filter** の入力欄。空白で区切った語をすべて含む行だけが、リストに残ります。大文字と小文字は区別しません。ラベルの `Filter 2/410` は、残った行の数と全体の行の数です。

リストでは、いまの席の行が、パネルに並ぶ順で先頭に並びます。その行には `[1]`、`[2]` のように席の番号が付きます。ほかの行には `[ ]` が付きます。`[ ]` の行を押すと、その席がいまの席の最後に加わります。番号の付いた行を押すと、その席を外します。読み込めなかったクライアントの席も行として残るので、押せば外せます。

行を押しても、リストの並びは変わりません。押した行にフォーカスが残るので、続けて押せます。先頭に並ぶ席は、ペインを開いたときと、**Filter** の語を変えたときに並び直します。

リストは 80 行までです。それより多いときは、最後の行に `330 more rows. Add words to the filter.` のように出ます。語を足して絞り込んでください。

保存しないで Esc キーでペインを閉じても、いまの席は残ります。次に `/seats` を実行すると、同じ席と `Unsaved` の文が出ます。何も変えていなければ、保存済みの席から始まります。

たとえば、`/seats` を実行して `kimi thinking` と入力します。Tab キーで最初の行に移り、Enter キーを押すと、`pi:opencode-go/kimi-k3` が席の最後に加わります。最後に **Save** を押します。Esc キーでペインを閉じます。

- ペインは、`seat_runner.py` と同じ順に各クライアントのコマンドを探します。
- セッション開始フックが受け付けない形のモデル ID は、リストに出ません。
- 値が空のときは、既定値の席が並びます。
- 入力欄のない画面 (モバイルのアプリなど) には **Filter** が出ません。

### `/config` かシェルで変える

Claude Code の `/config` パネルで **External models** の行を編集します。シェルからは次のように変えます。

```sh
echo '{"external_models": "opencode:opencode/glm-5.3-flash-free, pi:opencode-go/kimi-k3, cursor:grok-4.7-medium"}' |
  claude plugin configure pstack-external-seats@hashi-yu-plugins --values-stdin
```

## 席の動き方

席の動き方は、`runner` ごとに次の点が違います。

| 項目 | `opencode:` の席 | `pi:` の席 | `cursor:` の席 |
| --- | --- | --- | --- |
| 実行するコマンド | `opencode run --standalone --format json`。`write` の席には `--auto` も付けます。席ごとに専用のサーバーを起動するので、手元で使っている OpenCode のセッションには触りません。 | `pi -p --no-session --no-context-files --no-approve` | `cursor-agent -p --output-format stream-json --force --trust --workspace <workdir>` |
| `readonly` の席が使えるツール | `edit`、`bash`、`task`、`subagent`、`question`、`execute`、`webfetch`、`websearch` を拒否した残り。ファイルの読み取りはできます。 | `read`、`grep`、`find`、`ls` | Write、Shell、WebFetch、Mcp を拒否した残り。ファイルの読み取りはできます。 |
| 推論の強さ (`<effort>`) | 無視します。OpenCode のモデルごとの推論の段階名を確かめていないためです。 | `--thinking` に渡します。`session` のときは渡しません。 | 無視します。推論の強さはモデル ID で選びます。 |
| 進み具合のログ | 作業ディレクトリの `.seat-events-opencode-<model>.jsonl` | なし | 作業ディレクトリの `.seat-events-cursor-<model>.jsonl` |
| 起動のやり直し | サーバーが起動せずに終わったら、0.5 秒から 2 秒待って起動し直します。起動は 3 回までです。同時に起動したほかの席と OpenCode のデータベースを取り合うと、こうなります。 | しません。 | しません。 |

どの席も、標準入力は空です。`write` の席は許可の確認なしで動くので、席ごとに専用の worktree か出力ディレクトリを渡します。

### `cursor:` の席の権限

`seat_runner.py` は、`cursor:` の席を起動するたびに一時ディレクトリを作り、そこに `cli-config.json` を書きます。環境変数 `CURSOR_CONFIG_DIR` でこのディレクトリを `cursor-agent` に渡し、席が終わったらディレクトリごと削除します。`cursor-agent` はこのファイルを書き換えるので、席ごとに新しいディレクトリを使います。サインインの情報はこのディレクトリの外にあるので、席でもサインインしたままです。

`cli-config.json` の拒否リスト (`permissions.deny`) は、席の種類で決まります。

| 席の種類 | 拒否リスト |
| --- | --- |
| `readonly` | `Write(**)`、`Shell(*)`、`WebFetch(*)`、`Mcp(*:*)` |
| `write` | なし |

`--force` を付けるので、拒否リストにないツールは確認なしで動きます。`write` の席の拒否リストは空なので、`~/.cursor/cli-config.json` に書いた自分の設定は席に効きません。`readonly` の席にも `--mode ask` や `--mode plan` は使いません。ask モードではモデルが自分で書き込みを断りましたが、クライアントが書き込みを止めるかどうかは確かめていないためです。

### 進み具合を見る

`opencode:` と `cursor:` の席は、クライアントが出すイベントを 1 行 1 つの JSON で、作業ディレクトリの `.seat-events-<runner>-<model>.jsonl` に届いた順に書きます。`<runner>` と `<model>` はエントリの `runner` とモデル ID で、モデル ID の `/` は `+` に置き換えます。たとえば `opencode:opencode/glm-5.3-flash-free` の席は `.seat-events-opencode-opencode+glm-5.3-flash-free.jsonl` に書きます。ファイルはエントリごとに分かれるので、エントリの違う席が同じ作業ディレクトリで動いても、互いのログを消しません。席が動いている間にこのファイルを読めば、どのツールを使ったかなど、席の進み具合がわかります。ファイルは、同じエントリの席を起動するたびに空から書き直します。`cursor:` の席では、拒否されたツール呼び出しの結果に `permissionDenied` か `writePermissionDenied` が入ります。

```sh
tail -f <workdir>/.seat-events-<runner>-<model>.jsonl
```

`.seat-events-*.jsonl` はログです。席の成果物ではないので、取り込みやコミットに含めないでください。

作業ディレクトリに書き込めないときや、モデル ID が長すぎてファイル名の上限を超えるときは、ログを開けません。そのとき `seat_runner.py` は、クライアントのプロセスグループ全体を終了させ、標準エラー出力に 1 行のメッセージを書き、終了コード 1 で終わります。

### 時間切れ

席は既定で 1800 秒 (30 分) を過ぎると止まります。`seat_runner.py` は子プロセスのプロセスグループ全体を終了させ、標準エラー出力にメッセージを書き、終了コード 124 で終わります。上限を変えるときは、環境変数 `SEAT_TIMEOUT` に秒数を入れます。

```sh
SEAT_TIMEOUT=600 <seat_runner.py のパス> readonly opencode:opencode/glm-5.3-flash-free <workdir> <prompt-file> session
```

### 終了コード

| 終了コード | 意味 |
| --- | --- |
| 0 | 席が最後の応答を返しました。応答は標準出力にあります。 |
| 124 | 時間切れで止めました。 |
| 2 | 引数が不正です。エントリの形が違う、作業ディレクトリがない、`opencode` か `cursor-agent` が見つからない、などです。 |
| 127 | `pi` コマンドが見つからないなど、クライアントを起動できませんでした。 |
| そのほかの 0 以外 | 席が失敗しました。OpenCode の `error` イベントがあった、Cursor の `result` イベントがないかエラーを示していた、応答が空だった、進み具合のログを開けなかった、またはクライアントが 0 以外で終わった場合です。 |

外部の席をしばらく止めるときは、プラグインを無効にします。

```sh
claude plugin disable pstack-external-seats@hashi-yu-plugins
```

既定値そのものを変えるときは、`plugins/pstack-external-seats/.claude-plugin/plugin.json` の `userConfig.external_models.default` を書き換え、[プラグインを更新する](maintenance.md#プラグインを更新する) の手順で配ります。
