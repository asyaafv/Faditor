import { describe, expect, it } from 'vitest'
import { fillFrom, isLoop } from '../src/engine/remove'

const picture = (w: number, h: number, colour: (x: number, y: number) => number[]) => ({ width: w, height: h, data: new Uint8ClampedArray(Array.from({ length: w * h }, (_, i) => [...colour(i % w, Math.floor(i / w)), 255]).flat()) }) as unknown as ImageData
const box = (w: number, h: number, x0: number, y0: number, x1: number, y1: number) => new Uint8Array(w * h).map((_, i) => (i % w >= x0 && i % w < x1 && Math.floor(i / w) >= y0 && Math.floor(i / w) < y1 ? 1 : 0))
const W = 240, H = 200, hole = box(W, H, 90, 70, 150, 120), all = new Uint8Array(W * H).fill(1)
/** Paint the hole black, fill it, and return the average error against the real picture. */
const error = (colour: (x: number, y: number) => number[], h = hole, use = all) => {
  const img = picture(W, H, colour), want = img.data.slice()
  h.forEach((v, i) => { if (v) img.data.set([0, 0, 0, 255], i * 4) })
  expect(fillFrom(img, h, use)).toBe(true)
  let s = 0, n = 0
  h.forEach((v, i) => { for (let c = 0; c < 3; c++) { const d = Math.abs(img.data[i * 4 + c] - want[i * 4 + c]); if (v) { s += d; n++ } else if (d) throw new Error('changed a pixel outside the mark') } })
  return s / n
}
describe('removing things', () => {
  it('continues a soft gradient', () => expect(error((x, y) => [80 + x * 0.4, 120 + y * 0.3, 150])).toBeLessThan(6))
  it('continues tiles in line', () => expect(error((x, y) => (x % 24 < 3 || y % 16 < 2 ? [240, 240, 235] : [150, 180, 175]))).toBeLessThan(6))
  it('fills each side of a border from its own side', () => expect(error((_, y) => (y < 95 ? [200, 60, 90] : [240, 230, 210]))).toBeLessThan(25))
  it('never copies from places that are off limits', () => {
    const use = all.map((_, i) => (i % W > 160 ? 0 : 1)), img = picture(W, H, (x) => (x > 160 ? [255, 0, 0] : [0, 90, 90]))
    fillFrom(img, hole, use); hole.forEach((v, i) => { if (v) expect(img.data[i * 4]).toBeLessThan(60) })
  })
  it('says so when there is nothing to copy', () => { expect(fillFrom(picture(W, H, () => [9, 9, 9]), all, all)).toBe(false); expect(fillFrom(picture(W, H, () => [9, 9, 9]), new Uint8Array(W * H), all)).toBe(false) })
  it('tells a loop from a line', () => {
    const ring = Array.from({ length: 30 }, (_, i) => ({ x: Math.cos(i / 4.8), y: Math.sin(i / 4.8) }))
    expect(isLoop({ pts: ring, r: 0.1 })).toBe(true); expect(isLoop({ pts: ring.slice(0, 12), r: 0.1 })).toBe(false); expect(isLoop({ pts: [{ x: 0, y: 0 }], r: 0.1 })).toBe(false)
  })
})
