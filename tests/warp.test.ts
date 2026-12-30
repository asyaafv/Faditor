import { bodyField, findBody } from '../src/engine/body'
import { describe, expect, it } from 'vitest'
import { MOVE_RANGE, faceControls, faceField, faceFrame } from '../src/engine/face'
import { emptyField, minJacobian, outputToSource, pushDab, slimDab, restoreDab, sampleField } from '../src/engine/field'
import { solveSPD } from '../src/engine/rbf'
import { FACE_KEYS, MOVE_KEYS, NEUTRAL_SHAPE, NO_MOVES, type FaceParams, type Moves, type Pt } from '../src/engine/types'
import landmarks from './landmarks.json'

/** Real detector output for test-assets/portrait.jpg. */
const face = landmarks as Pt[]
const only = (o: Partial<FaceParams>): FaceParams => ({ ...NEUTRAL_SHAPE, ...o })
const rotate = (a: number): Pt[] => face.map((p) => { const x = p.x - 0.5, y = p.y - 0.6; return { x: 0.5 + x * Math.cos(a) - y * Math.sin(a), y: 0.6 + x * Math.sin(a) + y * Math.cos(a) } })

describe('face reshape', () => {
  it('does nothing at neutral', () => expect(faceField(face, NEUTRAL_SHAPE)).toBeNull())

  it('carries every landmark to its target within 0.4% of the face width', () => {
    const s = only({ faceWidth: -0.8, jaw: -0.5, chin: 0.6, nose: -0.7, eyes: 0.8, lips: 0.6 }), f = faceField(face, s)!, W = faceFrame(face).width
    for (const { p, d } of faceControls(face, s)) {
      const src = outputToSource([f], null, { x: p.x + d.x, y: p.y + d.y })
      expect(Math.hypot(src.x - p.x, src.y - p.y) / W).toBeLessThan(0.004)
    }
  })

  it('is exactly zero away from the face', () => {
    const f = faceField(face, only({ faceWidth: -1, jaw: -1 }))!
    for (let i = 0; i < f.w; i++) for (const o of [i, (f.h - 1) * f.w + i, i * f.w, i * f.w + f.w - 1]) expect(Math.hypot(f.data[o * 2], f.data[o * 2 + 1])).toBeLessThan(1e-6)
    expect(sampleField(f, 0.001, 0.001)).toEqual({ x: 0, y: 0 })
  })

  it('never folds, at every extreme and combination of extremes', () => {
    for (const k of FACE_KEYS) for (const v of [-1, 1]) expect(minJacobian(faceField(face, only({ [k]: v }), 96)!), `${k} ${v}`).toBeGreaterThan(0.2)
    for (let bits = 0; bits < 1 << FACE_KEYS.length; bits++) {
      const s = Object.fromEntries(FACE_KEYS.map((k, i) => [k, bits & (1 << i) ? 1 : -1])) as FaceParams
      expect(minJacobian(faceField(face, s, 72)!), JSON.stringify(s)).toBeGreaterThan(0.1)
    }
  }, 60000)

  it('moves each feature the right way', () => {
    const moved = (s: FaceParams, i: number) => faceControls(face, s).find((c) => c.p === face[i])!.d
    expect(moved(only({ faceWidth: -1 }), 132).x).toBeGreaterThan(0) // picture-left cheek goes right
    expect(moved(only({ faceWidth: -1 }), 361).x).toBeLessThan(0)
    expect(moved(only({ jaw: 1 }), 172).x).toBeLessThan(0)
    expect(moved(only({ chin: 1 }), 152).y).toBeGreaterThan(0)
    expect(moved(only({ nose: -1 }), 129).x).toBeGreaterThan(0)
    expect(moved(only({ eyes: 1 }), 159).y).toBeLessThan(0)
    expect(moved(only({ lips: 1 }), 17).y).toBeGreaterThan(0)
    expect(moved(only({ lipLength: 1 }), 61).x).toBeLessThan(0); expect(moved(only({ lipLength: 1 }), 291).x).toBeGreaterThan(0); expect(moved(only({ lipLength: -1 }), 61).x).toBeGreaterThan(0)
  })

  it('smiles by lifting and widening the corners evenly, and turns them down the other way', () => {
    const at = (v: number, i: number) => faceControls(face, only({ smile: v })).find((c) => c.p === face[i])!.d, { uy } = faceFrame(face)
    const down = (d: { x: number; y: number }) => d.x * uy.x + d.y * uy.y
    expect(at(1, 61).x).toBeLessThan(0); expect(at(1, 291).x).toBeGreaterThan(0)
    expect(down(at(1, 61))).toBeLessThan(0); expect(down(at(1, 61))).toBeCloseTo(down(at(1, 291)), 2)
    expect(down(at(1, 13))).toBeGreaterThanOrEqual(0)
    expect(down(at(-1, 61))).toBeGreaterThan(0)
  })

  it('follows a tilted head', () => {
    const a = 0.4, s = only({ faceWidth: -1 }), flat = faceControls(face, s), tilt = faceControls(rotate(a), s)
    flat.forEach((c, i) => {
      expect(tilt[i].d.x).toBeCloseTo(c.d.x * Math.cos(a) - c.d.y * Math.sin(a), 5)
      expect(tilt[i].d.y).toBeCloseTo(c.d.x * Math.sin(a) + c.d.y * Math.cos(a), 5)
    })
  })
})

