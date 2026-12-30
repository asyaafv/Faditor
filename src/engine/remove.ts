import { bilinear, blur } from './imaging'
import type { Pt } from './types'

/** One brush stroke over something unwanted. Points are in image units, r is the brush radius. */
export interface Stroke { pts: Pt[]; r: number }

/** Drawing a loop around something selects everything inside it. */
export const isLoop = (s: Stroke) => {
  const a = s.pts[0], b = s.pts[s.pts.length - 1]
  let far = 0
  for (const p of s.pts) far = Math.max(far, Math.hypot(p.x - a.x, p.y - a.y))
  return far > s.r * 3 && Math.hypot(a.x - b.x, a.y - b.y) < s.r * 2.5
}

/** `busy` is how much detail there is around a pixel, so petals get matched with petals, not with plain wrapping. */
interface Level { w: number; h: number; rgb: Float32Array; hole: Uint8Array; ok: Uint8Array; busy: Float32Array; tone: Float32Array }

/** Local contrast (busy) and local average colour (tone) over the known pixels. */
function describe(l: Omit<Level, 'busy' | 'tone'>): Level {
  const { w, h, rgb, hole } = l, busy = new Float32Array(w * h), tone = new Float32Array(w * h * 3), Q = 4
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let n = 0, sq = 0
    const m = [0, 0, 0]
    for (let v = Math.max(0, y - Q); v <= Math.min(h - 1, y + Q); v++) for (let u = Math.max(0, x - Q); u <= Math.min(w - 1, x + Q); u++) {
      const i = v * w + u
      if (hole[i]) continue
      n++
      for (let c = 0; c < 3; c++) { const a = rgb[i * 3 + c]; m[c] += a; sq += a * a }
    }
    const o = y * w + x
    if (n) { for (let c = 0; c < 3; c++) { m[c] /= n; tone[o * 3 + c] = m[c] } busy[o] = 2 * Math.sqrt(Math.max(0, sq / n - m[0] ** 2 - m[1] ** 2 - m[2] ** 2)) }
  }
  return { ...l, busy, tone }
}

/** Shrink by averaging known pixels only. A small pixel counts as missing if any of it is. */
function shrink(l: Level, w: number, h: number): Level {
  const rgb = new Float32Array(w * h * 3), hole = new Uint8Array(w * h), ok = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.floor((x * l.w) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * l.w) / w)), y0 = Math.floor((y * l.h) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * l.h) / h))
    let n = 0, all = 0, good = 0, r = 0, g = 0, b = 0
    for (let v = y0; v < y1; v++) for (let u = x0; u < x1; u++) {
      const i = v * l.w + u
      all++; good += l.ok[i]
      if (!l.hole[i]) { n++; r += l.rgb[i * 3]; g += l.rgb[i * 3 + 1]; b += l.rgb[i * 3 + 2] }
    }
    const o = y * w + x
    if (n) { rgb[o * 3] = r / n; rgb[o * 3 + 1] = g / n; rgb[o * 3 + 2] = b / n }
    hole[o] = n < all ? 1 : 0; ok[o] = good === all ? 1 : 0
  }
  return describe({ w, h, rgb, hole, ok })
}

/** Steps from each missing pixel to the nearest known one. */
function depth(l: Level): Float32Array {
  const { w, h, hole } = l, d = new Float32Array(w * h).map((_, i) => (hole[i] ? 1e6 : 0))
  for (let i = 0; i < w * h; i++) if (hole[i]) d[i] = Math.min(d[i], (i % w ? d[i - 1] : 1e6) + 1, (i >= w ? d[i - w] : 1e6) + 1)
  for (let i = w * h - 1; i >= 0; i--) if (hole[i]) d[i] = Math.min(d[i], (i % w < w - 1 ? d[i + 1] : 1e6) + 1, (i < w * (h - 1) ? d[i + w] : 1e6) + 1)
  return d
}

