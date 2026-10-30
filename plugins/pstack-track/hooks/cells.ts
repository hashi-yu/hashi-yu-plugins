// Cell arithmetic for a terminal that draws CJK two cells wide. The pane aligns by this math, not by Box widths,
// because the engine types do not say whether it counts CJK as 2.

export const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/
export const colsOf = (ch: string) => (WIDE.test(ch) ? 2 : 1)
export const cols = (text: string) => [...text].reduce((n, ch) => n + colsOf(ch), 0)
export const pad = (text: string, n: number) => text + ' '.repeat(Math.max(0, n - cols(text)))

export function clip(text: string, n: number): string {
  if (cols(text) <= n) return text
  let out = ''
  let used = 0
  for (const ch of text) {
    if (used + colsOf(ch) > n - 1) break
    out += ch
    used += colsOf(ch)
  }
  return `${out}…`
}