describe('moving features', () => {
  const centre: Record<string, number> = { eyeR: 468, eyeL: 473, browR: 105, browL: 334, nose: 1, mouth: 0 }
  const warp = (m: Moves, s = NEUTRAL_SHAPE) => faceField(face, s, 144, 0, [], 1.5, m)
  it('does nothing until something is moved', () => expect(warp(NO_MOVES)).toBeNull())
  it('puts each feature where asked, and leaves the others and the outline in place', () => {
    const W = faceFrame(face).width, { ux, uy } = faceFrame(face)
    for (const k of MOVE_KEYS) for (const [x, y] of [[-1, 0], [1, 0], [0, -1], [0, 1], [1, -1]]) {
      const f = warp({ ...NO_MOVES, [k]: { x, y } })!, r = MOVE_RANGE[k], name = `${k} ${x},${y}`
      expect(minJacobian(f), name).toBeGreaterThan(0.2)
      for (const o of [...MOVE_KEYS, 'chin']) {
        const p = face[centre[o] ?? 152], a = o === k ? x * r.x * W : 0, b = o === k ? y * r.y * W : 0, dx = a * ux.x + b * uy.x, dy = a * ux.y + b * uy.y
        const q = outputToSource([f], null, { x: p.x + dx, y: p.y + dy })
        expect(Math.hypot(q.x - p.x, q.y - p.y) / W, `${name}: ${o}`).toBeLessThan(0.006)
      }
    }
  })
  it('never folds, even with everything at its limit and features pushed together', () => {
    const extremes = [-1, 1].map((v) => Object.fromEntries(FACE_KEYS.map((k) => [k, v])) as FaceParams)
    for (let bits = 0; bits < 64; bits++) {
      const m = Object.fromEntries(MOVE_KEYS.map((k, i) => { const v = bits & (1 << i) ? 1 : -1; return [k, { x: i % 2 ? -v : v, y: v }] })) as Moves
      for (const s of [NEUTRAL_SHAPE, ...extremes]) expect(minJacobian(warp(m, s)!), `${bits}`).toBeGreaterThan(0.1)
    }
  }, 60000)
})

describe('push brush', () => {
  const blank = () => emptyField(256, 320, 0, 0, 1, 1.25)
  it('drags the picked-up point along with the pointer', () => {
    const f = blank()
    for (let i = 0; i < 10; i++) pushDab(f, { x: 0.5 + i * 0.005, y: 0.5, dx: 0.005, dy: 0, radius: 0.15, strength: 1 })
    expect(outputToSource([], f, { x: 0.55, y: 0.5 }).x).toBeCloseTo(0.5, 2)
  })
  it('leaves everything outside the brush alone', () => {
    const f = blank()
    pushDab(f, { x: 0.5, y: 0.5, dx: 0.03, dy: 0, radius: 0.1, strength: 1 })
    expect(sampleField(f, 0.65, 0.5)).toEqual({ x: 0, y: 0 })
    expect(sampleField(f, 0.5, 0.63)).toEqual({ x: 0, y: 0 })
  })
  it('scales with strength', () => {
    const a = blank(), b = blank()
    pushDab(a, { x: 0.5, y: 0.5, dx: 0.02, dy: 0, radius: 0.1, strength: 1 }); pushDab(b, { x: 0.5, y: 0.5, dx: 0.02, dy: 0, radius: 0.1, strength: 0.25 })
    expect(sampleField(b, 0.505, 0.5).x / sampleField(a, 0.505, 0.5).x).toBeCloseTo(0.25, 1)
  })
  it('does not fold after a fast stroke or repeated strokes', () => {
    const f = blank()
    pushDab(f, { x: 0.3, y: 0.6, dx: 0.3, dy: 0.1, radius: 0.12, strength: 1 })
    for (let i = 0; i < 20; i++) pushDab(f, { x: 0.7, y: 0.4, dx: -0.01, dy: 0.005, radius: 0.1, strength: 1 })
    expect(minJacobian(f)).toBeGreaterThan(0)
  })
  it('restore brings the original back', () => {
    const f = blank()
    pushDab(f, { x: 0.5, y: 0.5, dx: 0.03, dy: 0, radius: 0.1, strength: 1 })
    for (let i = 0; i < 40; i++) restoreDab(f, 0.5, 0.5, 0.3, 0.4)
    expect(f.data.reduce((m, v) => Math.max(m, Math.abs(v)), 0)).toBeLessThan(1e-4)
  })
})