/** Carry colour, tone and detail inwards from the edge: a rough idea of what belongs where in the hole. */
function spread(l: Level, passes: number) {
  const { w, h, hole } = l, d = depth(l), order = Array.from({ length: w * h }, (_, i) => i).filter((i) => hole[i]).sort((a, b) => d[a] - d[b])
  const near = (i: number) => [i % w ? i - 1 : -1, i % w < w - 1 ? i + 1 : -1, i - w, i + w].filter((j) => j >= 0 && j < w * h)
  const planes: [Float32Array, number][] = [[l.rgb, 3], [l.tone, 3], [l.busy, 1]], done = hole.map((v) => 1 - v)
  const from = order.map((i) => { const a = near(i), known = a.filter((j) => done[j]); done[i] = 1; return [known.length ? known : a, a] })
  // One pass inwards keeps to the nearest edge; further ones even it out into a gradual blend.
  for (let pass = 0; pass < passes; pass++) order.forEach((i, t) => {
    const a = from[t][pass ? 1 : 0]
    for (const [p, n] of planes) for (let c = 0; c < n; c++) p[i * n + c] = a.reduce((s, j) => s + p[j * n + c], 0) / a.length
  })
}
/** How different two places are in kind: average colour and amount of detail. */
const unlike = ({ tone, busy }: Level, a: number, b: number) => (tone[a * 3] - tone[b * 3]) ** 2 + (tone[a * 3 + 1] - tone[b * 3 + 1]) ** 2 + (tone[a * 3 + 2] - tone[b * 3 + 2]) ** 2 + (busy[a] - busy[b]) ** 2

/** How much exact pixel agreement counts next to matching in kind. High values favour plain areas. */
const PIXELS = 0.2
interface Shift { x: number; y: number }
const thin = (a: number[], n: number) => { const k = Math.max(1, a.length / n); return Array.from({ length: Math.min(a.length, n) }, (_, i) => a[Math.floor(i * k)]) }
/** Where pixel i ends up after a shift, or -1 if that is outside, missing or off limits. */
const donor = (l: { w: number; h: number; hole: Uint8Array; ok: Uint8Array }, i: number, s: Shift) => {
  const x = (i % l.w) + s.x, y = Math.floor(i / l.w) + s.y, q = y * l.w + x
  return x >= 0 && y >= 0 && x < l.w && y < l.h && !l.hole[q] && l.ok[q] ? q : -1
}
/** Known pixels within `reach` of the given ones. */
function edgeOf(l: Level, open: number[], reach: number): number[] {
  const near = new Uint8Array(l.w * l.h).fill(1)
  for (const i of open) near[i] = 0
  const d = depth({ ...l, hole: near }), out: number[] = []
  for (let i = 0; i < near.length; i++) if (near[i] && d[i] <= reach && !l.hole[i] && l.ok[i]) out.push(i)
  return out
}
/** How badly the picture and its shifted copy disagree, pixel by pixel, along the edge. */
function mismatch(l: Level, edge: number[], s: Shift): number {
  let sum = 0, n = 0
  for (const i of edge) { const q = donor(l, i, s); if (q >= 0) { n++; for (let c = 0; c < 3; c++) sum += Math.min(0.1, (l.rgb[i * 3 + c] - l.rgb[q * 3 + c]) ** 2) } }
  return n > edge.length * 0.2 ? sum / n : Infinity
}
function align(l: Level, edge: number[], s: Shift, reach: number): { at: Shift; cost: number } {
  let at = s, cost = Infinity
  for (let y = -reach; y <= reach; y++) for (let x = -reach; x <= reach; x++) { const t = { x: s.x + x, y: s.y + y }, c = mismatch(l, edge, t); if (c < cost) { cost = c; at = t } }
  return { at, cost }
}

/**
 * Split the gap where it borders different things, say petals above and wrapping below, so that each
 * part is filled from its own kind. Gives up to four lists of pixels.
 */
