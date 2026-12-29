import { describe, expect, it } from 'vitest'
import { emptyField, outputToSource, pushDab } from '../src/engine/field'
import { coverCrop, exportName, fitWithin, sourceRect, tileRects } from '../src/engine/tiles'
import { bilinear, blur, boxMean, fillHoles, guided } from '../src/engine/imaging'
import { History } from '../src/history'

describe('export tiling', () => {
  it.each([[1, 1], [1024, 1024], [1025, 2047], [4032, 3024], [8064, 6048]])('covers %i×%i once each', (w, h) => {
    const tiles = tileRects(w, h, 1024)
    expect(tiles.reduce((s, t) => s + t.w * t.h, 0)).toBe(w * h)
    for (const t of tiles) { expect(t.w).toBeGreaterThan(0); expect(t.h).toBeGreaterThan(0); expect(t.x + t.w).toBeLessThanOrEqual(w); expect(t.y + t.h).toBeLessThanOrEqual(h) }
    for (let i = 0; i < 200; i++) {
      const x = Math.floor((i * 7919) % w), y = Math.floor((i * 104729) % h)
      expect(tiles.filter((t) => x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h)).toHaveLength(1)
    }
  })
  it('loads every source pixel a warped tile reads, plus the tile itself', () => {
    const W = 4000, H = 5000, f = emptyField(256, 320, 0, 0, 1, 1.25)
    for (let i = 0; i < 15; i++) pushDab(f, { x: 0.3 + i * 0.01, y: 0.5, dx: 0.01, dy: 0.004, radius: 0.12, strength: 1 })
    for (const t of tileRects(W, H, 1024)) {
      const s = sourceRect(t, W, H, null, f)
      expect(s.x).toBeLessThanOrEqual(t.x); expect(s.y + s.h).toBeGreaterThanOrEqual(t.y + t.h)
      for (let y = t.y; y < t.y + t.h; y += 13) for (let x = t.x; x < t.x + t.w; x += 13) {
        const q = outputToSource(null, f, { x: (x + 0.5) / W, y: (y + 0.5) / W }), px = Math.min(W - 1, Math.max(0, q.x * W)), py = Math.min(H - 1, Math.max(0, q.y * W))
        if (px < s.x || px > s.x + s.w || py < s.y || py > s.y + s.h) throw new Error(`tile ${t.x},${t.y} misses ${px},${py}`)
      }
    }
  })
  it('never enlarges the preview and keeps the shape', () => {
    expect(fitWithin(800, 600, 1800)).toEqual({ w: 800, h: 600 })
    expect(fitWithin(4032, 3024, 1800)).toEqual({ w: 1800, h: 1350 })
    expect(fitWithin(10000, 3, 1000).h).toBe(1)
  })
  it('crops a background picture without stretching it', () => {
    const [x, y, u, v] = coverCrop(2000, 1000, 1000, 1000)
    expect([x, y, u, v]).toEqual([0.25, 0, 0.5, 1])
    expect((u * 2000) / (v * 1000)).toBeCloseTo(1)
  })
  it('names files', () => {
    expect(exportName('my.selfie.PNG', 'image/jpeg')).toBe('my.selfie-edited.jpg')
    expect(exportName('.png', 'image/png')).toBe('photo-edited.png')
  })
})

describe('image maths', () => {
  const w = 40, h = 30
  it('blurs keep flat areas flat and match brute force', () => {
    expect(Math.max(...blur(new Float32Array(w * h).fill(0.6), w, h, 4).map((v) => Math.abs(v - 0.6)))).toBeLessThan(1e-5)
    const p = Float32Array.from({ length: w * h }, (_, i) => ((i * 7919) % 101) / 101), b = boxMean(p, w, h, 2)
    let s = 0
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) s += p[(12 + y) * w + 17 + x]
    expect(b[12 * w + 17]).toBeCloseTo(s / 25, 5)
  })
  it('smoothing flattens faint blotches but keeps a strong edge', () => {
    const p = Float32Array.from({ length: w * h }, (_, i) => ((i % w) < 20 ? 0.2 : 0.8) + ((i % 2) * 0.02 - 0.01)), g = guided(p, p, w, h, 3, 0.0045)
    const out = p.map((v, i) => g.a[i] * v + g.b[i]), row = 15 * w
    expect(Math.abs(out[row + 8] - out[row + 9])).toBeLessThan(0.004)
    expect(out[row + 24] - out[row + 15]).toBeGreaterThan(0.5)
  })
  it('fills a hole from its surroundings', () => {
    const p = new Float32Array(w * h).fill(0.3), k = new Float32Array(w * h).fill(1)
    for (let y = 8; y < 20; y++) for (let x = 10; x < 30; x++) { p[y * w + x] = 1; k[y * w + x] = 0 }
    const [q] = fillHoles([p], k, w, h)
    expect(Math.max(...q.map((v) => Math.abs(v - 0.3)))).toBeLessThan(1e-3)
  })
  it('samples between pixels', () => expect(bilinear(Float32Array.from([0, 1, 2, 3]), 2, 2, 0.5, 0.5)).toBeCloseTo(1.5))
})

it('groups one slider drag into one undo step', () => {
  const h = new History(0)
  h.set(1, 'a'); h.set(2, 'a'); h.settle(); h.set(3, 'a'); h.set(4, 'b')
  h.undo(); expect(h.now).toBe(3); h.undo(); expect(h.now).toBe(2); h.undo(); expect(h.now).toBe(0)
  h.redo(); expect(h.now).toBe(2); h.set(9); expect(h.future).toHaveLength(0)
})
