import { emptyField, minJacobian } from './field'
import { solveSPD, wendland } from './rbf'
import { NO_MOVES, type FaceParams, type Field, type MoveKey, type Moves, type Pt } from './types'

// MediaPipe face mesh indices. "Right" is the person's right, i.e. the left side of the picture.
export const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]
export const EYE_R = [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7]
export const EYE_L = [263, 466, 388, 387, 386, 385, 384, 398, 362, 382, 381, 380, 374, 373, 390, 249]
export const BROW_R = [70, 63, 105, 66, 107, 55, 65, 52, 53, 46]
export const BROW_L = [300, 293, 334, 296, 336, 285, 295, 282, 283, 276]
export const LIPS_OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146]
export const LIPS_INNER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95]
export const IRIS_R = [468, 469, 470, 471, 472]
export const IRIS_L = [473, 474, 475, 476, 477]
const NOSE_MID = [168, 6, 197, 195, 5, 4, 1, 2]
const NOSE_SIDE = [129, 358, 49, 279, 48, 278, 64, 294, 98, 327, 219, 439, 131, 360, 198, 420]
export const NOSTRILS = [[98, 97, 2, 326, 327, 309, 19, 79]]
/** Cheek points that follow the outline less and less towards the middle of the face. */
const CHEEKS = [50, 280, 205, 425, 36, 266, 187, 411]

/** Jawline from ear to ear through the chin. */
export const JAW = [172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397]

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

/** Furthest a feature can be moved sideways and up or down, in face widths. */
export const MOVE_RANGE: Record<MoveKey, Pt> = { eyeR: { x: 0.04, y: 0.04 }, eyeL: { x: 0.04, y: 0.04 }, browR: { x: 0.04, y: 0.05 }, browL: { x: 0.04, y: 0.05 }, nose: { x: 0.05, y: 0.05 }, mouth: { x: 0.06, y: 0.05 } }
/** The bridge follows the nose less and less towards the eyes. */
const BRIDGE: Record<number, number> = { 168: 0, 6: 0.12, 197: 0.4, 195: 0.7 }

export interface Control { p: Pt; d: Pt }