it('solves a symmetric system', () => {
  const x = solveSPD(new Float64Array([4, 1, 1, 3]), new Float64Array([1, 2]), 2, 1)
  expect(x[0]).toBeCloseTo(1 / 11); expect(x[1]).toBeCloseTo(7 / 11)
})

describe('double chin and brows', () => {
  it('draws the area under the chin up, keeps the jawline and never folds', () => {
    const f = faceField(face, NEUTRAL_SHAPE, 144, 0, [], 1.5, NO_MOVES, 1)!, W = faceFrame(face).width, chin = face[152]
    expect(minJacobian(f)).toBeGreaterThan(0.2)
    expect(Math.hypot(sampleField(f, chin.x, chin.y).x, sampleField(f, chin.x, chin.y).y) / W).toBeLessThan(0.006)
    expect(sampleField(f, chin.x, chin.y + W * 0.14).y / W).toBeGreaterThan(0.015) // shows what was lower down
  })
  it('thickens and thins brows without moving them', () => {
    for (const v of [-1, 1]) {
      const c = faceControls(face, only({ brows: v })), d = (i: number) => c.find((q) => q.p === face[i])!.d.y
      expect(Math.sign(d(105))).toBe(-v); expect(Math.sign(d(52))).toBe(v); expect(d(105) + d(52)).toBeCloseTo(0, 6)
    }
  })
})

describe('body', () => {
  const W = faceFrame(face).width, chin = face[152].y, w = 200, h = Math.round((chin + W * 6) * w), cx = face[152].x
  const mask = new Float32Array(w * h).map((_, i) => (Math.abs((i % w) / w - cx) < W * 1.1 && i / w > (chin - W) * w ? 1 : 0)), body = findBody(face, mask, w, h, () => true)
  const make = (e: object, others: Pt[][] = []) => bodyField(face, body, { slim: 0, waist: 0, waistAt: 0.5, ...e }, others)
  it('needs a body in the photo', () => { expect(findBody(face, mask, w, Math.round(chin * w) + 2, () => true)).toBeNull(); expect(make({})).toBeNull() })
  it('narrows from both sides below the shoulders and leaves the head alone', () => {
    const f = make({ slim: -1 })!, y = chin + W * 3
    expect(sampleField(f, cx - W, y).x).toBeLessThan(-0.05 * W); expect(sampleField(f, cx + W, y).x).toBeGreaterThan(0.05 * W)
    expect(Math.abs(sampleField(f, cx + W * 0.4, chin - W * 0.1).x)).toBe(0)
    expect(sampleField(make({ slim: 1 })!, cx + W, y).x).toBeLessThan(0)
  })
  it('never folds or reads past the edge of the photo', () => {
    for (const slim of [-1, 0, 1]) for (const waist of [-1, 1]) for (const waistAt of [0, 0.5, 1]) {
      const f = make({ slim, waist, waistAt })!
      expect(minJacobian(f)).toBeGreaterThan(0.2)
      for (let i = 0; i < f.w * f.h; i++) { const x = (i % f.w) / (f.w - 1) + f.data[i * 2]; expect(x >= -1e-6 && x <= 1 + 1e-6).toBe(true) }
    }
  })
  it("leaves a neighbour's face still", () => {
    const next = face.map((p) => ({ x: p.x + W * 0.9, y: p.y + W * 1.5 })), F = faceFrame(next), q = sampleField(make({ slim: -1 }, [next])!, F.centre.x, F.centre.y)
    expect(Math.abs(q.x)).toBeLessThan(1e-6)
  })
})

describe('slim brush', () => {
  it('shrinks towards the middle and never folds, however long you rub', () => {
    const f = emptyField(200, 200, 0, 0, 1, 1)
    for (let i = 0; i < 60; i++) slimDab(f, 0.5, 0.3 + (i % 20) * 0.02, 0.12, 1)
    expect(sampleField(f, 0.55, 0.5).x).toBeGreaterThan(0.01); expect(sampleField(f, 0.45, 0.5).x).toBeLessThan(-0.01)
    expect(minJacobian(f)).toBeGreaterThan(0)
  })
})
