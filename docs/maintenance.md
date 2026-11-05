# 運用

このリポジトリの保守の手順です。

## プラグインを更新する

フック、ルール、スクリプト、既定値のどれかを変えたときの手順です。

1. 変えたプラグインの `plugins/<プラグイン名>/.claude-plugin/plugin.json` と、`.claude-plugin/marketplace.json` にあるそのプラグインの `version` を、同じ新しい値に上げます。`<プラグイン名>` は `pstack-external-seats` です。
2. 変更をコミットして push します。
3. マーケットプレイスとプラグインを更新します。

	```sh
	claude plugin marketplace update hashi-yu-plugins
	claude plugin update <プラグイン名>@hashi-yu-plugins
	```

4. Claude Code を再起動します。

クラウドと Projects の環境には、この手順の変更が届きません。`seat_runner.py` か `hooks/external-seats.md` を変えたときは、[Setup script を作り直す](cloud.md#setup-script-を作り直す) の手順も行います。

## 上流の変更を見張る

`.github/workflows/upstream-watch.yml` は毎週月曜 0:00 (UTC) に動きます。Actions タブから `workflow_dispatch` で手動でも実行できます。手動実行では `since` に基点のコミット SHA を指定できます。

ワークフローは `tools/upstream_check.py` を実行します。このスクリプトは、`upstream-watch.json` の `reviewed` (最後に確認した上流のコミット) から上流の `main` の先頭までの差分を調べます。結果は次の 3 つのどれかです。

| 結果 | 終了コード | 条件 | ワークフローの動き |
| --- | --- | --- | --- |
| 新しいコミットなし | 0 | 先頭が `reviewed` と同じ。 | 何もしません。 |
| 要確認 | 10 | 先頭が `reviewed` と違い、要確認の条件に 1 つ以上当たる。 | issue を開くか、開いている issue を更新します。 |
| 確認不要 | 11 | 先頭が `reviewed` と違い、要確認の条件に 1 つも当たらない。 | `reviewed` を先頭に進めて push します。 |

エラーのときの終了コードは 2 です。

### 要確認の条件

次のどれかに当たると、結果は要確認になります。

- 履歴外の基点。`reviewed` が上流の `main` の履歴にありません。GitHub の API が返す比較の status が `behind` か `diverged` です。または、比較の API が、基点と先頭に共通の祖先がないと答えました。上流で履歴が書き換えられたかもしれません。新しいコミットがなくても要確認になります。共通の祖先がないときは、API がコミットもファイルも返さないので、依存ファイル、キーワード、コミットは検査しません。それぞれの節には、検査していないと書きます。この理由には節がありません。報告の冒頭の「注意」と比較リンクで、上流の履歴を確かめます。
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
	- アドオンを直す。上流の変更でルールが合わなくなったら、`external-seats.md` か `seat_runner.py` を直します。この場合は「プラグインを更新する」の手順でバージョンを上げます。
	- 無視する。このアドオンに関係のない変更です。
3. リポジトリのルートで次を実行します。

	```sh
	python3 tools/upstream_check.py --mark-reviewed
	```

	先頭が `reviewed` と違えば、`upstream-watch.json` の `reviewed` が実行した時点の上流の先頭に変わります。

4. 表示された範囲の終わりが issue の範囲の終わりと違うときは、issue の後に上流が進んでいます。増えたコミットも、表示された報告で確認します。
5. `upstream-watch.json` をコミットして push します。
6. issue を閉じます。

`--mark-reviewed` は、`reviewed` がすでに先頭と同じなら何も書きません。何度実行しても結果は同じです。

`reviewed` を変えずに issue を閉じると、次の実行で同じ範囲の issue がまた作られます。

## pstack-track を戻す

pstack-track は `main` から外し、コードを `feat/track` ブランチに残しています。使うときは、`main` から外した PR ([#52](https://github.com/hashi-yu/hashi-yu-plugins/pull/52)) を revert します。