function zones(l: Level, open: number[]): number[][] {
  const f = (i: number) => [l.tone[i * 3], l.tone[i * 3 + 1], l.tone[i * 3 + 2], l.busy[i]], gap = (a: number[], b: number[]) => a.reduce((s, v, c) => s + (v - b[c]) ** 2, 0)
  const split = (list: number[], depth: number): number[][] => {
    if (list.length < 24 || !depth) return [list]
    const start = f(list[0])
    let a = f(list.reduce((m, i) => (gap(f(i), start) > gap(f(m), start) ? i : m))), b = f(list.reduce((m, i) => (gap(f(i), a) > gap(f(m), a) ? i : m))), one: number[] = [], two: number[] = []
    for (let t = 0; t < 8; t++) {
      one = []; two = []
      for (const i of list) (gap(f(i), a) <= gap(f(i), b) ? one : two).push(i)
      if (!one.length || !two.length) return [list]
      const mean = (q: number[]) => q.reduce((s, i) => f(i).map((v, c) => s[c] + v / q.length), [0, 0, 0, 0])
      a = mean(one); b = mean(two)
    }
    return gap(a, b) < 0.02 || Math.min(one.length, two.length) < list.length * 0.08 ? [list] : [...split(one, depth - 1), ...split(two, depth - 1)]
  }
  return split(open, 2)
}

/**
 * Fill the marked pixels of a picture with whole pieces of what lies nearby: first the piece that
 * suits the entire gap best, then further ones for whatever that left open. Pieces are chosen on a
 * tiny copy, lined up on a bigger one and then at full size, and toned to match their surroundings.
 * `use` says which pixels may be copied from. Returns false if there is nothing to copy.
 */
