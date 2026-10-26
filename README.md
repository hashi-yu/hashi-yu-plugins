# pstack-external-seats

pstack の arena、architect、interrogate のパネルに、Claude 以外のモデルの席を足す Claude Code プラグインです。足すモデルは設定項目 `external_models` で決まり、既定では OpenCode Go の 3 モデルです（「外部モデルを変える」を参照）。どれも OpenCode Go にサインインした Pi で動きます。

pstack 本体 ([michael-denyer/pstack-claude](https://github.com/michael-denyer/pstack-claude)) には手を入れません。本体は `/plugin update` だけで最新版に追従できます。

## しくみ

セッションの開始時と再開時、`/clear` の後、コンパクションの後に、SessionStart フックが `plugins/pstack-external-seats/hooks/external-seats.md` を出力します。Claude Code はフックの出力をセッションのコンテキストに入れます。pstack も同じ方法で poteto-mode の指示を入れています。

`external-seats.md` の中の `{{PI_RUNNER}}` は、フックが出力するときに `scripts/pi-runner.sh` の絶対パスに置き換わります。`pi-runner.sh` は 1 席分のモデルを Pi で実行するスクリプトです。

このプラグインを有効にしたプロジェクトでは、どのプロジェクトでもルールが入ります。ユーザースコープでインストールすると、すべてのプロジェクトが対象になります。

## 前提

- pstack プラグインがインストールされていること。このプラグインは pstack のパネルに席を足すだけで、単体では何もしません。
- `pi` コマンドが `PATH` にあり、OpenCode Go にサインインしていること。

## インストールする

このリポジトリは非公開です。Claude Code はマーケットプレイスを HTTPS で取得するので、git が github.com の HTTPS 認証を使える状態にしておきます。`gh` を使うなら、`gh auth login` のあとに `gh auth setup-git` を一度実行します。

1. マーケットプレイスを追加します。

	```sh
	claude plugin marketplace add hashi-yu/pstack-external-seats
	```

2. プラグインをインストールします。

	```sh
	claude plugin install pstack-external-seats@hashi-yu-plugins
	```

3. Claude Code を再起動します。

1 つのプロジェクトだけで使うときは、手順 1 と 2 のコマンドに `--scope project` を付けて、そのプロジェクトのディレクトリで実行します。

プロジェクトの `CLAUDE.md` に `## External seats on pstack panels` の節がある場合は、その節と `.claude/scripts/pi-runner.sh` を削除してください。残すと同じルールが 2 回入り、それぞれ別の `pi-runner.sh` を指します。

## 外部モデルを変える

外部の席に座るモデルは、プラグインの設定項目 `external_models` で決まります。値は、Pi のモデル ID (`provider/model`) をカンマで区切った並びです。モデル 1 つにつき、パネルに外部の席が 1 つ加わります。リポジトリを編集する必要はありません。

既定値は次の 3 つです。

- `opencode-go/deepseek-v4.1-flash`
- `opencode-go/glm-5.3-flash`
- `opencode-go/grok-4.7`

値を変えるには、Claude Code の `/config` パネルで **External models** の行を編集します。シェルからは次のように変えます。

	```sh
	echo '{"external_models": "opencode-go/kimi-k3, opencode-go/grok-4.7"}' |
	  claude plugin configure pstack-external-seats@hashi-yu-plugins --values-stdin
	```

変更は次に始まるセッションから効きます。使えるモデル ID は `pi --list-models` で調べます。値を空にすると既定値に戻ります。`provider/model` の形でない値が 1 つでもあると、セッション開始フックがエラーで止まり、ルールは注入されません。

外部の席をしばらく止めるときは、プラグインを無効にします。

	```sh
	claude plugin disable pstack-external-seats@hashi-yu-plugins --scope project
	```

既定値そのものを変えるときは、`plugins/pstack-external-seats/.claude-plugin/plugin.json` の `userConfig.external_models.default` を書き換え、次の「プラグインを更新する」の手順で配ります。

## プラグインを更新する

フック、ルール、スクリプト、既定値のどれかを変えたときの手順です。

1. `plugins/pstack-external-seats/.claude-plugin/plugin.json` と `.claude-plugin/marketplace.json` の `version` を、同じ新しい値に上げます。
2. 変更をコミットして push します。
3. マーケットプレイスとプラグインを更新します。

	```sh
	claude plugin marketplace update hashi-yu-plugins
	claude plugin update pstack-external-seats@hashi-yu-plugins
	```

4. Claude Code を再起動します。

## 上流の変更を見張る

`.github/workflows/upstream-watch.yml` は毎週月曜 0:00 (UTC) に動きます。Actions タブから `workflow_dispatch` で手動でも実行できます。手動実行では `since` に基点のコミット SHA を指定できます。

ワークフローは `tools/upstream_check.py` を実行します。このスクリプトは、`upstream-watch.json` の `reviewed` (最後に確認した上流のコミット) から上流の `main` の先頭までの差分を調べます。結果は次の 3 つのどれかです。

| 結果 | 終了コード | 条件 | ワークフローの動き |
| --- | --- | --- | --- |
| 新しいコミットなし | 0 | 先頭が `reviewed` から進んでいない。 | 何もしません。 |
| 要確認 | 10 | 新しいコミットがあり、要確認の条件に 1 つ以上当たる。 | issue を開くか、開いている issue を更新します。 |
| 確認不要 | 11 | 新しいコミットがあり、要確認の条件に 1 つも当たらない。 | `reviewed` を先頭に進めて push します。 |

エラーのときの終了コードは 2 です。

### 要確認の条件

次のどれかに当たると、結果は要確認になります。

- 重なりの可能性。`overlap_keywords` のどれかが、差分の追加行に出てきました。大文字と小文字は区別しません。上流がこのアドオンと同じ機能を持ち始めたかもしれません。
- 依存の破損。`roles` に書いたロールのどれかが、上流の先頭の `roles_file` (`plugins/pstack/models.json`) のロール一覧にありません。`roles_file` が上流にないときと、読めないときも依存の破損です。このアドオンのルールは、`roles` のロールのパネルに席を足します。
- 未検査の差分。GitHub の API がコミット一覧かファイル一覧を上限で切りました。または、差分を返さなかったファイルがあります。検査していない変更に何があるかわからないので、要確認にします。

`dependencies` に書いたパスの下のファイルが変わると、その一覧も報告に載ります。これは参考情報です。これだけでは要確認になりません。

### 確認不要なら基点が自動で進む

結果が確認不要のとき、ワークフローは `--advance-if-quiet` で `upstream-watch.json` の `reviewed` を先頭のコミット SHA に書き換えます。続けて `github-actions[bot]` として `upstream-watch.json` をコミットし、`main` に push します。コミットメッセージには新しい先頭の短い SHA が入ります。

基点が進むので、次の実行は前回の先頭より後の差分だけを調べます。比較の範囲が実行のたびに広がり続けることはなく、API の 300 ファイルの上限にも届きにくくなります。

次の場合、ワークフローは基点を進めません。

- 結果が要確認のとき。issue に対応した後で、自分で進めます。
- `since` を指定した手動実行のとき。指定した範囲は調査用で、確認済みの印ではありません。
- `main` 以外のブランチから手動実行したとき。

要確認のとき、ワークフローは `upstream-watch` ラベルの issue に報告を書きます。開いている issue があればその本文を書き換え、なければ新しく作ります。開いている issue は常に 1 件だけです。

### 手元で確認する

リポジトリのルートで次を実行します。`gh` にログインしている必要があります。

```sh
python3 tools/upstream_check.py
```

フラグを付けなければ、報告を表示するだけで `upstream-watch.json` は変わりません。

## issue に対応する

1. issue の「判定」に書かれた理由と、その理由の節を読みます。上流の差分も確認します。
2. 次のどれにするか決めます。
	- 上流を採用する。上流の機能で足りるなら、このアドオンの該当部分を削除します。
	- アドオンを直す。上流の変更でルールが合わなくなったら、`external-seats.md` か `pi-runner.sh` を直します。この場合は「外部モデルを変える」と同じ手順でバージョンを上げます。
	- 無視する。このアドオンに関係のない変更です。
3. リポジトリのルートで次を実行します。

	```sh
	python3 tools/upstream_check.py --mark-reviewed
	```

	新しいコミットがあれば、`upstream-watch.json` の `reviewed` が実行した時点の上流の先頭に変わります。

4. 表示された範囲の終わりが issue の範囲の終わりと違うときは、issue の後に上流が進んでいます。増えたコミットも、表示された報告で確認します。
5. `upstream-watch.json` をコミットして push します。
6. issue を閉じます。

`--mark-reviewed` は、`reviewed` がすでに先頭と同じなら何も書きません。何度実行しても結果は同じです。

`reviewed` を変えずに issue を閉じると、次の実行で同じ範囲の issue がまた作られます。