/** Where each tracked landmark should move for these slider values (image units). */
export function faceControls(lm: Pt[], s: FaceParams, moves: Moves = NO_MOVES, tuck = 0): Control[] {
  const F = faceFrame(lm), W = F.width
  const loc = (p: Pt) => { const x = p.x - F.centre.x, y = p.y - F.centre.y; return { x: (x * F.ux.x + y * F.ux.y) / W, y: (x * F.uy.x + y * F.uy.y) / W } }
  const toWorld = (x: number, y: number): Pt => ({ x: (x * F.ux.x + y * F.uy.x) * W, y: (x * F.ux.y + y * F.uy.y) * W })
  const out: Control[] = []
  const add = (i: number, dx: number, dy: number, part?: MoveKey, share = 1) => {
    if (part) { dx += moves[part].x * MOVE_RANGE[part].x * share; dy += moves[part].y * MOVE_RANGE[part].y * share }
    out.push({ p: lm[i], d: toWorld(dx, dy) })
  }
  const chinTip = loc(lm[152]), mouth = loc(mid(lm[13], lm[14])), jawY = (loc(lm[172]).y + loc(lm[397]).y) / 2
  // A smile lifts and widens the corners most and dips the middle a touch, so the lips bend into a curve.
  const longer = 0.05 * s.lips + 0.2 * s.lipLength
  const half = Math.abs(loc(lm[291]).x - loc(lm[61]).x) / 2 || 1, glad = Math.max(0, s.smile)
  const smile = (x: number) => { const t = Math.min(1, Math.abs(x - mouth.x) / half) ** 1.8; return { x: Math.sign(x - mouth.x) * t * (0.012 * s.smile + 0.026 * glad), y: (0.008 * (1 - t) - 0.055 * t) * s.smile } }
  const midX = (loc(lm[234]).x + loc(lm[454]).x) / 2

  // How far the face outline moves sideways at height y, per unit of distance from the middle.
  const inward = (y: number) => 0.15 * s.faceWidth * smoothstep(-0.32, 0.12, y) + (s.jaw > 0 ? 0.12 : 0.17) * s.jaw * gauss(y - jawY, 0.17)
  for (const i of OVAL) {
    const q = loc(lm[i])
    const chin = gauss(q.x - chinTip.x, 0.19) * smoothstep(mouth.y, chinTip.y, q.y)
    add(i, (q.x - midX) * inward(q.y), (s.chin > 0 ? 0.08 : 0.055) * s.chin * chin)
  }
  for (const [ring, iris, part] of [[EYE_R, IRIS_R, 'eyeR'], [EYE_L, IRIS_L, 'eyeL']] as const) {
    const c = loc(mid(lm[ring[0]], lm[ring[8]])), k = 0.2 * s.eyes
    ;[...ring, ...iris].forEach((i, n) => { const q = loc(lm[i]); add(i, (q.x - c.x) * k, (q.y - c.y) * k - (n > 8 && n < 16 ? 0.007 * glad : 0), part) }) // a real smile lifts the lower lids
  }
  // Both lists run along the top of the brow and back underneath, so i and 9 - i face each other.
  for (const [ids, part] of [[BROW_R, 'browR'], [BROW_L, 'browL']] as const) ids.forEach((i, n) => {
    const q = loc(lm[i]), m = loc(mid(lm[i], lm[ids[9 - n]]))
    add(i, 0, (q.y - m.y) * (s.brows > 0 ? 0.6 : 0.5) * s.brows - 0.012 * s.eyes, part)
  })
  const noseX = loc(lm[1]).x
  for (const i of NOSE_MID) add(i, 0, 0, 'nose', BRIDGE[i] ?? 1)
  for (const i of NOSE_SIDE) add(i, (loc(lm[i]).x - noseX) * 0.24 * s.nose, 0, 'nose', i === 198 || i === 420 ? 0.8 : 1)
  for (const i of LIPS_INNER) { const q = loc(lm[i]), m = smile(q.x); add(i, (q.x - mouth.x) * longer + m.x, m.y, 'mouth') }
  for (const i of LIPS_OUTER) {
    const q = loc(lm[i])
    const edge = 1 - smoothstep(0.1, 0.2, Math.abs(q.x - mouth.x)) // corners stay put vertically
    const m = smile(q.x)
    add(i, (q.x - mouth.x) * longer + m.x, (q.y - mouth.y) * 0.36 * s.lips * edge + m.y, 'mouth')
  }
  for (const i of CHEEKS) { const q = loc(lm[i]); const side = q.x - midX; add(i, side * inward(q.y) * smoothstep(0.05, 0.48, Math.abs(side)), -0.02 * glad) }
  // Draw what hangs below the jaw up behind it and in from the sides; the jawline itself stays.
  if (tuck) for (const i of JAW) {
    // Full strength under the chin, nothing at the corners of the jaw, so the jaw keeps a clean line.
    const q = loc(lm[i]), k = tuck * (1 - smoothstep(0.35, 1, Math.abs(q.x - chinTip.x) / (Math.abs(loc(lm[397]).x - loc(lm[172]).x) / 2 || 1)))
    for (const [below, up] of [[0.1, 0.028], [0.2, 0.05]]) {
      const w = toWorld(0, below)
      out.push({ p: { x: lm[i].x + w.x, y: lm[i].y + w.y }, d: toWorld(-(q.x - chinTip.x) * 0.14 * k, -up * k) })
    }
  }
  return out
}

export const isNeutral = (s: FaceParams) => Object.values(s).every((v) => Math.abs(v) < 1e-3)

/**
 * Smooth warp grid that carries every control point exactly to its target and is exactly zero
 * further than `reach` from the face, so nothing beyond that can move. Other people's faces are
 * pinned in place, so editing one person leaves the one beside them alone. `hairTop` is how high the
 * hair reaches, where 1 is the top of the face; volume lifts the crown between the two.
 */
