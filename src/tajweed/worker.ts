// Runs the documented tajweed engine (./engine.ts) off the page's main thread, so a long ayah never stalls the page.
import { runEngine, type EngineHeads, type EngineInput, type EngineOptions } from './engine.ts'

self.onmessage = (e: MessageEvent<{ id: number; heads: EngineHeads; input: EngineInput; opts: EngineOptions; names: (string | null)[] }>) => {
  const { id, heads, input, opts, names } = e.data
  const t0 = performance.now()
  try {
    const r = runEngine(heads, input, opts, (k) => names[k] ?? null)
    ;(self as unknown as Worker).postMessage({ id, ok: true, r, ms: performance.now() - t0 })
  } catch (err: any) {
    ;(self as unknown as Worker).postMessage({ id, ok: false, error: String(err?.message ?? err), ms: performance.now() - t0 })
  }
}
