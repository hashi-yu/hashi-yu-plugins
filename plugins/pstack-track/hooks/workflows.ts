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
  "Refactoring": { "name": "作り替え", "summary": "動きを変えずに作りを整える" },
  "Perf issue": { "name": "性能改善", "summary": "遅さを測って直す" },
  "Hillclimb": { "name": "指標改善", "summary": "1 つの指標を測りながら上げていく" },
  "Autonomous run": { "name": "自走", "summary": "終わるまで止まらずに進める" },
  "Babysit": { "name": "PR の見守り", "summary": "PR をマージできる状態まで運ぶ" },
  "Shipping": { "name": "出荷", "summary": "確かめた変更を順に取り込む" },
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
