// Following the reader's place. This is position tracking only: it never judges the recitation.
// The SDK hears and reports what it heard (chunk.decoded tokens). We line those tokens up with the
// expected units of each ayah (model.reference.units) to know which word the reader has reached.
// No mistakes, scores or flags are derived from this.

export interface Unit {
  id: number // the model's unit id
  ayahIdx: number // index into the loaded ayah list
  word: number // displayed word index within that ayah
}

const MATCH = 2
const MISMATCH = -1
const GAP = -1
const TAIL = 28 // how many of the newest heard tokens are lined up each time
const BEHIND = 24 // how far back from the current place to look
const AHEAD = 160 // how far ahead to look
const MIN_SCORE = 7 // at least ~4 units in agreement before the place moves

export class Follower {
  /** index into units of the last unit the reader reached; -1 before the start */
  pos = -1
  units: Unit[]
  constructor(units: Unit[]) {
    this.units = units
  }

  /**
   * Feed the take's heard tokens (ids, word bar and blanks removed). Returns the new place,
   * or null when the place did not move.
   */
  update(heard: number[]): number | null {
    if (!heard.length || !this.units.length) return null
    const tail = heard.slice(-TAIL)
    const lo = Math.max(0, this.pos - BEHIND)
    const hi = Math.min(this.units.length, this.pos + 1 + AHEAD)
    const exp = this.units.slice(lo, hi).map((u) => u.id)
    const m = tail.length
    const n = exp.length
    // Local alignment (Smith-Waterman). We keep the best cell whose heard index is near the end,
    // so the place reflects the newest audio.
    let prev = new Float32Array(n + 1)
    let cur = new Float32Array(n + 1)
    let best = 0
    let bestJ = -1
    for (let i = 1; i <= m; i++) {
      cur[0] = 0
      const t = tail[i - 1]
      for (let j = 1; j <= n; j++) {
        const s = Math.max(
          0,
          prev[j - 1] + (t === exp[j - 1] ? MATCH : MISMATCH),
          prev[j] + GAP,
          cur[j - 1] + GAP,
        )
        cur[j] = s
        if (i >= m - 2 && t === exp[j - 1]) {
          // prefer the higher score; on a tie, the place closest after where we are
          const abs = lo + j - 1
          if (s > best || (s === best && bestJ >= 0 && Math.abs(abs - this.pos) < Math.abs(bestJ - this.pos))) {
            best = s
            bestJ = abs
          }
        }
      }
      ;[prev, cur] = [cur, prev]
    }
    if (bestJ < 0 || best < MIN_SCORE) return null
    // moving back needs stronger agreement (the reader repeated a phrase)
    if (bestJ < this.pos && best < MIN_SCORE * 2) return null
    if (bestJ === this.pos) return null
    this.pos = bestJ
    return bestJ
  }
}
