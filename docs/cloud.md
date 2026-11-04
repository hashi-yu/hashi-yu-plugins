# クラウドと Projects で使う

Claude Code の Projects のスレッドとクラウドセッションで、pstack と外部の席を使う手順です。どちらも cloud environment の中で動きます。手元のプラグインの設定とフックは届きません。そこで、pstack は claude.ai のアカウントに足し、残りは環境の Setup script が置きます。

Setup script が置くものは次のとおりです。

- `/opt/pstack-seats/seat_runner.py` は席の runner です。このリポジトリは非公開で Setup script から clone できないので、script に本文を埋め込みます。
- `~/.claude/CLAUDE.md` には、pstack の表と外部の席のルールが入ります。クラウドでは `@~/.claude/pstack-models.md` の読み込みが効きません。
- OpenCode v2 と Cursor CLI は席のクライアントです。

席の並びは `tools/cloud_setup.py` の `SEATS` で決まります。手元の `external_models` と `/seats` はクラウドに届きません。

## pstack を claude.ai に足す

1. [Customize > Plugins](https://claude.ai/customize/plugins) で **Add > Add marketplace** を押し、`michael-denyer/pstack-claude` を入れます。
2. 一覧の pstack を選び、**Add** を押します。
3. Project の **Project settings > Plugins** で pstack を追加します。

Setup script は pstack を置きません。`~/.claude/skills/` に同じ名前のプラグインがあると、同期された pstack は読み込まれないからです。

## 環境を作る

先に次の 3 つを用意します。

- `~/.claude/pstack-models.md`。ないときは `/setup-pstack` で作ります。
- OpenCode Go の API キー。
- Cursor のユーザー API キー。[Cursor Dashboard の API Keys](https://cursor.com/dashboard/api) で作ります。

手順は次のとおりです。

1. [claude.ai/code](https://claude.ai/code) の新しいセッションの画面で、メッセージ欄の下の一番左の操作を押します。
2. メニューの一番下の **New environment** を押します。
3. **Network access** を **Custom** にして、**Allowed domains** に次の 5 行を書きます。

	```
	opencode.ai
	models.opencode.ai
	cursor.com
	downloads.cursor.com
	*.cursor.sh
	```

4. **Also include default list of common package managers** にチェックを入れます。OpenCode のインストーラーは `registry.npmjs.org` から本体を取ります。
5. **Environment variables** に次の 2 行を書き、`=` の後ろに鍵を入れます。

	```
	OPENCODE_API_KEY=
	CURSOR_API_KEY=
	```

6. このリポジトリのルートで次を実行します。script がクリップボードに入ります。

	```sh
	python3 tools/cloud_setup.py | pbcopy
	```

7. **Setup script** に貼ります。
8. **Add environment** を押します。

鍵は環境変数に入るので、席から読めます。書き込みの席は許可の確認なしで動きます。

## 環境を選ぶ

- Projects のスレッドは、**Project settings > Environment** で環境を選びます。
- クラウドセッションは、新しいセッションの画面の環境の切り替えで選びます。

環境の変更は、次に始めるスレッドとセッションから効きます。

## 動いていることを確かめる

新しいスレッドかセッションで、次の 3 つを頼みます。

1. `cat /root/cloud-setup.txt` の結果を見せてもらいます。`FAIL` の行がなければ、Setup script の手順は全部通っています。
2. `claude plugin list` の結果を見せてもらいます。`pstack@synced` が loaded と出れば、pstack は届いています。スレッドを始めた直後は `/` の一覧に出ないことがあります。そのときは少し待って見直します。
3. `/pstack:interrogate` を `README.md` だけに実行し、席ごとのエントリと終了コードを表で見せてもらいます。

## Setup script を作り直す

次のどれかを変えたら、[環境を作る](#環境を作る)の手順 6 と 7 をやり直します。

- `seat_runner.py`
- `hooks/external-seats.md`
- `~/.claude/pstack-models.md`
- `tools/cloud_setup.py` の `SEATS`

環境のキャッシュは約 7 日で切れ、そのとき Setup script がもう一度動きます。OpenCode と Cursor CLI は、そのときの最新版になります。pstack は claude.ai から同期します。

## エラーに対応する

| 出る文 | 意味 | 対応 |
| --- | --- | --- |
| `The provided API key is invalid` | Cursor CLI は、鍵の交換が 4xx で終わるとこの文を出します。鍵の誤りとは限りません。 | 下のコマンドで HTTP の番号を見ます。 |
| `provider.free-limit` | 無料の席が上限に当たりました。手元で動く席でも、クラウドでは当たることがあります。 | `opencode-go/` の席を使います。 |
| `Standalone server exited before reporting readiness` | OpenCode の席を同時に起動すると、データベースのロックで片方が起動できません。`seat_runner.py` は 3 回まで起動し直します。3 回とも起動できなかったときに、この文が出ます。 | パネルは残りの席で続きます。その席だけ `seat_runner.py` で実行し直します。 |
| `Insufficient account funds` | `opencode/` の有料の席は Zen の残高を使います。Go の鍵では動きません。 | `opencode-go/` の席を使います。 |

Cursor の鍵の交換は、次のコマンドで確かめます。`200` なら鍵は正しいです。`401` なら環境変数の値が違います。ほかの番号なら、ネットワークの設定を見ます。

```sh
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://api2.cursor.sh/auth/exchange_user_api_key -H "Authorization: Bearer $CURSOR_API_KEY" -H 'Content-Type: application/json' -d '{}'
```

## 確かめた範囲

2026-11-05 に、Projects のスレッドで次を確かめました。Claude Code は 2.1.318、OpenCode は v2.2.5 です。

- claude.ai に足した pstack が `pstack@synced` として loaded になり、skill が `/` の一覧に出た。
- 同期された pstack で `/pstack:interrogate` が動いた。Claude の 2 席と外部の 2 席が完走し、OpenCode の席が 1 つ、同時起動の失敗で落ちた。
- Go の Grok の席と Cursor の席が、`write` でファイルを書いた。

次は確かめていません。

- Projects でないクラウドセッションに、同期された pstack が届くか
- `hashi-yu/pstack-lab` 以外のリポジトリ
- `write` の席を使う `arena`、`architect`、`interrogate` のパネル全体
