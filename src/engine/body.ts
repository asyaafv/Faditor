import { emptyField, minJacobian } from './field'
import { faceFrame } from './face'
import type { Field, Pt } from './types'

/** Where one person's body is, row by row down the photo, in image units. */
export interface Body { y0: number; y1: number; centre: Float32Array; half: Float32Array }
export interface BodyEdit { slim: number; waist: number; waistAt: number }

const smoothstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
const ROWS = 96

/** Read the outline from the person mask (w×h, 0..1). `mine` says whether a pixel belongs to this person. */
export function findBody(lm: Pt[], person: Float32Array, w: number, h: number, mine: (x: number, y: number) => boolean): Body | null {
  const W = faceFrame(lm).width, y0 = lm[152].y, y1 = h / w
  if (y1 - y0 < W * 0.6) return null
  const c = new Float64Array(ROWS), a = new Float64Array(ROWS), n = new Float64Array(ROWS)
  for (let r = 0; r < ROWS; r++) {
    const y = Math.min(h - 1, Math.floor((y0 + ((y1 - y0) * (r + 0.5)) / ROWS) * w))
    let sum = 0, mx = 0, left = -1, right = 0
    for (let x = 0; x < w; x++) if (person[y * w + x] > 0.5 && mine(x, y)) { sum++; mx += x + 0.5; if (left < 0) left = x; right = x + 1 }
    if (sum < W * w * 0.15) continue
    const m = mx / sum
    n[r] = 1; c[r] = m / w; a[r] = Math.max(m - left, right - m) / w
  }
  if (n.reduce((s, v) => s + v, 0) < ROWS * 0.15) return null
  // Smooth a lot from row to row: arms and folds must not make the outline wobble.
  const s = ((W * 0.6) / (y1 - y0)) * ROWS, centre = new Float32Array(ROWS), half = new Float32Array(ROWS)
  for (let r = 0; r < ROWS; r++) {
    let k = 0, sc = 0, sa = 0
    for (let q = 0; q < ROWS; q++) if (n[q]) { const g = Math.exp(-((q - r) ** 2) / (2 * s * s)) + 1e-9; k += g; sc += g * c[q]; sa += g * a[q] }
    centre[r] = sc / k; half[r] = sa / k
  }
  return { y0, y1, centre, half }
}

/**
 * Narrow (or widen) one person around their own middle, from the shoulders down. The head keeps its
 * size, other people's faces stay put, and nothing is pulled in from beyond the photo's edge.
 */
export function bodyField(lm: Pt[], b: Body | null, e: BodyEdit, others: readonly Pt[][] = [], grid = 144): Field | null {
  if (!b || (Math.abs(e.slim) < 1e-3 && Math.abs(e.waist) < 1e-3)) return null
  const W = faceFrame(lm).width, f = emptyField(grid, grid, 0, b.y0, 1, b.y1), frames = others.map(faceFrame)
  const top = b.y0 + W * 1.2, waist = top + (Math.max(top, Math.min(b.y1, b.y0 + W * 5)) - top) * e.waistAt
  for (let gy = 0; gy < grid; gy++) {
    const t = gy / (grid - 1), y = b.y0 + t * (b.y1 - b.y0), r = Math.min(ROWS - 1.001, Math.max(0, t * ROWS - 0.5)), i = Math.floor(r)
    const c = b.centre[i] + (b.centre[i + 1] - b.centre[i]) * (r - i), half = b.half[i] + (b.half[i + 1] - b.half[i]) * (r - i)
    const k = -(0.17 * e.slim + 0.2 * e.waist * Math.exp(-((y - waist) ** 2) / (2 * (W * 0.75) ** 2))) * smoothstep(b.y0 + W * 0.15, b.y0 + W, y)
    for (let gx = 0; gx < grid; gx++) {
      const x = gx / (grid - 1), off = x - c, far = Math.abs(off)
      let d = k * off * (1 - smoothstep(half, half + Math.max(half * 0.9, W * 0.6), far))
      for (const q of frames) d *= smoothstep(0.7, 1.3, Math.hypot(x - q.centre.x, y - q.centre.y) / q.width)
      const room = (d < 0 ? x : 1 - x) * 0.5, m = Math.abs(d)
      if (m > 0) d = room > 0 ? (Math.sign(d) * m) / (1 + (m / room) ** 4) ** 0.25 : 0
      f.data[(gy * grid + gx) * 2] = d
    }
  }
  for (let t = 0; t < 12 && minJacobian(f) < 0.25; t++) for (let i = 0; i < f.data.length; i++) f.data[i] *= 0.85
  return f
}
