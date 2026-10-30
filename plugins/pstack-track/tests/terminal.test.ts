import { expect, test } from 'claude-code/testing'

import { board, buttonKeys, frameText, paint } from '../hooks/board'
import { SCENES, input } from './scenes'
import { GOLDEN } from './terminal.golden'
import type { Entry } from './terminal.golden'

test('the terminal lines painted from the view are the lines the board drew before the split, closed at four widths and with every frame key open', () => {
  const seen = new Set<string>()
  const check = (name: string, entry: Entry) => {
    seen.add(name)
    expect(entry, name).toEqual(GOLDEN[name])
  }
  for (const scene of SCENES) {
    for (const width of [40, 53, 80, 120]) {
      const frame = paint(board(input(scene, width)))
      check(`${scene.name} @${width}`, { lines: frameText(frame), keys: buttonKeys(frame) })
    }
    const closed = paint(board(input(scene, 80)))
    for (const key of closed.keys) {
      const frame = paint(board(input(scene, 80, { frame: key, inner: [] })))
      check(`${scene.name} @80 open ${key}`, { lines: frameText(frame).slice(closed.lines.length), keys: buttonKeys(frame).slice(buttonKeys(closed).length) })
    }
  }
  expect([...seen].sort()).toEqual(Object.keys(GOLDEN).sort())
})
