// When a hands-free take ends: shared by Learn (src/learn.ts) and Daily (src/daily.ts), which both keep one microphone
// stream open (src/mic.ts) and open a new Tilawa session per take.
export const REACH_WAIT = 1200 // ms after the place reaches the last word before the take may end…
export const REACH_QUIET = 700 // …once the reader has also been quiet this long (a long madd on the last word is not cut)…
export const REACH_MAX = 4000 // …or at the latest this long after reaching it
export const SILENCE_END = 2500 // ms of quiet after speech that also ends a take
export const SPEECH_DB = -45 // input level above this counts as speech (for the silence fallback only)

/** True when a take that reached its last word at `reachedAt` may end now. */
export function reachedEnd(now: number, reachedAt: number, lastSpeech: number) {
  return !!reachedAt && now - reachedAt >= REACH_WAIT && (now - lastSpeech >= REACH_QUIET || now - reachedAt >= REACH_MAX)
}
