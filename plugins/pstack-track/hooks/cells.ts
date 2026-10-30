// Cell arithmetic for a terminal that draws CJK two cells wide. The pane aligns by this math, not by Box widths,
// because the engine types do not say whether it counts CJK as 2.

export const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/
export const colsOf = (ch: string) => (WIDE.test(ch) ? 2 : 1)
export const cols = (text: string) => [...text].reduce((n, ch) => n + colsOf(ch), 0)
export const pad = (text: string, n: number) => text + ' '.repeat(Math.max(0, n - cols(text)))

/** At most n cells, the last of them … when anything was cut. n <= 0 gives ''. */
export function clip(text: string, n: number): string {
  if (n <= 0) return ''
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

/** At most n cells with no … (a step name under its segment). */
export function cut(text: string, n: number): string {
  let out = ''
  for (const ch of text) {
    if (cols(out + ch) > n) break
    out += ch
  }
  return out
}

export type Textual = { text: string; flex?: true }
export const runsCols = (runs: readonly Textual[]) => runs.reduce((n, run) => n + cols(run.text), 0)

/** The runs fitted into n cells: the run marked flex is clipped first, then the last runs backwards. Empty runs are
 *  dropped. Invariant: runsCols(result) <= n. */
export function fit<R extends Textual>(runs: readonly R[], n: number): R[] {
  const total = runsCols(runs)
  if (total <= n) return [...runs]
  const out = runs.map(run => ({ ...run }))
  let over = total - n
  const first = out.findIndex(run => run.flex)
  const backwards = [...out.keys()].reverse().filter(i => i !== first)
  for (const i of first >= 0 ? [first, ...backwards] : backwards) {
    if (over <= 0) break
    const run = out[i]!
    const w = cols(run.text)
    const keep = Math.max(0, w - over)
    run.text = keep === 0 ? '' : clip(run.text, keep)
    over -= w - cols(run.text)
  }
  return out.filter(run => run.text !== '')
}

/** Full text as lines of at most n cells; English breaks at a space when one is near the end. */
export function fold(text: string, n: number): string[] {
  const out: string[] = []
  for (const para of text.split('\n')) {
    let line = ''
    let w = 0
    for (const ch of para) {
      if (w + colsOf(ch) > n) {
        const sp = line.lastIndexOf(' ')
        const inWord = /[\w./:-]/.test(ch) && /[\w./:-]$/.test(line)
        if (sp > 0 && (inWord ? line.length - sp <= 20 : sp > line.length * 0.6 && !WIDE.test(line))) {
          out.push(line.slice(0, sp))
          line = line.slice(sp + 1)
        } else {
          out.push(line)
          line = ''
        }
        w = cols(line)
      }
      line += ch
      w += colsOf(ch)
    }
    out.push(line)
  }
  return out
}

/** fold() to at most `lines` lines, the last clipped with … when more remains. */
export function wrapN(text: string, n: number, lines: number): string[] {
  const src = text.replace(/\s+/g, ' ').trim()
  const all = fold(src, n)
  if (all.length <= lines) return all
  const kept = all.slice(0, lines - 1)
  // fold drops the space it breaks at, so the tail is cut from the source, not rejoined from the folded lines.
  const used = kept.reduce((k, line) => k + [...line].length + 1, 0)
  return [...kept, clip([...src].slice(used).join(''), n)]
}

export const minutes = (fromMs: number, toMs: number) => Math.max(0, Math.floor((toMs - fromMs) / 60e3))

export function ago(fromMs: number, toMs: number): string {
  const m = minutes(fromMs, toMs)
  if (m < 1) return '1 分以内'
  if (m < 60) return `${m} 分前`
  return `${Math.floor(m / 60)} 時間 ${m % 60} 分前`
}

export function span(fromMs: number, toMs: number): string {
  const m = Math.round((toMs - fromMs) / 60e3)
  return m < 1 ? `${Math.max(1, Math.round((toMs - fromMs) / 1e3))} 秒` : m < 60 ? `${m} 分` : `${Math.floor(m / 60)} 時間 ${m % 60} 分`
}

export function hhmm(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** hh:mm on the same day as now, else mm/dd hh:mm. */
export function when(ms: number, now: number): string {
  const a = new Date(ms)
  const b = new Date(now)
  const sameDay = a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  return sameDay ? hhmm(ms) : `${String(a.getMonth() + 1).padStart(2, '0')}/${String(a.getDate()).padStart(2, '0')} ${hhmm(ms)}`
}
