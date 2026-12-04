// The gate of the tajweed engine (src/tajweed/engine.ts): Quran Lab's engine vectors
// (https://sdk.quranlab.ai/engine-vectors/index.json), each file checked against the index's sha256, every case with
// heads (its own or through heads_from) run with the file's calibration (changed as the case says), its input and
// its opt_in. Every number must match within the file's tolerance and every flag exactly. Never loosen the tolerance.
// Run: node tests/engine.test.ts
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { runEngine, type EngineHeads } from '../src/tajweed/engine.ts'

const dir = new URL('./fixtures/', import.meta.url)
const index = JSON.parse(readFileSync(new URL('index.json', dir), 'utf8'))
let failures = 0, checked = 0
const fail = (m: string) => { failures++; if (failures <= 40) console.log('FAIL', m) }

function heads(h: any): EngineHeads {
  const o: any = {}
  for (const [k, v] of Object.entries<any>(h)) {
    const buf = Buffer.from(v.float32le_base64, 'base64')
    const f = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
    o[k] = { frames: v.frames, classes: v.classes, values: f }
  }
  return o
}
function setPath(obj: any, path: string, val: any) {
  const ks = path.split('.')
  let o = obj
  for (let i = 0; i < ks.length - 1; i++) o = o[ks[i]]
  o[ks[ks.length - 1]] = val
}

for (const f of index.files) {
  const raw = readFileSync(new URL(`${f.calibration_sha256}.json`, dir))
  const sha = createHash('sha256').update(raw).digest('hex')
  if (sha !== f.sha256) { fail(`${f.version}: file sha256 ${sha} != index ${f.sha256}`); continue }
  const file = JSON.parse(raw.toString('utf8'))
  const tol = file.tolerance
  const byId = new Map<string, any>(file.cases.map((c: any) => [c.id, c]))
  let n = 0
  for (const c of file.cases) {
    const src = c.heads ? c : c.heads_from ? byId.get(c.heads_from) : null
    if (!src?.heads) continue
    const cal = JSON.parse(file.calibration)
    for (const [k, v] of Object.entries(c.calibration_changes ?? {})) setPath(cal, k, v)
    const r = runEngine(heads(src.heads), c.input, { calibration: cal, context: c.context, optIn: c.opt_in, words: !!c.words })
    n++; checked++
    const id = `${f.version} ${c.id}`
    const near = (a: number | null, b: number | null, t: number, what: string) => {
      if (a === null || b === null) { if (a !== b) fail(`${id} ${what}: ${a} vs ${b}`); return }
      if (!(Math.abs(a - b) <= t)) fail(`${id} ${what}: ${a} vs ${b}`)
    }
    const same = (a: any, b: any, what: string) => { if (JSON.stringify(a) !== JSON.stringify(b)) fail(`${id} ${what}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`) }
    same(r.path, c.path, 'path'); same(r.path_word, c.path_word, 'path_word')
    same(r.sites.length, c.sites.length, 'site count')
    for (let k = 0; k < c.sites.length; k++) {
      const e = c.sites[k], g = r.sites[k]
      if (!g) break
      same(g.i, e.i, 'site i'); same(g.window, e.window, `site ${e.i} window`)
      same(Object.keys(g.classes).sort(), Object.keys(e.classes).sort(), `site ${e.i} classes`)
      for (const [cl, ev] of Object.entries<any>(e.classes)) {
        const gv = g.classes[cl]
        if (!gv) continue
        same(gv.alternative, ev.alternative, `site ${e.i} ${cl} alternative`)
        near(gv.llr_log_probs, ev.llr_log_probs, tol.llr, `site ${e.i} ${cl} llr_log_probs`)
        near(gv.llr_inter1, ev.llr_inter1, tol.llr, `site ${e.i} ${cl} llr_inter1`)
        near(gv.fused, ev.fused, tol.llr, `site ${e.i} ${cl} fused`)
      }
      for (const [s, fe] of Object.entries<any>(e.flagged)) same(g.flagged[s], fe, `site ${e.i} flagged ${s}`)
    }
    for (const [s, m] of Object.entries<any>(c.must_flag)) same(r.must_flag[s], m, `must_flag ${s}`)
    if (c.spans) same(r.spans, c.spans, 'spans')
    if (c.words) {
      same(r.words?.length, c.words.length, 'word count')
      c.words.forEach((ew: any, k: number) => {
        const gw = r.words?.[k]; if (!gw) return
        near(gw.fused, ew.fused, tol.llr, `word ${k} fused`); same(gw.label, ew.label, `word ${k} label`); same(gw.class, ew.class, `word ${k} class`)
        same(gw.flagged, ew.flagged, `word ${k} flagged`)
      })
    }
    if (c.madd) {
      if (c.madd.short_vowel_median_frames !== undefined) near(r.madd?.short_vowel_median_frames ?? null, c.madd.short_vowel_median_frames, tol.ratio, 'madd median')
      same(r.madd?.items.length, c.madd.items.length, 'madd items')
      c.madd.items.forEach((e: any, k: number) => {
        const g = r.madd?.items[k]; if (!g) return
        same([g.i, g.class, g.scoring, g.aared_at_stop], [e.i, e.class, e.scoring, e.aared_at_stop], `madd ${e.i}`)
        near(g.ratio, e.ratio, tol.ratio, `madd ${e.i} ratio`)
        same(g.count, e.count, `madd ${e.i} count`); same(g.flagged, e.flagged, `madd ${e.i} flagged`)
      })
    }
    if (c.qalqalah) {
      same(r.qalqalah?.length, c.qalqalah.length, 'qalqalah items')
      c.qalqalah.forEach((e: any, k: number) => { const g = r.qalqalah?.[k]; if (!g) return; same(g.i, e.i, 'q i'); near(g.p_burst, e.p_burst, tol.probability, `q ${e.i} p`); same(g.flagged, e.flagged, `q ${e.i} flagged`) })
    }
    if (c.gemination) {
      same(r.gemination?.length, c.gemination.length, 'gem items')
      c.gemination.forEach((e: any, k: number) => { const g = r.gemination?.[k]; if (!g) return; same(g.i, e.i, 'g i'); near(g.p_held, e.p_held, tol.probability, `g ${e.i} p`); same(g.flagged, e.flagged, `g ${e.i} flagged`) })
    }
  }
  console.log(`${f.version} (${f.calibration_sha256.slice(0, 12)}): ${n} cases with heads run`)
}
console.log(failures ? `${failures} mismatches over ${checked} cases` : `PASS: all ${checked} cases match within tolerance`)
process.exit(failures ? 1 : 0)
