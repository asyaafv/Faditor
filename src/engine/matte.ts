import * as ort from 'onnxruntime-web/wasm'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import type { Fix, Pt } from './types'
import { bump } from './field'

let ready: Promise<ort.InferenceSession> | null = null
export function loadMatte() {
  ready ??= (async () => {
    ort.env.wasm.wasmPaths = { wasm: new URL(wasmUrl, document.baseURI).href }
    ort.env.wasm.numThreads = 1 // more would need special server headers, for about a second saved
    ort.env.logLevel = 'error'
    return ort.InferenceSession.create(new URL('models/modnet.onnx', document.baseURI).href, { executionProviders: ['wasm'] })
  })().catch((e) => { ready = null; throw e })
  return ready
}

/** Size MODNet likes: short edge 512, both edges multiples of 32, long edge capped for panoramas. */
export function matteSize(w: number, h: number): { w: number; h: number } {
  const k = Math.min(512 / Math.min(w, h), 1024 / Math.max(w, h)), r = (v: number) => Math.max(32, Math.round((v * k) / 32) * 32)
  return { w: r(w), h: r(h) }
}

/** Cut people out of the picture. Returns coverage 0..1. */
export async function matte(img: HTMLCanvasElement): Promise<{ w: number; h: number; data: Float32Array }> {
  const s = await loadMatte(), { w, h } = matteSize(img.width, img.height), c = document.createElement('canvas')
  c.width = w; c.height = h
  const g = c.getContext('2d', { willReadFrequently: true })!
  g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, w, h)
  const d = g.getImageData(0, 0, w, h).data, n = w * h, x = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) x[k * n + i] = d[i * 4 + k] / 127.5 - 1
  const input = new ort.Tensor('float32', x, [1, 3, h, w]), out = (await s.run({ [s.inputNames[0]]: input }))[s.outputNames[0]]
  const data = Float32Array.from(out.data as Float32Array)
  out.dispose()
  return { w, h, data }
}

export const emptyFix = (w: number, h: number): Fix => ({ w, h, data: new Uint8Array(w * h).fill(128) })

/** Paint "keep" or "background" into the cutout at p (image units). Mutates f. */
export function fixDab(f: Fix, p: Pt, radius: number, keep: boolean): void {
  const r = Math.max(0.8, radius * f.w), cx = p.x * f.w - 0.5, cy = p.y * f.w - 0.5
  for (let y = Math.max(0, Math.ceil(cy - r)); y <= Math.min(f.h - 1, cy + r); y++) for (let x = Math.max(0, Math.ceil(cx - r)); x <= Math.min(f.w - 1, cx + r); x++) {
    const k = Math.min(1, bump(Math.hypot(x - cx, y - cy) / r) * 2.2), i = y * f.w + x
    f.data[i] = Math.round(f.data[i] + ((keep ? 255 : 0) - f.data[i]) * k)
  }
}
/** Coverage after the painted corrections. Keep in step with fixed() in shaders.ts. */
export const applyFix = (a: number, fix: number): number => (fix >= 128 ? Math.max(a, (fix - 128) / 127) : Math.min(a, fix / 128))
