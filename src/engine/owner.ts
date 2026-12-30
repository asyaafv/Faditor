import { OVAL, faceFrame } from './face'
import type { Pt } from './types'

/** Which face each part of the picture belongs to, as a small grid of face numbers. */
export interface Owner { w: number; h: number; data: Uint8Array }

/**
 * Grow outwards from every face at once. Crossing a colour edge costs extra, so someone's hair and
 * body stay with them even where another person stands closer. luma and person are w×h.
 */
export function ownerMap(faces: readonly Pt[][], luma: Float32Array, person: Float32Array, w: number, h: number): Owner {
  const n = w * h, data = new Uint8Array(n)
  if (faces.length < 2) return { w, h, data }
  const cost = new Float32Array(n).fill(Infinity), heap: number[] = [], key: number[] = []
  const push = (i: number, k: number) => {
    let c = heap.length
    heap.push(i); key.push(k)
    while (c) { const p = (c - 1) >> 1; if (key[p] <= k) break; heap[c] = heap[p]; key[c] = key[p]; c = p }
    heap[c] = i; key[c] = k
  }
  const pop = (): [number, number] => {
    const top: [number, number] = [heap[0], key[0]], i = heap.pop()!, k = key.pop()!, m = heap.length
    if (m) {
      let c = 0
      for (;;) {
        let d = c * 2 + 1
        if (d >= m) break
        if (d + 1 < m && key[d + 1] < key[d]) d++
        if (key[d] >= k) break
        heap[c] = heap[d]; key[c] = key[d]; c = d
      }
      heap[c] = i; key[c] = k
    }
    return top
  }
  const size = faces.map((f) => faceFrame(f).width * w)
  faces.forEach((f, id) => {
    const ring = OVAL.map((i) => ({ x: f[i].x * w, y: f[i].y * w })), xs = ring.map((p) => p.x), ys = ring.map((p) => p.y)
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(h - 1, Math.max(...ys)); y++) for (let x = Math.max(0, Math.floor(Math.min(...xs))); x <= Math.min(w - 1, Math.max(...xs)); x++) {
      const i = y * w + x
      if (cost[i] && inside(ring, x + 0.5, y + 0.5)) { cost[i] = 0; data[i] = id; push(i, 0) }
    }
  })
  while (heap.length) {
    const [i, k] = pop()
    if (k > cost[i]) continue
    const x = i % w, y = (i - x) / w, id = data[i]
    for (let q = 0; q < 4; q++) {
      const X = x + (q === 0 ? 1 : q === 1 ? -1 : 0), Y = y + (q === 2 ? 1 : q === 3 ? -1 : 0)
      if (X < 0 || Y < 0 || X >= w || Y >= h) continue
      const j = Y * w + X, c = Math.fround(k + ((1 + 60 * Math.abs(luma[j] - luma[i])) * (person[j] > 0.5 ? 1 : 4)) / size[id])
      if (c < cost[j]) { cost[j] = c; data[j] = id; push(j, c) }
    }
  }
  return { w, h, data }
}

export function inside(ring: readonly Pt[], x: number, y: number): boolean {
  let c = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j]
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c
  }
  return c
}
