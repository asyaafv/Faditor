import { describe, expect, it } from 'vitest'
import { OVAL, faceField, faceFrame } from '../src/engine/face'
import { minJacobian, sampleField } from '../src/engine/field'
import { refineHair, strandFlow } from '../src/engine/hair'
import { along, eyeLines, linerShape, maskBox } from '../src/engine/makeup'
import { applyFix, emptyFix, fixDab, matteSize } from '../src/engine/matte'
import { inside, ownerMap } from '../src/engine/owner'
import { DEFAULT_FACE, FACE_KEYS, NEUTRAL_SHAPE, editFaces, type FaceParams, type Pt } from '../src/engine/types'
import landmarks from './landmarks.json'

const face = landmarks as Pt[], W = faceFrame(face).width
const shifted = (dx: number, dy = 0): Pt[] => face.map((p) => ({ x: p.x + dx, y: p.y + dy }))

describe('editing one person', () => {
  it('changes only the chosen person, or everyone', () => {
    const a = editFaces([], 3, 1, () => ({ lips: 0.5 }))
    expect(a.map((f) => f.lips)).toEqual([0, 0.5, 0]); expect(a[0]).toBe(DEFAULT_FACE)
    expect(editFaces(a, 3, 'all', () => ({ blush: 1 })).map((f) => [f.lips, f.blush])).toEqual([[0, 1], [0.5, 1], [0, 1]])
    expect(a[1].blush).toBe(0) // the older version is untouched, so undo works
  })
  it('keeps a neighbour still, even with faces close together', () => {
    const next = shifted(W * 1.15), all = Object.fromEntries(FACE_KEYS.map((k) => [k, -1])) as FaceParams
    const f = faceField(face, all, 144, 0, [next])!
    expect(minJacobian(f)).toBeGreaterThan(0.1)
    for (const i of OVAL) { const d = sampleField(f, next[i].x, next[i].y); expect(Math.hypot(d.x, d.y) / W).toBeLessThan(0.006) }
  })
})

describe('hair volume', () => {
  it('lifts the crown, never folds, and leaves the face alone', () => {
    for (const top of [1.15, 1.5, 2, 2.4]) for (const v of [-1, 1]) {
      const f = faceField(face, NEUTRAL_SHAPE, 144, v, [], top)!
      expect(minJacobian(f), `top ${top} volume ${v}`).toBeGreaterThan(0.15)
      for (const p of face) { const d = sampleField(f, p.x, p.y); expect(Math.hypot(d.x, d.y) / W).toBeLessThan(0.004) }
      for (let i = 0; i < f.w; i++) for (const o of [i, (f.h - 1) * f.w + i, i * f.w, i * f.w + f.w - 1]) expect(Math.hypot(f.data[o * 2], f.data[o * 2 + 1])).toBeLessThan(1e-3 * W)
    }
    const m = { x: (face[10].x + face[152].x) / 2, y: (face[10].y + face[152].y) / 2 }, crown = { x: m.x + (face[10].x - m.x) * 1.5, y: m.y + (face[10].y - m.y) * 1.5 }
    expect(sampleField(faceField(face, NEUTRAL_SHAPE, 144, 1, [], 1.5), crown.x, crown.y).y).toBeGreaterThan(0.01 * W) // reads from lower down = lifted
  })
})

describe('who owns what', () => {
  it('splits people at the colour edge, not halfway', () => {
    const w = 120, h = 60, a = face.map((p) => ({ x: p.x * 0.3 + 0.02, y: p.y * 0.3 })), b = a.map((p) => ({ x: p.x + 0.6, y: p.y }))
    // The left person's dark clothes reach well past the middle.
    const luma = Float32Array.from({ length: w * h }, (_, i) => ((i % w) < 78 ? 0.2 : 0.8)), o = ownerMap([a, b], luma, new Float32Array(w * h).fill(1), w, h)
    expect(o.data[50 * w + 72]).toBe(0); expect(o.data[50 * w + 84]).toBe(1)
  })
  it('knows inside from outside', () => { const r = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 }]; expect(inside(r, 1, 1)).toBe(true); expect(inside(r, 3, 3)).toBe(false) })
})

