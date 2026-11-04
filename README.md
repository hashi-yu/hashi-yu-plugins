# hashi-yu-plugins

pstack と一緒に使う Claude Code プラグインを配る、マーケットプレイス `hashi-yu-plugins` のリポジトリです。

- pstack-external-seats は、pstack の arena、architect、interrogate のパネルに、Claude 以外のモデルの席を足します。この文書の大半は、このプラグインの説明です。
- pstack-track は `main` から外し、コードを `feat/track` ブランチに残しています。使うときは、`main` から外した PR を revert します。

pstack-external-seats が足すモデルは、設定項目 `external_models` で決まります（「外部モデルを変える」を参照）。各席は、OpenCode、Pi、Cursor CLI のうち、設定で選んだクライアントで動きます。既定では、OpenCode で動く無料モデル 2 つと、Cursor CLI で動く Grok 1 つです。

pstack 本体 ([michael-denyer/pstack-claude](https://github.com/michael-denyer/pstack-claude)) には手を入れません。本体は `/plugin update` だけで最新版に追従できます。

## 別のリポジトリで pstack 一式を使う

この手順で、pstack 本体と外部の席の 2 つを、1 つのリポジトリだけで使えるようにします。インストールは `local` スコープで行い、設定は commit されないファイルにだけ書きます。そのため、他の人と共有しているリポジトリでも使えます。

Claude Code のエージェントは、この節を読んで手順 1〜4 を実行できます。対象のリポジトリで「hashi-yu/hashi-yu-plugins を使って、このリポジトリで pstack を使えるようにして」と頼みます。手順 5 は人が行います。

1. `claude plugin marketplace list` を実行します。`pstack-claude` と `hashi-yu-plugins` のうち、一覧にないものを追加します。

	```sh
	claude plugin marketplace add michael-denyer/pstack-claude
	claude plugin marketplace add hashi-yu/hashi-yu-plugins
	```

2. リポジトリのルートで、2 つのプラグインをインストールします。設定は `.claude/settings.local.json` に入ります。すでに入っているプラグインは、何も変えずに終わります。

	```sh
	claude plugin install pstack@pstack-claude --scope local
	claude plugin install pstack-external-seats@hashi-yu-plugins --scope local
	```

3. リポジトリのルートの `CLAUDE.local.md` に、次の行を足します。Claude Code は、このファイルを `CLAUDE.md` と一緒に読み込みます。`~/.claude/pstack-models.md` がなければ、先に `/setup-pstack` で作ります。

	```
	@~/.claude/pstack-models.md
	```

4. 3 つのファイルを git の対象から外します。`.git/info/exclude` に書くので、共有の `.gitignore` は変わりません。

	```sh
	ex="$(git rev-parse --git-path info/exclude)"
	for p in CLAUDE.local.md .audit/ .claude/settings.local.json; do
		grep -qxF "$p" "$ex" || echo "$p" >> "$ex"
	done
	```

5. そのリポジトリで Claude Code を起動し直します。外部ファイルの読み込みを承認するダイアログが出たら、許可します。許可しないと `pstack-models.md` が読み込まれず、arena などの席は pstack の既定のモデルで動きます。

`claude plugin list` に `pstack@pstack-claude` と `pstack-external-seats@hashi-yu-plugins` が出れば、2 つとも入っています。外部の席のモデルはユーザー単位の設定に保存されているので、どのリポジトリでも同じモデルを使います。
