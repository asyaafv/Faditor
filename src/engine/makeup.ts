import { BROW_L, BROW_R, EYE_L, EYE_R, IRIS_L, IRIS_R, LIPS_INNER, JAW, LIPS_OUTER, OVAL, faceFrame } from './face'
import { blur } from './imaging'
import type { Pt } from './types'

/** Order of the masks. Four go into each layer of the texture; keep in step with shaders.ts. */
export const MASKS = ['lips', 'shadow', 'liner', 'lashes', 'blush', 'contour', 'highlight', 'brows', 'white', 'iris', 'under', 'eyeArea', 'wing', 'base', 'underChin', 'mouth'] as const
export type Mask = (typeof MASKS)[number]
export const LAYERS = Math.ceil(MASKS.length / 4)

const mix = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
/** Point at fraction t (0..1) along a list of points. */
export const along = (p: readonly Pt[], t: number): Pt => {
  const f = Math.min(1, Math.max(0, t)) * (p.length - 1), i = Math.min(p.length - 2, Math.floor(f))
  return mix(p[i], p[i + 1], f - i)
}

const EYES = [
  { ring: EYE_R, iris: IRIS_R, brow: [46, 53, 52, 65, 55] },
  { ring: EYE_L, iris: IRIS_L, brow: [276, 283, 282, 295, 285] },
]
/** Upper lid (outer to inner corner), lower lid and the underside of the brow, for one eye. */
export function eyeLines(lm: Pt[], side: 0 | 1) {
  const e = EYES[side], ring = e.ring.map((i) => lm[i])
  return { upper: ring.slice(0, 9), lower: [ring[0], ...ring.slice(9).reverse(), ring[8]], ring, brow: e.brow.map((i) => lm[i]), iris: e.iris.map((i) => lm[i]) }
}

/** Eyeliner along the upper lid: thin at the inner corner, thicker outside. `wing` is the flick alone. */
export function linerShape(lm: Pt[], side: 0 | 1): { line: Pt[]; wing: Pt[] } {
  const F = faceFrame(lm), W = F.width, { upper } = eyeLines(lm, side)
  const up = (p: Pt, k: number): Pt => ({ x: p.x - F.uy.x * k * W, y: p.y - F.uy.y * k * W })
  const N = 24, low: Pt[] = [], top: Pt[] = []
  for (let i = 0; i <= N; i++) { const t = i / N, p = along(upper, t); low.push(up(p, -0.002)); top.push(up(p, 0.005 + 0.011 * (1 - t) ** 1.2)) }
  const out = side ? 1 : -1, c = upper[0]
  const tip = { x: c.x + (F.ux.x * out * 0.062 - F.uy.x * 0.036) * W, y: c.y + (F.ux.y * out * 0.062 - F.uy.y * 0.036) * W }
  return { line: [...low, ...top.reverse()], wing: [up(c, -0.003), tip, up(along(upper, 0.16), 0.013), along(upper, 0.12)] }
}

export interface Box { x0: number; y0: number; size: number }
export const maskBox = (lm: Pt[]): Box => {
  const xs = OVAL.map((i) => lm[i].x), ys = OVAL.map((i) => lm[i].y), W = faceFrame(lm).width
  const half = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2 + W * 0.08
  const below = W * 0.22 // room under the chin
  return { x0: (Math.min(...xs) + Math.max(...xs)) / 2 - half - below / 2, y0: (Math.min(...ys) + Math.max(...ys)) / 2 - half, size: half * 2 + below }
}

