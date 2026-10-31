// Records as pstack writes them, trimmed from live sessions, shared by the pure and the engine tests.

export const NOW = new Date(2026, 9, 27, 18, 0).getTime()

// Step 5 left open, so the task is still in progress.
export const TWO_ROUNDS = `# 作業の見える化 /track の試作 (Prototype playbook)
目的: いま何のタスクのどの段階かを、ひと目で分かるようにする
開始: 2026-10-27 12:02
依頼: pstack の動きを図で見せる mod を試作する
決めたこと: 文章でなく図で示す · 全部日本語

- [x] 1. Scope the decision the prototype exists to make.
  decision: which figure shows what the session is doing.
- [x] 2. Gather references when the design space is open.
  skip: the operator set the direction.
- [x] 3. Build throwaway in an isolated scratch dir.
- [x] 4. When comparing alternatives, build them behind one switcher.
- [ ] 5. Verify on the matching surface.
- [ ] 6. Present alternatives, tradeoffs, and a recommendation.

## Task

### 第 1 回 12:02
依頼: playbook トラッカーを試作する
目的: 見ただけで何をしているかが分かる図を作る
- [x] 試作の mod /track を作る
  記号のレールと木の 2 案。状況は .audit の記録から読む
- [x] Operator: 本番のセッションで /track を開いて判断する
  あなた: 見ても何が何だか分からない

### 第 2 回 12:12
依頼: 表示と説明を増やして分かりやすくする
目的: 記号と略語の意味を、図の中で読めるようにする
- [x] 日本語の見出しと凡例を足す
- [ ] Operator: 詳しい表示を見て判断する
`

export const THEIRS = TWO_ROUNDS.replace('# 作業の見える化 /track の試作', '# 別のセッションの作業')

export const NOTED = TWO_ROUNDS.replace('- [x] 日本語の見出しと凡例を足す', '- [x] 日本語の見出しと凡例を足す\n  見出しは「いま」と「次」にした')
export const THREE_ROUNDS = `${NOTED}
### 第 3 回 12:20
依頼: 回ごとのやることを分けて見せる
- [ ] 押した回のやることだけを出す
  ほかの回のやることは畳む
- [ ] ほかの回の見出しを薄くする
- [ ] Operator: 回を切り替えて判断する
`

export const NO_ROUNDS = `# 外部モデルを選択式にできるかの調査 (Investigation playbook)
目的: config で外部モデルを一覧から選べるかを調べる
開始: 2026-10-27 09:44

- [x] 1. Route through the how skill.
- [x] 2. Throughput checkpoint stays one line.
- [ ] 3. Produce the how-shaped output.
- [ ] 4. Apply the unslop skill to the reply.

## Task
- [x] multiple:true の値がフックにどう届くかを調べる
  配列はカンマでつないだ文字列で届く
- [ ] 各クライアントのモデル一覧を数える
`

export const STOPPED = '中止: README の手順に切り替えた (readme-setup)'
export const STOPPED_NO_ROUNDS = NO_ROUNDS.replace('開始: 2026-10-27 09:44', `開始: 2026-10-27 09:44\n${STOPPED}`)
export const STOPPED_TWO_ROUNDS = TWO_ROUNDS.replace('決めたこと: 文章でなく図で示す · 全部日本語', `決めたこと: 文章でなく図で示す · 全部日本語\n${STOPPED}`)

export const record = (title: string, start: string, { open = false, stopped = false } = {}) => `# ${title} (Investigation playbook)
開始: ${start}${stopped ? `\n${STOPPED}` : ''}

- [x] 1. Route through the how skill.
- [${open ? ' ' : 'x'}] 2. Throughput checkpoint stays one line.
`

export const ARENA = `# 表示の案を 3 つ比べる (Arena skill)
目的: いちばん読みやすい表示の案を選ぶ
開始: 2026-10-27 17:30
依頼: /track の表示の案を arena で比べる

- [x] 1. Frame
- [x] 2. Fan out
- [ ] 3. Cross-judge
- [ ] 4. Pick
- [ ] 5. Graft
- [ ] 6. Verify
`

export const SWARM = `# TODO コメントを数える (Swarm skill)
目的: 残っている TODO の数を場所ごとに知る
開始: 2026-10-27 17:40
依頼: TODO コメントを swarm で数える

- [x] 1. Frame
- [ ] 2. Fan out
- [ ] 3. Aggregate
- [ ] 4. Report
`

export const REFACTORING = `# 表の読み込みを分ける (Refactoring playbook)
目的: 表を別のファイルから読めるようにする
開始: 2026-10-27 17:50

- [x] 1. Pin the behavior contract first.
- [x] 2. Name the structure the code is missing.
- [ ] 3. Name the target shape.
- [ ] 4. Subtract before you add.
- [ ] 5. Move in small behavior-preserving steps.
- [ ] 6. Prove behavior is unchanged on the real artifact.
- [ ] 7. Confirm the change is worth keeping.
- [ ] 8. Rebase into small ordered commits.
`

export const FEATURE = `# 細い幅のペインでレールや凡例が途中で折り返す (Feature playbook)
目的: 幅 53 桁のペインでも、項目を行の途中で分けない
開始: 2026-10-27 12:02
依頼: 右側の細い枠で /track を読めるようにする

- [x] 1. Explore the code.
- [x] 2. Design the shape.
  skip: the fix is small.
- [x] 3. Plan the work.
- [x] 4. Delegate the change.
- [ ] 5. Verify on the real surface.
- [ ] 6. Tidy the commits.
- [ ] 7. Interrogate the change.
- [ ] 8. Open a PR.

## Task

### 第 1 回 12:02
依頼: レールを段階の区切りで折り返す
- [x] レールを段階ごとに並べる

### 第 2 回 12:12
依頼: 凡例と見出しも折り返さないようにする
- [x] 凡例を記号ごとに並べる
- [ ] Operator: 幅 53 桁のペインで /track を開いて確かめる
`
export const FEATURE_DONE = FEATURE.replace(/- \[ \] (\d)\./g, '- [x] $1.')
export const FEATURE_STEPS = ['調査', '設計', '段取り', '委任', '確認', '整理', '検証', '公開']

export const playbook = (text: string, name: string) => text.replace('(Investigation playbook)', `(${name})`)