export function faceField(lm: Pt[], s: FaceParams, grid = 144, volume = 0, others: readonly Pt[][] = [], hairTop = 1.5, moves: Moves = NO_MOVES, tuck = 0): Field | null {
  const moved = Object.values(moves).some((m) => Math.abs(m.x) + Math.abs(m.y) > 1e-3), shape = moved || tuck > 1e-3 || !isNeutral(s)
  if (!shape && Math.abs(volume) < 1e-3) return null
  const F = faceFrame(lm), W = F.width, reach = W * 0.55
  const c = shape ? faceControls(lm, s, moves, tuck) : [], own = c.length
  if (shape) for (const o of others) for (const i of OVAL) {
    const p = o[i]
    if (OVAL.some((j) => Math.hypot(lm[j].x - p.x, lm[j].y - p.y) < reach) && c.every((q) => Math.hypot(q.p.x - p.x, q.p.y - p.y) > W * 0.03)) c.push({ p, d: { x: 0, y: 0 } })
  }
  const n = c.length
  // Output -> source lookup: at the place a landmark lands, step back to where it came from.
  const at = c.map(({ p, d }) => ({ x: p.x + d.x, y: p.y + d.y }))
  const A = new Float64Array(n * n), B = new Float64Array(n * 2)
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) A[i * n + j] = A[j * n + i] = wendland(Math.hypot(at[i].x - at[j].x, at[i].y - at[j].y) / reach)
    A[i * n + i] += 1e-3 // keeps near-coincident landmarks from fighting
    B[i * 2] = -c[i].d.x; B[i * 2 + 1] = -c[i].d.y
  }
  const w = n ? solveSPD(A, B, n, 2) : B
  const top = lm[10], chin = lm[152], mx = (top.x + chin.x) / 2, my = (top.y + chin.y) / 2, tall = Math.hypot(top.x - chin.x, top.y - chin.y) / 2
  const around = [...at.slice(0, own), ...OVAL.map((i) => lm[i])], xs = around.map((p) => p.x), ys = around.map((p) => p.y), m = volume ? Math.max(reach, tall * 2.7 * Math.max(0.25, hairTop - 1)) : reach
  const f = emptyField(grid, grid, Math.min(...xs) - m, Math.min(...ys) - m, Math.max(...xs) + m, Math.max(...ys) + m)
  // Distance from the middle of the face, where 1 is roughly its outline, and how far down that is.
  const oval = (x: number, y: number) => { const rx = x - mx, ry = y - my, u = (rx * F.ux.x + ry * F.ux.y) / (W * 0.5), v = (rx * F.uy.x + ry * F.uy.y) / tall; return { e: Math.hypot(u, v), v } }
  const edge = volume ? Math.max(...OVAL.map((i) => oval(lm[i].x, lm[i].y)).filter((q) => q.v < 0).map((q) => q.e)) : 1
  for (let gy = 0; gy < grid; gy++) for (let gx = 0; gx < grid; gx++) {
    const x = f.x0 + (gx / (grid - 1)) * (f.x1 - f.x0), y = f.y0 + (gy / (grid - 1)) * (f.y1 - f.y0)
    let dx = 0, dy = 0
    for (let i = 0; i < n; i++) {
      const ax = x - at[i].x, ay = y - at[i].y, r2 = (ax * ax + ay * ay) / (reach * reach)
      if (r2 < 1) { const k = wendland(Math.sqrt(r2)); dx += k * w[i * 2]; dy += k * w[i * 2 + 1] }
    }
    if (volume) {
      // Volume lifts the crown: nothing at the hairline, most at the top of the hair, nothing at ear level.
      const rx = x - mx, ry = y - my, l = Math.hypot(rx, ry) || 1
      const { e, v } = oval(x, y)
      const thick = Math.max(0.25, hairTop - 1)
      let g = smoothstep(edge, Math.max(edge + 0.2, 1 + thick), e) * (1 - smoothstep(Math.max(edge + 0.2, 1 + thick), 1 + thick * 2.6, e)) * smoothstep(0.1, 0.75, -v / (e || 1))
      for (const o of others) { const q = faceFrame(o); g *= smoothstep(0.7, 1.2, Math.hypot(x - q.centre.x, y - q.centre.y) / q.width) }
      const lift = g * volume * 0.24 * thick * tall
      dx -= (rx / l) * lift; dy -= (ry / l) * lift
    }
    const o = (gy * grid + gx) * 2
    f.data[o] = dx; f.data[o + 1] = dy
  }
  // Two faces almost touching, or several strong changes in one spot, leave little room to blend. Ease off rather than let the picture fold.
  if (volume || shape) for (let t = 0; t < 12 && minJacobian(f) < 0.15; t++) for (let i = 0; i < f.data.length; i++) f.data[i] *= 0.85
  return f
}