/** Draw every makeup and eye mask for one face, n×n over the face's box. */
export function faceMasks(lm: Pt[], n: number): { box: Box; planes: Record<Mask, Float32Array> } {
  const box = maskBox(lm), F = faceFrame(lm), k = n / box.size, W = F.width * k
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = n
  const g = canvas.getContext('2d', { willReadFrequently: true })!
  g.lineJoin = g.lineCap = 'round'
  const P = (p: Pt): [number, number] => [(p.x - box.x0) * k, (p.y - box.y0) * k]
  /** Closed curve through the midpoints, so no landmark shows up as a corner. */
  const path = (pts: readonly Pt[], round = true) => {
    g.beginPath()
    if (round) {
      g.moveTo(...P(mix(pts[pts.length - 1], pts[0], 0.5)))
      pts.forEach((p, i) => g.quadraticCurveTo(...P(p), ...P(mix(p, pts[(i + 1) % pts.length], 0.5))))
    } else pts.forEach((p, i) => (i ? g.lineTo(...P(p)) : g.moveTo(...P(p))))
    g.closePath()
  }
  const plane = (draw: () => void, soft: number): Float32Array => {
    g.globalAlpha = 1; g.clearRect(0, 0, n, n); g.fillStyle = g.strokeStyle = '#fff'
    draw()
    const d = g.getImageData(0, 0, n, n).data, m = new Float32Array(n * n)
    for (let i = 0; i < m.length; i++) m[i] = d[i * 4 + 3] / 255
    return soft * W < 0.4 ? m : blur(m, n, n, soft * W)
  }
  const times = (a: Float32Array, b: Float32Array, invert = false) => a.map((v, i) => v * (invert ? 1 - b[i] : b[i]))
  const up = (p: Pt, a: number): Pt => ({ x: p.x - F.uy.x * a * F.width, y: p.y - F.uy.y * a * F.width })
  const L = (i: number) => lm[i], ids = (a: readonly number[]) => a.map(L), both = [eyeLines(lm, 0), eyeLines(lm, 1)] as const, sides = [0, 1] as const

  const face = plane(() => { path(ids(OVAL)); g.fill() }, 0.02)
  const open = plane(() => both.forEach((e) => { path(e.ring, false); g.fill() }), 0.002)
  const mouth = plane(() => { path(ids(LIPS_INNER), false); g.fill() }, 0.003)
  const lips = times(plane(() => { path(ids(LIPS_OUTER)); g.fill(); g.lineWidth = W * 0.006; g.stroke() }, 0.006), mouth, true)
  const irisDisc = (grow: number) => plane(() => both.forEach((e) => {
    const [x, y] = P(e.iris[0]), r = e.iris.slice(1).reduce((s, p) => s + Math.hypot(P(p)[0] - x, P(p)[1] - y), 0) / 4
    g.beginPath(); g.arc(x, y, r * grow, 0, 7); g.fill()
  }), 0.003)
  const inner = open.map((v) => Math.max(0, v * 2 - 1)) // stay clear of the lash line
  const pupil = irisDisc(0.36), iris = times(irisDisc(0.96), open).map((v, i) => v * (1 - 0.85 * pupil[i])), white = times(inner, irisDisc(1.1), true)

  // Shadow: strongest at the lid, fading out before the brow.
  const lid = (top: number, soft: number) => plane(() => both.forEach((e) => {
    const N = 16, lo: Pt[] = [], hi: Pt[] = []
    for (let i = 0; i <= N; i++) { const t = i / N, a = along(e.upper, t); lo.push(up(a, -0.012)); hi.push(mix(a, along(e.brow, t), top)) }
    path([...lo, ...hi.reverse()]); g.fill()
  }), soft)
  const near = lid(0.42, 0.012), far = lid(0.72, 0.028)
  const shadow = times(near.map((v, i) => v * 0.55 + far[i] * 0.45), open, true)

  const liner = plane(() => sides.forEach((s) => { path(linerShape(lm, s).line, false); g.fill() }), 0.0016)
  const wing = plane(() => sides.forEach((s) => { path(linerShape(lm, s).wing, false); g.fill() }), 0.0018)
  const lashes = plane(() => sides.forEach((s) => {
    const { upper } = both[s], out = s ? 1 : -1, N = 30, half = { x: F.ux.x * 0.0021 * F.width, y: F.ux.y * 0.0021 * F.width }
    for (let i = 0; i <= N; i++) {
      const t = 0.02 + 0.86 * (i / N), a = along(upper, t), vary = Math.sin(i * 12.9898 + s) ** 2
      const len = (0.026 + 0.03 * (1 - t) ** 1.3) * (0.86 + 0.14 * vary), lean = out * (0.75 - 1.15 * t)
      const tip = { x: a.x + (F.ux.x * lean * len - F.uy.x * len) * F.width, y: a.y + (F.ux.y * lean * len - F.uy.y * len) * F.width }
      const bend = up(mix(a, tip, 0.55), -0.18 * len)
      g.beginPath(); g.moveTo(...P({ x: a.x - half.x, y: a.y - half.y }))
      g.quadraticCurveTo(...P(bend), ...P(tip))
      g.quadraticCurveTo(...P({ x: bend.x + half.x, y: bend.y + half.y }), ...P({ x: a.x + half.x, y: a.y + half.y })); g.fill()
    }
  }), 0.001)

  const oval = (c: Pt, to: Pt, a: number, b: number) => { const [x, y] = P(c), [u, v] = P(to); g.beginPath(); g.ellipse(x, y, a * W, b * W, Math.atan2(v - y, u - x), 0, 7); g.fill() }
  const stroke = (pts: Pt[], width: number) => { g.lineWidth = width * W; g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(...P(p)) : g.moveTo(...P(p)))); g.stroke() }
  const blush = times(plane(() => { oval(mix(L(50), L(205), 0.2), L(234), 0.13, 0.07); oval(mix(L(280), L(425), 0.2), L(454), 0.13, 0.07) }, 0.05), face)
  const contour = times(plane(() => {
    stroke([mix(L(93), L(132), 0.3), mix(L(187), L(147), 0.4)], 0.055); stroke([mix(L(323), L(361), 0.3), mix(L(411), L(376), 0.4)], 0.055)
    g.globalAlpha = 0.7
    stroke(ids([58, 172, 136, 150]), 0.04); stroke(ids([288, 397, 365, 379]), 0.04)
    stroke(ids([162, 21, 54, 103]), 0.05); stroke(ids([389, 251, 284, 332]), 0.05)
  }, 0.032), face)
  const highlight = times(plane(() => {
    oval(mix(L(117), L(123), 0.4), L(227), 0.075, 0.018); oval(mix(L(346), L(352), 0.4), L(447), 0.075, 0.018)
    stroke(ids([6, 197, 195, 5]), 0.018); oval(up(L(0), 0.012), L(267), 0.022, 0.008)
    g.globalAlpha = 0.6
    oval(mix(L(9), L(151), 0.7), L(10), 0.07, 0.06)
  }, 0.018), face)
  const brows = plane(() => { path(ids(BROW_R)); g.fill(); path(ids(BROW_L)); g.fill() }, 0.008)
  const under = times(plane(() => both.forEach((e) => {
    const N = 14, hi: Pt[] = [], lo: Pt[] = []
    for (let i = 0; i <= N; i++) { const t = i / N, a = along(e.lower, t); hi.push(up(a, -0.016)); lo.push(up(a, -0.022 - 0.075 * Math.sin(Math.PI * (0.12 + 0.8 * t)))) }
    path([...hi, ...lo.reverse()]); g.fill()
  }), 0.014), open, true)
  /** The whole face except lips and eyes, for foundation: goes right up to the features. */
  const base = times(times(times(face, lips, true), mouth, true), open, true)
  const eyeArea = plane(() => both.forEach((e) => { path(e.ring, false); g.lineWidth = W * 0.05; g.fill(); g.stroke() }), 0.014)
  const underChin = times(plane(() => { const jaw = ids(JAW); path([...jaw, ...jaw.map((p) => up(p, -0.2)).reverse()]); g.fill() }, 0.035), face, true)
  return { box, planes: { lips, shadow, liner, lashes, blush, contour, highlight, brows, white, iris, under, eyeArea, wing, base, underChin, mouth } }
}
