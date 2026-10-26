# pstack-external-seats

pstack の arena、architect、interrogate のパネルに Claude 以外のモデルを 3 席足す Claude Code プラグインです。足すモデルは `opencode-go/deepseek-v4-pro`、`opencode-go/grok-4.7`、`opencode-go/kimi-k3` の 3 つです。どれも OpenCode Go にサインインした Pi で動きます。

pstack 本体 ([michael-denyer/pstack-claude](https://github.com/michael-denyer/pstack-claude)) には手を入れません。本体は `/plugin update` だけで最新版に追従できます。

## しくみ

セッションの開始時と再開時、`/clear` の後、コンパクションの後に、SessionStart フックが `plugins/pstack-external-seats/hooks/external-seats.md` を出力します。Claude Code はフックの出力をセッションのコンテキストに入れます。pstack も同じ方法で poteto-mode の指示を入れています。

`external-seats.md` の中の `{{PI_RUNNER}}` は、フックが出力するときに `scripts/pi-runner.sh` の絶対パスに置き換わります。`pi-runner.sh` は 1 席分のモデルを Pi で実行するスクリプトです。

このプラグインを有効にしたプロジェクトでは、どのプロジェクトでもルールが入ります。ユーザースコープでインストールすると、すべてのプロジェクトが対象になります。

## 前提

- pstack プラグインがインストールされていること。このプラグインは pstack のパネルに席を足すだけで、単体では何もしません。
- `pi` コマンドが `PATH` にあり、OpenCode Go にサインインしていること。

## インストールする

1. マーケットプレイスを追加します。

	```sh
	claude plugin marketplace add hashi-yu/pstack-external-seats
	```

2. プラグインをインストールします。

	```sh
	claude plugin install pstack-external-seats@hashi-yu-plugins
	```

3. Claude Code を再起動します。

プロジェクトの `CLAUDE.md` に `## External seats on pstack panels` の節がある場合は、その節と `.claude/scripts/pi-runner.sh` を削除してください。残すと同じルールが 2 回入り、それぞれ別の `pi-runner.sh` を指します。

## 外部モデルを変える

どのモデルをどのパネルに座らせるかは、`plugins/pstack-external-seats/hooks/external-seats.md` だけで決まります。

1. `external-seats.md` を編集します。モデル ID は Pi に渡す ID (`opencode-go/kimi-k3` など) で書きます。
2. `plugins/pstack-external-seats/.claude-plugin/plugin.json` と `.claude-plugin/marketplace.json` の `version` を、同じ新しい値に上げます。
3. 変更をコミットして push します。
4. マーケットプレイスとプラグインを更新します。

	```sh
	claude plugin marketplace update hashi-yu-plugins
	claude plugin update pstack-external-seats@hashi-yu-plugins
	```

5. Claude Code を再起動します。

## 上流の変更を見張る

`.github/workflows/upstream-watch.yml` は毎週月曜 0:00 (UTC) に動きます。Actions タブから `workflow_dispatch` で手動でも実行できます。手動実行では `since` に基点のコミット SHA を指定できます。

ワークフローは `tools/upstream_check.py` を実行します。このスクリプトは、`upstream-watch.json` の `reviewed` (最後に確認した上流のコミット) と上流の `main` の先頭を比べ、結果を 2 種類に分けて報告します。

- 依存ファイルの変更。`dependencies` に書いたパスの下のファイルが変わったことを示します。このアドオンのルールが壊れたかもしれません。
- 重なりの可能性。`overlap_keywords` のどれかが、上流の差分の追加行に出てきたことを示します。大文字と小文字は区別しません。上流がこのアドオンと同じ機能を持ち始めたかもしれません。

新しいコミットがあると、ワークフローは `upstream-watch` ラベルの issue に報告を書きます。開いている issue があればその本文を書き換え、なければ新しく作ります。開いている issue は常に 1 件だけです。新しいコミットがなければ何もしません。

手元で確認するには、リポジトリのルートで次を実行します。`gh` にログインしている必要があります。

```sh
python3 tools/upstream_check.py
```

終了コードは、新しいコミットがなければ 0、あれば 10、エラーなら 2 です。

## issue に対応する

1. issue の「依存ファイルの変更」と「重なりの可能性（キーワード）」を読み、上流の差分を確認します。
2. 次のどれにするか決めます。
	- 上流を採用する。上流の機能で足りるなら、このアドオンの該当部分を削除します。
	- アドオンを直す。依存ファイルの変更でルールが合わなくなったら、`external-seats.md` か `pi-runner.sh` を直します。この場合は「外部モデルを変える」と同じ手順でバージョンを上げます。
	- 無視する。このアドオンに関係のない変更です。
3. `upstream-watch.json` の `reviewed` を、issue に書かれた新しい先頭のコミット SHA に変えます。
4. 変更をコミットして push します。
5. issue を閉じます。

`reviewed` を変えずに issue を閉じると、次の実行で同じ範囲の issue がまた作られます。
