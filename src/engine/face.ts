import { emptyField } from './field'
import { solveSPD, wendland } from './rbf'
import type { FaceParams, Field, Pt } from './types'

// MediaPipe face mesh indices. "Right" is the person's right, i.e. the left side of the picture.
export const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]
export const EYE_R = [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7]
export const EYE_L = [263, 466, 388, 387, 386, 385, 384, 398, 362, 382, 381, 380, 374, 373, 390, 249]
export const BROW_R = [70, 63, 105, 66, 107, 55, 65, 52, 53, 46]
export const BROW_L = [300, 293, 334, 296, 336, 285, 295, 282, 283, 276]
export const LIPS_OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146]
const LIPS_INNER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95]
const IRIS_R = [468, 469, 470, 471, 472]
const IRIS_L = [473, 474, 475, 476, 477]
const NOSE_MID = [168, 6, 197, 195, 5, 4, 1, 2]
const NOSE_SIDE = [129, 358, 49, 279, 48, 278, 64, 294, 98, 327, 219, 439, 131, 360, 198, 420]
export const NOSTRILS = [[98, 97, 2, 326, 327, 309, 19, 79]]
/** Cheek points that follow the outline less and less towards the middle of the face. */
const CHEEKS = [50, 280, 205, 425, 36, 266, 187, 411]

export interface FaceFrame { centre: Pt; ux: Pt; uy: Pt; width: number }

/** Face-aligned axes (so a tilted head still slims sideways) and the face width. */
export function faceFrame(lm: Pt[]): FaceFrame {
  const a = lm[234], b = lm[454], eR = mid(lm[33], lm[133]), eL = mid(lm[263], lm[362])
  const dx = eL.x - eR.x, dy = eL.y - eR.y, l = Math.hypot(dx, dy) || 1
  const ux = { x: dx / l, y: dy / l }
  return { centre: mid(eR, eL), ux, uy: { x: -ux.y, y: ux.x }, width: Math.hypot(b.x - a.x, b.y - a.y) }
}
const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const smoothstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
const gauss = (x: number, s: number) => Math.exp(-(x * x) / (2 * s * s))

export interface Control { p: Pt; d: Pt }

/** Where each tracked landmark should move for these slider values (image units). */
export function faceControls(lm: Pt[], s: FaceParams): Control[] {
  const F = faceFrame(lm), W = F.width
  const loc = (p: Pt) => { const x = p.x - F.centre.x, y = p.y - F.centre.y; return { x: (x * F.ux.x + y * F.ux.y) / W, y: (x * F.uy.x + y * F.uy.y) / W } }
  const toWorld = (x: number, y: number): Pt => ({ x: (x * F.ux.x + y * F.uy.x) * W, y: (x * F.ux.y + y * F.uy.y) * W })
  const out: Control[] = []
  const add = (i: number, dx: number, dy: number) => out.push({ p: lm[i], d: toWorld(dx, dy) })
  const chinTip = loc(lm[152]), mouth = loc(mid(lm[13], lm[14])), jawY = (loc(lm[172]).y + loc(lm[397]).y) / 2
  const midX = (loc(lm[234]).x + loc(lm[454]).x) / 2

  // How far the face outline moves sideways at height y, per unit of distance from the middle.
  const inward = (y: number) => 0.15 * s.faceWidth * smoothstep(-0.32, 0.12, y) + (s.jaw > 0 ? 0.12 : 0.17) * s.jaw * gauss(y - jawY, 0.17)
  for (const i of OVAL) {
    const q = loc(lm[i])
    const chin = gauss(q.x - chinTip.x, 0.19) * smoothstep(mouth.y, chinTip.y, q.y)
    add(i, (q.x - midX) * inward(q.y), (s.chin > 0 ? 0.08 : 0.055) * s.chin * chin)
  }
  for (const [ring, iris] of [[EYE_R, IRIS_R], [EYE_L, IRIS_L]] as const) {
    const c = loc(mid(lm[ring[0]], lm[ring[8]])), k = 0.2 * s.eyes
    for (const i of [...ring, ...iris]) { const q = loc(lm[i]); add(i, (q.x - c.x) * k, (q.y - c.y) * k) }
  }
  for (const i of [...BROW_R, ...BROW_L]) add(i, 0, -0.012 * s.eyes)
  const noseX = loc(lm[1]).x
  for (const i of NOSE_MID) add(i, 0, 0)
  for (const i of NOSE_SIDE) add(i, (loc(lm[i]).x - noseX) * 0.24 * s.nose, 0)
  for (const i of LIPS_INNER) add(i, (loc(lm[i]).x - mouth.x) * 0.05 * s.lips, 0)
  for (const i of LIPS_OUTER) {
    const q = loc(lm[i])
    const edge = 1 - smoothstep(0.1, 0.2, Math.abs(q.x - mouth.x)) // corners stay put vertically
    add(i, (q.x - mouth.x) * 0.05 * s.lips, (q.y - mouth.y) * 0.36 * s.lips * edge)
  }
  for (const i of CHEEKS) { const q = loc(lm[i]); const side = q.x - midX; add(i, side * inward(q.y) * smoothstep(0.05, 0.48, Math.abs(side)), 0) }
  return out
}

export const isNeutral = (s: FaceParams) => Object.values(s).every((v) => Math.abs(v) < 1e-3)

/**
 * Smooth warp grid that carries every control point exactly to its target and is exactly zero
 * further than `reach` from the face, so nothing beyond that can move.
 */
export function faceField(lm: Pt[], s: FaceParams, grid = 144): Field | null {
  if (isNeutral(s)) return null
  const W = faceFrame(lm).width, reach = W * 0.55
  const c = faceControls(lm, s), n = c.length
  // Output -> source lookup: at the place a landmark lands, step back to where it came from.
  const at = c.map(({ p, d }) => ({ x: p.x + d.x, y: p.y + d.y }))
  const A = new Float64Array(n * n), B = new Float64Array(n * 2)
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) A[i * n + j] = A[j * n + i] = wendland(Math.hypot(at[i].x - at[j].x, at[i].y - at[j].y) / reach)
    A[i * n + i] += 1e-3 // keeps near-coincident landmarks from fighting
    B[i * 2] = -c[i].d.x; B[i * 2 + 1] = -c[i].d.y
  }
  const w = solveSPD(A, B, n, 2)
  const xs = at.map((p) => p.x), ys = at.map((p) => p.y)
  const f = emptyField(grid, grid, Math.min(...xs) - reach, Math.min(...ys) - reach, Math.max(...xs) + reach, Math.max(...ys) + reach)
  for (let gy = 0; gy < grid; gy++) for (let gx = 0; gx < grid; gx++) {
    const x = f.x0 + (gx / (grid - 1)) * (f.x1 - f.x0), y = f.y0 + (gy / (grid - 1)) * (f.y1 - f.y0)
    let dx = 0, dy = 0
    for (let i = 0; i < n; i++) {
      const ax = x - at[i].x, ay = y - at[i].y, r2 = (ax * ax + ay * ay) / (reach * reach)
      if (r2 < 1) { const k = wendland(Math.sqrt(r2)); dx += k * w[i * 2]; dy += k * w[i * 2 + 1] }
    }
    const o = (gy * grid + gx) * 2
    f.data[o] = dx; f.data[o + 1] = dy
  }
  return f
}