describe('makeup shapes', () => {
  it('liner follows the upper lid and the wing points up and out, on both eyes', () => {
    for (const s of [0, 1] as const) {
      const { upper, lower, brow } = eyeLines(face, s), { line, wing } = linerShape(face, s), out = s ? 1 : -1
      for (let i = 0; i <= 8; i++) { expect(along(upper, i / 8).y).toBeLessThan(along(lower, i / 8).y + 1e-3); expect(along(brow, i / 8).y).toBeLessThan(along(upper, i / 8).y) }
      for (const p of line) expect(Math.min(...upper.map((q) => Math.hypot(p.x - q.x, p.y - q.y))) / W).toBeLessThan(0.04)
      expect((wing[1].x - upper[0].x) * out).toBeGreaterThan(0.03 * W); expect(wing[1].y).toBeLessThan(upper[0].y)
    }
  })
  it('the mask box holds the whole face', () => { const b = maskBox(face); for (const i of OVAL) { expect(face[i].x).toBeGreaterThan(b.x0); expect(face[i].x).toBeLessThan(b.x0 + b.size); expect(face[i].y).toBeGreaterThan(b.y0); expect(face[i].y).toBeLessThan(b.y0 + b.size) } })
})

describe('cutout', () => {
  it('uses sizes the model accepts and keeps the shape', () => {
    for (const [w, h] of [[4000, 3000], [3000, 4000], [500, 500], [6000, 1000], [40, 40]]) { const s = matteSize(w, h); expect(s.w % 32).toBe(0); expect(s.h % 32).toBe(0); expect(Math.max(s.w, s.h)).toBeLessThanOrEqual(1024); expect(Math.abs(s.w / s.h / (w / h) - 1)).toBeLessThan(0.12) }
  })
  it('painted corrections win over the model, and only under the brush', () => {
    const f = emptyFix(100, 100)
    fixDab(f, { x: 0.3, y: 0.3 }, 0.1, true); fixDab(f, { x: 0.7, y: 0.3 }, 0.1, false)
    const at = (x: number, y: number) => f.data[y * 100 + x]
    expect(applyFix(0, at(30, 30))).toBe(1); expect(applyFix(1, at(70, 30))).toBe(0)
    for (const a of [0, 0.4, 1]) expect(applyFix(a, at(50, 80))).toBe(a)
    fixDab(f, { x: 0.3, y: 0.3 }, 0.1, false); expect(applyFix(1, at(30, 30))).toBe(0) // can be painted back
  })
})

describe('hair maths', () => {
  const w = 64, h = 64, n = w * h
  it('finds hair the model missed by its colour', () => {
    const dark = (i: number) => (i % w) < 36, p = Float32Array.from({ length: n }, (_, i) => (dark(i) ? 0.1 : 0.7))
    const guess = Float32Array.from({ length: n }, (_, i) => Math.min(1, Math.max(0, (34 - (i % w)) / 8))) // vague, and stops short
    const m = refineHair([p, p, p], guess, new Float32Array(n).fill(1), new Float32Array(n), w, h, 60)
    expect(m[32 * w + 33]).toBeGreaterThan(0.9); expect(m[32 * w + 39]).toBeLessThan(0.1)
  })
  it('reads the direction strands run', () => {
    const v = strandFlow(Float32Array.from({ length: n }, (_, i) => 0.5 + 0.4 * Math.sin((i % w) * 0.9)), w, h, 3), i = 32 * w + 32
    expect(v[0][i]).toBeLessThan(0.02); expect(v[1][i]).toBeCloseTo(0.5, 1) // vertical: cos 2a = -1
  })
})
