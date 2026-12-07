# hashi-yu-plugins

pstack と一緒に使う Claude Code プラグインのマーケットプレイスです。

配っているプラグインは `pstack-external-seats` です。pstack の arena、architect、interrogate のパネルに、Claude 以外のモデルの席を足します。既定の席は、OpenCode で動く無料モデル 2 つと、Cursor CLI で動く Grok 1 つです。席のモデルは `/seats` で変えられます。

席を動かすクライアントは OpenCode、Pi、DeepSeek Harness（`dsh`）、Cursor CLI、Codex、Antigravity（`agy`）です。プラグインの設定 `role_seats` を使うと、`feature, refactoring` や `thermos reviewers` など、`pstack-models.md` のどの行も Claude から外部の席に切り替えられます。書き方は `feature, refactoring=codex:gpt-6.1-sol; thermos reviewers=agy:gemini-4-neon-high dsh:deepseek-official/deepseek-pro` です。

pstack 本体 ([michael-denyer/pstack-claude](https://github.com/michael-denyer/pstack-claude)) には手を入れません。本体は `/plugin update` だけで最新版に追従できます。

席の動き方と運用の手順は [docs/](docs/) にあります。

## 他のリポジトリで使う

pstack 本体と外部の席を、1 つのリポジトリだけで使えるようにします。設定は commit されないファイルにだけ書くので、他の人と共有しているリポジトリでも使えます。

対象のリポジトリで Claude Code に「hashi-yu/hashi-yu-plugins を使って、このリポジトリで pstack を使えるようにして」と頼みます。Claude が手順 1〜4 を実行します。手順 5 は人が行います。

### 前提

- git が github.com の HTTPS 認証を使えること。このリポジトリは非公開です。`gh` を使うなら、`gh auth login` のあとに `gh auth setup-git` を一度実行します。
- `python3` が `PATH` にあること。
- 席のクライアントが入っていること。既定の席には OpenCode v2 と Cursor CLI が要ります。Cursor CLI には `cursor-agent login` でサインインします。`pi:` の席には `pi`、`codex:` には Codex、`agy:` には Antigravity CLI、`dsh:` には DeepSeek Harness が要ります。`dsh:` の席は、起動した環境に API キーが要ります（`dsh:opencode-go/...` なら `OPENCODE_API_KEY`、`dsh:deepseek-official/...` なら `DEEPSEEK_API_KEY`）。クライアントがない席は失敗し、パネルは残りの席で続きます。

### 手順

1. マーケットプレイスを追加します。追加先はユーザー単位の設定です。追加済みでも、そのまま実行できます。

	```sh
	claude plugin marketplace add michael-denyer/pstack-claude
	claude plugin marketplace add hashi-yu/hashi-yu-plugins
	```

2. リポジトリのルートで、2 つのプラグインをインストールします。設定は `.claude/settings.local.json` に入ります。入っているプラグインは何も変わりません。`1 userConfig option not yet set` と出ても、既定の席で動きます。

	```sh
	claude plugin install pstack@pstack-claude --scope local
	claude plugin install pstack-external-seats@hashi-yu-plugins --scope local
	```

3. リポジトリのルートの `CLAUDE.local.md` に、次の行を足します。

	```
	@~/.claude/pstack-models.md
	```

4. 3 つのパスを git の対象から外します。`.git/info/exclude` に書くので、共有の `.gitignore` は変わりません。

	```sh
	ex="$(git rev-parse --git-path info/exclude)"
	for p in CLAUDE.local.md .audit/ .claude/settings.local.json; do
		grep -qxF "$p" "$ex" || echo "$p" >> "$ex"
	done
	```

5. そのリポジトリで Claude Code を起動し直します。プラグインは次のセッションから読み込まれます。外部ファイルの読み込みを承認するダイアログが出たら、許可します。許可しないと、arena などの席は pstack の既定のモデルで動きます。

`~/.claude/pstack-models.md` がないときは、起動し直したあとに `/setup-pstack` で作り、もう一度起動し直します。

`claude plugin list` に `pstack@pstack-claude` と `pstack-external-seats@hashi-yu-plugins` が出れば、2 つとも入っています。外部の席のモデルはユーザー単位の設定に保存されているので、どのリポジトリでも同じモデルを使います。

## クラウドと Projects で使う

Projects のスレッドとクラウドセッションには、上の手順で入れたプラグインが届きません。[docs/cloud.md](docs/cloud.md) の手順で cloud environment を作ります。