export function fillFrom(img: ImageData, hole: Uint8Array, use: Uint8Array): boolean {
  const { width: W, height: H, data } = img, n = W * H, rgb = new Float32Array(n * 3), none = new Float32Array()
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = data[i * 4 + c] / 255
  const full: Level = { w: W, h: H, rgb, hole, ok: use, busy: none, tone: none }
  const sized = (edge: number) => { const k = Math.min(1, edge / Math.max(W, H)); return shrink(full, Math.max(1, Math.round(W * k)), Math.max(1, Math.round(H * k))) }
  const small = sized(90), mid = sized(400), missing = (l: Level) => Array.from({ length: l.w * l.h }, (_, i) => i).filter((i) => l.hole[i])
  const gap = missing(small)
  if (!gap.length) return false
  spread(small, 2); spread(mid, 25)
  const parts = zones(small, gap), planes = parts.map((z) => { const m = new Float32Array(small.w * small.h); for (const i of z) m[i] = 1; return blur(m, small.w, small.h, 1.2) })
  /** Which part a pixel of a bigger copy belongs to, with a smooth line between them. */
  const partOf = (l: { w: number; h: number }, i: number) => {
    const x = (((i % l.w) + 0.5) / l.w) * small.w - 0.5, y = ((Math.floor(i / l.w) + 0.5) / l.h) * small.h - 0.5
    let top = 0, most = -1
    if (parts.length > 1) planes.forEach((m, k) => { const v = bilinear(m, small.w, small.h, x, y); if (v > most) { most = v; top = k } })
    return top
  }
  const midGap = missing(mid)
  const size = Math.sqrt(gap.length), up = (s: Shift, a: Level, b: Level): Shift => ({ x: Math.round((s.x * b.w) / a.w), y: Math.round((s.y * b.h) / a.h) })
  const found = parts.map((part, k) => {
  const pieces: Shift[] = []
  let open = part, openMid = midGap.filter((i) => partOf(mid, i) === k)
  while (open.length && pieces.length < 8) {
    const inner = thin(open, 220), ring = thin(edgeOf(small, open, 4), 160), list: { s: Shift; cost: number }[] = []
    for (let y = -small.h; y < small.h; y++) for (let x = -small.w; x < small.w; x++) {
      const far = Math.hypot(x, y), s = { x, y }
      if (far < 2) continue
      let sum = 0, k = 0, bad = 0
      for (const i of inner) { const q = donor(small, i, s); if (q < 0) { if (++bad > inner.length * 0.5) break } else { sum += unlike(small, i, q); k++ } }
      if (bad > inner.length * 0.5) continue
      for (const i of ring) { const q = donor(small, i, s); if (q >= 0) { sum += unlike(small, i, q); k++ } }
      // Near is better than far, and a complete piece better than one with gaps.
      list.push({ s, cost: (sum / k + 1e-4) * (1 + (0.06 * far) / size) * (1 + (2 * bad) / inner.length) })
    }
    if (!list.length) break
    list.sort((a, b) => a.cost - b.cost)
    const picks: typeof list = []
    for (const c of list) { if (picks.every((p) => Math.hypot(p.s.x - c.s.x, p.s.y - c.s.y) > 1.5)) picks.push(c); if (picks.length === 60 || c.cost > list[0].cost * 1.6 + 0.001) break }
    const edge = thin(edgeOf(mid, openMid, 6), 350), step = Math.ceil(mid.w / small.w)
    let best: Shift | null = null, low = Infinity
    for (const p of picks) { const a = align(mid, edge, up(p.s, small, mid), step), c = a.cost * PIXELS + p.cost; if (c < low) { low = c; best = a.at } }
    if (!best) break
    const s = best, back = up(s, mid, small)
    pieces.push(s)
    const left = open.filter((i) => donor(small, i, back) < 0)
    openMid = openMid.filter((i) => donor(mid, i, s) < 0)
    if (left.length === open.length) break
    open = left
  }
  return pieces
  })
  if (!found.some((p) => p.length)) return false

  const all = missing(full), kx = mid.w / W, ky = mid.h / H, small2 = (i: number) => Math.min(mid.h - 1, Math.floor((Math.floor(i / W) + 0.5) * ky)) * mid.w + Math.min(mid.w - 1, Math.floor(((i % W) + 0.5) * kx))
  const out = new Float32Array(n * 3)
  const plain: number[] = []
  found.forEach((pieces, k) => {
  let rest = all.filter((i) => partOf(full, i) === k)
  for (const p of pieces) {
    if (!rest.length) break
    const s = W === mid.w ? p : align(full, thin(edgeOf(full, rest, 8), 1500), up(p, mid, full), Math.ceil(W / mid.w)).at, m = up(s, full, mid)
    // Difference in overall tone along the edge, carried smoothly inwards.
    const fix: Level = { ...mid, rgb: new Float32Array(mid.w * mid.h * 3), tone: new Float32Array(mid.w * mid.h * 3), busy: new Float32Array(mid.w * mid.h) }
    for (let i = 0; i < mid.w * mid.h; i++) if (!mid.hole[i]) { const q = donor(mid, i, m); if (q >= 0) for (let c = 0; c < 3; c++) fix.tone[i * 3 + c] = Math.max(-0.12, Math.min(0.12, mid.tone[i * 3 + c] - mid.tone[q * 3 + c])) * Math.exp(-6 * unlike(mid, i, q) ** 0.5) }
    spread(fix, 40)
    const left: number[] = []
    for (const i of rest) {
      const q = donor(full, i, s)
      if (q < 0) { left.push(i); continue }
      const f = small2(i) * 3
      for (let c = 0; c < 3; c++) out[i * 3 + c] = rgb[q * 3 + c] + fix.tone[f + c]
          }
    rest = left
  }
  plain.push(...rest)
  })
  for (const i of plain) { const f = small2(i) * 3; for (let c = 0; c < 3; c++) out[i * 3 + c] = mid.rgb[f + c] } // nothing fits here: plain blend
  for (const i of all) { for (let c = 0; c < 3; c++) data[i * 4 + c] = out[i * 3 + c] * 255; data[i * 4 + 3] = 255 }
  return true
}
