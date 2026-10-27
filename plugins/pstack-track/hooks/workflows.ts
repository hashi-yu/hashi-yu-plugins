export type StepInfo = { short: string; what: string }
export type WorkflowInfo = { name: string; summary: string; steps?: readonly StepInfo[] }

// tools/workflow_check.py reads everything after the = as one JSON object.
export const WORKFLOWS: Record<string, WorkflowInfo> = {
  "Feature": {
    "name": "機能追加",
    "summary": "新しい機能を作って組み込む",
    "steps": [
      { "short": "調査", "what": "関係する仕組みを調べる" },
      { "short": "設計", "what": "型や構造を先に決める" },
      { "short": "段取り", "what": "並行できる作業を見積もる" },
      { "short": "委任", "what": "サブエージェントに実装させる" },
      { "short": "確認", "what": "実際の画面で動きを確かめる" },
      { "short": "整理", "what": "コミットを小さく並べる" },
      { "short": "検証", "what": "必要なら複数のモデルで攻める" },
      { "short": "公開", "what": "PR を開く、または push する" }
    ]
  },
  "Prototype": {
    "name": "試作",
    "summary": "使い捨てで作って、方針を決める",
    "steps": [
      { "short": "範囲", "what": "試作で何を決めるかを絞る" },
      { "short": "参考", "what": "先行例を集める" },
      { "short": "作成", "what": "使い捨ての試作を作る" },
      { "short": "比較", "what": "案を切り替えて比べる" },
      { "short": "確認", "what": "実際の画面で確かめる" },
      { "short": "決定", "what": "結果を見せて、進め方を決める" }
    ]
  },
  "Investigation": {
    "name": "調査",
    "summary": "調べて答える。コードは変えない",
    "steps": [
      { "short": "調査", "what": "仕組みを調べる" },
      { "short": "見積", "what": "手分けが要るかを見積もる" },
      { "short": "回答", "what": "根拠付きで答えをまとめる" },
      { "short": "推敲", "what": "文章を読みやすく直す" }
    ]
  },
  "Bug fix": {
    "name": "不具合修正",
    "summary": "不具合を再現して直す",
    "steps": [
      { "short": "再現", "what": "不具合を同じ画面で再現する" },
      { "short": "原因", "what": "最初に壊れた場所を突き止める" },
      { "short": "修正", "what": "原因の場所を直す" },
      { "short": "確認", "what": "直ったことを確かめる" },
      { "short": "整理", "what": "コミットを並べる" },
      { "short": "公開", "what": "PR を開く、または push する" }
    ]
  },
  "Refactoring": {
    "name": "作り替え",
    "summary": "動きを変えずに作りを整える",
    "steps": [
      { "short": "固定", "what": "いまの動きをテストで押さえる" },
      { "short": "構造", "what": "足りない構造に名前を付ける" },
      { "short": "目標", "what": "目指す形を決める" },
      { "short": "削除", "what": "先に要らないものを消す" },
      { "short": "移行", "what": "動きを保って少しずつ移す" },
      { "short": "確認", "what": "動きが変わらないことを確かめる" },
      { "short": "評価", "what": "読みやすくなったかを見極める" },
      { "short": "整理", "what": "コミットを並べて PR を開く" }
    ]
  },
  "Perf issue": {
    "name": "性能改善",
    "summary": "遅さを測って直す",
    "steps": [
      { "short": "基準", "what": "直す前の計測を取る" },
      { "short": "調査", "what": "仕組みを調べて仮説を立てる" },
      { "short": "修正", "what": "計測をもとに直す" },
      { "short": "比較", "what": "前後の計測を比べる" },
      { "short": "記載", "what": "計測の結果を PR に書く" },
      { "short": "公開", "what": "PR を開く、または push する" }
    ]
  },
  "Hillclimb": {
    "name": "指標改善",
    "summary": "1 つの指標を測りながら上げていく",
    "steps": [
      { "short": "調査", "what": "負荷と仕組みを調べて指標を選ぶ" },
      { "short": "計測器", "what": "測る仕組みを作って固める" },
      { "short": "記録", "what": "試したことの記録を始める" },
      { "short": "仮説", "what": "仕組みに沿って仮説を立てる" },
      { "short": "反復", "what": "仮説を 1 つずつ試す" },
      { "short": "突破", "what": "伸び悩みを越える" },
      { "short": "終了", "what": "目標に届いたら止める" },
      { "short": "公開", "what": "採った変更で PR を開く" }
    ]
  },
  "Autonomous run": {
    "name": "自走",
    "summary": "終わるまで止まらずに進める",
    "steps": [
      { "short": "条件", "what": "終わりの条件を確かめられる形で書く" },
      { "short": "待ち方", "what": "何で起きて続きをするかを決める" },
      { "short": "反復", "what": "小さく直して条件で確かめる" },
      { "short": "対処", "what": "途中で見つけた問題も片付ける" },
      { "short": "記録", "what": "毎回の結果を記録する" },
      { "short": "終了", "what": "条件を満たしたら止める" }
    ]
  },
  "Babysit": {
    "name": "PR の見守り",
    "summary": "PR をマージできる状態まで運ぶ",
    "steps": [
      { "short": "方式", "what": "見守り方を決める" },
      { "short": "先頭", "what": "いちばん下の PR だけを進める" },
      { "short": "担当", "what": "見守りが 1 人だけかを確かめる" },
      { "short": "構成", "what": "PR の積み方を変えない" },
      { "short": "順番", "what": "衝突、レビュー、CI の順に直す" },
      { "short": "判定", "what": "マージできるかをホストの判定で見る" },
      { "short": "再実行", "what": "CI の失敗を見分けてから再実行する" },
      { "short": "指摘", "what": "ボットの指摘を疑って確かめる" },
      { "short": "停止", "what": "人が決めることの手前で止まる" }
    ]
  },
  "Shipping": {
    "name": "出荷",
    "summary": "確かめた変更を順に取り込む",
    "steps": [
      { "short": "検証", "what": "PR を 1 つずつ別に確かめる" },
      { "short": "範囲", "what": "下から続けて確かめた分を選ぶ" },
      { "short": "再確認", "what": "判定がいまのコードに合うかを見直す" },
      { "short": "取込", "what": "下から 1 つずつマージする" },
      { "short": "待機", "what": "取り込み中は積み方に触らない" },
      { "short": "停止", "what": "確かめた分の上端で止める" }
    ]
  },
  "Runtime forensics": {
    "name": "実行時の診断",
    "summary": "動いている状態を調べて原因を突き止める",
    "steps": [
      { "short": "採取", "what": "動いている状態の記録を取る" },
      { "short": "絞込", "what": "記録から決め手を絞り込む" },
      { "short": "実証", "what": "仕組みを動かして確かめる" },
      { "short": "特定", "what": "ソースの該当行を突き止める" },
      { "short": "見積", "what": "手分けが要るかを見積もる" }
    ]
  },
  "Trace forensics": {
    "name": "トレース診断",
    "summary": "渡されたトレースから原因を突き止める",
    "steps": [
      { "short": "読込", "what": "形式を見分けて読み込む" },
      { "short": "変換", "what": "問い合わせできる形にする" },
      { "short": "絞込", "what": "原因を絞り込む" },
      { "short": "特定", "what": "ソースの該当行を突き止める" },
      { "short": "比較", "what": "前後のトレースを比べて確かめる" },
      { "short": "報告", "what": "根拠付きの診断を返す" }
    ]
  },
  "Visual parity": {
    "name": "見た目の一致",
    "summary": "見た目を画素単位で合わせる",
    "steps": [
      { "short": "基準", "what": "いまの見た目を撮って基準にする" },
      { "short": "約束", "what": "基準と比べる仕組みに手を入れない" },
      { "short": "移行", "what": "部品を 1 つずつ移す" },
      { "short": "比較", "what": "画像の差分で基準と比べる" },
      { "short": "公開", "what": "部品ごとに PR を開く" }
    ]
  },
  "Authoring or modifying a skill": {
    "name": "skill の作成",
    "summary": "skill を書く、または直す",
    "steps": [
      { "short": "執筆", "what": "作法に沿って skill を書く" },
      { "short": "検査", "what": "書式とリンクを確かめる" },
      { "short": "試験", "what": "必要ならテストを書く" },
      { "short": "公開", "what": "PR を開く、または push する" }
    ]
  },
  "Eval": {
    "name": "評価",
    "summary": "skill や指示の変更で動きがどう変わるかを試す",
    "steps": [
      { "short": "枠組み", "what": "試す変更と採点の基準を決める" },
      { "short": "環境", "what": "候補ごとの作業場を用意する" },
      { "short": "依頼文", "what": "ふだん通りの依頼文を 1 つ書く" },
      { "short": "並列", "what": "複数のモデルに同時に解かせる" },
      { "short": "判定", "what": "モデル名を伏せて採点させる" },
      { "short": "検証", "what": "記録から実際の動きを確かめる" },
      { "short": "精読", "what": "全員の出力を自分で読んで比べる" }
    ]
  },
  "Orchestrate": {
    "name": "統括",
    "summary": "大きな仕事を 1 つのチャットが何日もかけて進める",
    "steps": [
      { "short": "枠組み", "what": "終わりの条件と規模を決める" },
      { "short": "準備", "what": "管理の仕組みを用意する" },
      { "short": "試行", "what": "1 件を最後まで通して試す" },
      { "short": "拡大", "what": "作業者を増やして並行で進める" },
      { "short": "回収", "what": "終わった作業を集めて処理する" },
      { "short": "取込", "what": "確かめた分から取り込む" },
      { "short": "完了", "what": "全件をそろえて条件を確かめる" }
    ]
  },
  "Autopilot-full": {
    "name": "自動操縦",
    "summary": "独立した PR の列を、マージできる状態まで自動で進める",
    "steps": [
      { "short": "線引き", "what": "あなたが決める範囲を先に分ける" },
      { "short": "担当", "what": "PR ごとに担当を立てる" },
      { "short": "並行", "what": "PR を積まずに並行で進める" },
      { "short": "検証", "what": "並列の検証を 1 回かける" },
      { "short": "マージ", "what": "確かめた PR だけをマージしてもらう" },
      { "short": "監督", "what": "検査を緩める変更は自分でも確かめる" },
      { "short": "停止", "what": "止めの指示ですぐ止まる" }
    ]
  },
  "Autopilot-stack": {
    "name": "自動積み上げ",
    "summary": "変更の列を 1 本の積み重ねにして渡す",
    "steps": [
      { "short": "担当", "what": "担当に PR を積める状態まで進めさせる" },
      { "short": "一本化", "what": "積み方を変えるのは自分だけにする" },
      { "short": "追従", "what": "ずれを下から積み直す" },
      { "short": "引渡", "what": "積んだ PR を渡して触らない" }
    ]
  },
  "Session pickup": {
    "name": "引き継ぎ",
    "summary": "前の作業を引き継いで再開する",
    "steps": [
      { "short": "読込", "what": "前回の記録を読む" },
      { "short": "復元", "what": "いまの状態を組み立て直す" },
      { "short": "差分", "what": "済みと残りを分ける" },
      { "short": "振分", "what": "残りに合う進め方を選ぶ" },
      { "short": "確認", "what": "引き継いだ主張を実物で確かめる" }
    ]
  },
  "Pause safely": {
    "name": "一時停止",
    "summary": "再開できる形で作業を止める",
    "steps": [
      { "short": "区切り", "what": "安全な区切りで止める" },
      { "short": "控える", "what": "取り消せないことはしない" },
      { "short": "保存", "what": "途中の変更をコミットする" },
      { "short": "メモ", "what": "再開のためのメモを書く" },
      { "short": "保全", "what": "再開後に要るものを残す" }
    ]
  },
  "Multi-phase or multi-PR plan": {
    "name": "多段の計画",
    "summary": "何段にも分かれる仕事の計画を書く",
    "steps": [
      { "short": "判断", "what": "計画が要るかを決める" },
      { "short": "試作", "what": "迷う点を試作で決める" },
      { "short": "調査", "what": "サブエージェントで調べる" },
      { "short": "執筆", "what": "ひな形を埋めて計画を書く" },
      { "short": "推敲", "what": "文章を読みやすく直す" },
      { "short": "検査", "what": "検査スクリプトの指摘を直す" },
      { "short": "提出", "what": "計画を渡して止まる" }
    ]
  },
  "Worktree and simulator cleanup": {
    "name": "ディスク掃除",
    "summary": "使わない worktree とシミュレーターを消して空きを作る",
    "steps": [
      { "short": "棚卸し", "what": "空き容量と worktree を調べる" },
      { "short": "照合", "what": "使っているチャットと突き合わせる" },
      { "short": "確認", "what": "消す前に使われていないかを確かめる" },
      { "short": "保留", "what": "失うものがあれば止めて聞く" },
      { "short": "削除", "what": "確かめた worktree を消す" },
      { "short": "その他", "what": "シミュレーターなども片付ける" }
    ]
  },
  "Opening a PR": { "name": "PR を開く", "summary": "コミットを整えて PR を開く" },
  "Arena": {
    "name": "アリーナ",
    "summary": "同じ課題を複数の席に作らせ、いちばん良い案に良い部分を移す",
    "steps": [
      { "short": "枠組み", "what": "課題と採点の基準を決める" },
      { "short": "並列", "what": "複数の席に同時に作らせる" },
      { "short": "判定", "what": "別のモデルが候補を採点する" },
      { "short": "選定", "what": "土台にする候補を選ぶ" },
      { "short": "移植", "what": "ほかの候補の良い部分を移す" },
      { "short": "確認", "what": "できたものを確かめる" }
    ]
  },
  "Architect": {
    "name": "設計",
    "summary": "型と構造を先に描き、実装をそれに合わせる",
    "steps": [
      { "short": "調査", "what": "関係する仕組みを調べる" },
      { "short": "素描", "what": "型と構造の案を複数描く" },
      { "short": "合意", "what": "必要なら案を見せて合意する" },
      { "short": "実装", "what": "案に合わせて中身を書く" },
      { "short": "破棄", "what": "案が合わなければ捨てて描き直す" }
    ]
  },
  "Swarm": {
    "name": "並列作業",
    "summary": "多くの作業者に分けて同時に進め、1 つの報告にまとめる",
    "steps": [
      { "short": "枠組み", "what": "分け方と担当を決める" },
      { "short": "並列", "what": "作業者に同時に進めさせる" },
      { "short": "集約", "what": "結果を集めて突き合わせる" },
      { "short": "報告", "what": "1 つの報告にまとめる" }
    ]
  }
}
