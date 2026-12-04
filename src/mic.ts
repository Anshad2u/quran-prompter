// One microphone stream kept open for a whole Learn session, so the takes can follow one another hands-free.
// The stream and its AudioContext are asked for inside the Start tap (iOS needs the gesture). Samples go to the open
// take only: between takes (and while the reciter plays) nothing is passed on, so the reciter's voice coming out of
// the speaker is never heard as the reader. Constraints are the ones Tilawa's own microphone uses.

const CONSTRAINTS: MediaStreamConstraints = {
  audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
}

const WORKLET = `class QpTap extends AudioWorkletProcessor {
  process(inputs) { const c = inputs[0] && inputs[0][0]; if (c && c.length) this.port.postMessage(c.slice(0)); return true }
}
registerProcessor('qp-tap', QpTap)`

export class OpenMic {
  readonly ctx: AudioContext
  private streamP: Promise<MediaStream>
  private stream: MediaStream | null = null
  private nodes: AudioNode[] = []
  private buf: Float32Array[] = []
  private n = 0
  private closed = false
  /** Receives the samples (context rate) while a take is open; null between takes. */
  target: ((pcm: Float32Array, rate: number) => void) | null = null
  /** Input level in dBFS, about every 40 ms, whether or not a take is open. */
  onLevel: ((db: number) => void) | null = null

  /** Call synchronously inside the tap. */
  constructor() {
    const AC: typeof AudioContext = (window as any).AudioContext ?? (window as any).webkitAudioContext
    if (!navigator.mediaDevices?.getUserMedia || !AC) throw Object.assign(new Error('No microphone was found on this device.'), { reason: 'unavailable' })
    this.ctx = new AC()
    void this.ctx.resume().catch(() => {})
    this.streamP = navigator.mediaDevices.getUserMedia(CONSTRAINTS)
    this.streamP.catch(() => {})
  }

  async start() {
    try { this.stream = await this.streamP } catch (e: any) {
      throw Object.assign(new Error(e?.name === 'NotAllowedError' ? 'Microphone access was refused. Allow it in your browser settings, then tap Start.' : 'The microphone could not be opened.'), { reason: e?.name === 'NotAllowedError' ? 'denied' : 'unavailable' })
    }
    if (this.closed) { this.stream.getTracks().forEach((t) => t.stop()); return }
    const src = this.ctx.createMediaStreamSource(this.stream)
    const sink = this.ctx.createGain()
    sink.gain.value = 0
    sink.connect(this.ctx.destination)
    const take = (c: Float32Array) => this.chunk(c)
    if (this.ctx.audioWorklet) {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }))
      try { await this.ctx.audioWorklet.addModule(url) } finally { URL.revokeObjectURL(url) }
      const node = new AudioWorkletNode(this.ctx, 'qp-tap', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 })
      node.port.onmessage = (e) => take(e.data as Float32Array)
      src.connect(node); node.connect(sink)
      this.nodes = [src, node, sink]
    } else {
      const sp = this.ctx.createScriptProcessor(2048, 1, 1)
      sp.onaudioprocess = (e) => take(new Float32Array(e.inputBuffer.getChannelData(0)))
      src.connect(sp); sp.connect(sink)
      this.nodes = [src, sp, sink]
    }
    if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => {})
  }

  private chunk(c: Float32Array) {
    this.buf.push(c); this.n += c.length
    if (this.n < this.ctx.sampleRate * 0.04) return
    const all = new Float32Array(this.n)
    let o = 0
    for (const b of this.buf) { all.set(b, o); o += b.length }
    this.buf = []; this.n = 0
    let sum = 0
    for (let i = 0; i < all.length; i++) sum += all[i] * all[i]
    const db = 10 * Math.log10(sum / all.length + 1e-12)
    this.onLevel?.(db)
    this.target?.(all, this.ctx.sampleRate)
  }

  close() {
    this.closed = true
    this.target = null
    for (const n of this.nodes) { try { n.disconnect() } catch { /* gone */ } }
    this.stream?.getTracks().forEach((t) => t.stop())
    void this.streamP.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => {})
    void this.ctx.close().catch(() => {})
  }
}
