import { bump } from './field'

/** A healed spot in source pixels, keeping the pixels it replaced so undo is exact. */
export interface Heal { x: number; y: number; before: ImageData; after: ImageData }

const RING = 32

/**
 * Replace a round spot with nearby clean texture, shifted so its rim matches the skin around the
 * spot (mean-value cloning). `region` must cover the spot plus the search area around it.
 * skin(x, y) returns 0..1 for how skin-like a pixel is, so the donor is not hair or an eye.
 */
export function healPatch(region: ImageData, cx: number, cy: number, r: number, skin: (x: number, y: number) => number): { x: number; y: number; after: ImageData } | null {
  const { width: w, height: h, data } = region
  const px = (x: number, y: number, c: number) => data[(Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)))) * 4 + c]
  const avg = Math.max(1, r * 0.12)
  const soft = (x: number, y: number, c: number) => (px(x, y, c) * 2 + px(x - avg, y, c) + px(x + avg, y, c) + px(x, y - avg, c) + px(x, y + avg, c)) / 6
  const ring = Array.from({ length: RING }, (_, i) => { const a = (i / RING) * Math.PI * 2; return { x: Math.cos(a) * r, y: Math.sin(a) * r } })
  const target = ring.map((p) => [0, 1, 2].map((c) => soft(cx + p.x, cy + p.y, c)))
  const wantSkin = ring.reduce((s, p) => s + skin(cx + p.x, cy + p.y), 0) / RING

  let best: { dx: number; dy: number; diff: number[][] } | null = null, bestScore = Infinity
  for (const dist of [2.1, 2.7, 3.5]) for (let k = 0; k < 16; k++) {
    const a = ((k + dist) / 16) * Math.PI * 2, dx = Math.round(Math.cos(a) * dist * r), dy = Math.round(Math.sin(a) * dist * r)
    const X = cx + dx, Y = cy + dy
    if (X - r < 0 || Y - r < 0 || X + r > w - 1 || Y + r > h - 1) continue
    const diff = ring.map((p, i) => [0, 1, 2].map((c) => target[i][c] - soft(X + p.x, Y + p.y, c)))
    let rim = 0
    for (let c = 0; c < 3; c++) {
      const m = diff.reduce((s, d) => s + d[c], 0) / RING
      rim += Math.abs(m) * 0.3 + Math.sqrt(diff.reduce((s, d) => s + (d[c] - m) ** 2, 0) / RING)
    }
    // Spread of colour inside the donor: high when it contains a spot or an edge of its own.
    let inner = 0, sk = 0, n = 0
    const rimMean = [0, 1, 2].map((c) => ring.reduce((s, p) => s + soft(X + p.x, Y + p.y, c), 0) / RING)
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
      const x = X + (i / 2.6) * r, y = Y + (j / 2.6) * r
      for (let c = 0; c < 3; c++) inner += Math.abs(soft(x, y, c) - rimMean[c])
      sk += skin(x, y); n++
    }
    const score = rim + (inner / n) * 1.5 + Math.max(0, wantSkin - sk / n) * 120
    if (score < bestScore) { bestScore = score; best = { dx, dy, diff } }
  }
  if (!best) return null

  const x0 = Math.max(0, Math.floor(cx - r)), y0 = Math.max(0, Math.floor(cy - r)), x1 = Math.min(w - 1, Math.ceil(cx + r)), y1 = Math.min(h - 1, Math.ceil(cy + r))
  const after = new ImageData(x1 - x0 + 1, y1 - y0 + 1), tan = new Float64Array(RING), len = new Float64Array(RING)
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const o = ((y - y0) * after.width + x - x0) * 4, s = (y * w + x) * 4
    const lx = x - cx, ly = y - cy, t = Math.hypot(lx, ly) / r
    after.data[o + 3] = data[s + 3]
    if (t >= 0.985) { for (let c = 0; c < 3; c++) after.data[o + c] = data[s + c]; continue }
    for (let i = 0; i < RING; i++) {
      const p = ring[i], q = ring[(i + 1) % RING], ax = p.x - lx, ay = p.y - ly, bx = q.x - lx, by = q.y - ly
      tan[i] = Math.tan(Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)) / 2); len[i] = Math.hypot(ax, ay)
    }
    let sw = 0
    const sum = [0, 0, 0]
    for (let i = 0; i < RING; i++) {
      const k = (tan[(i + RING - 1) % RING] + tan[i]) / Math.max(1e-6, len[i])
      sw += k
      for (let c = 0; c < 3; c++) sum[c] += best.diff[i][c] * k
    }
    const alpha = t < 0.7 ? 1 : bump((t - 0.7) / 0.3)
    for (let c = 0; c < 3; c++) after.data[o + c] = data[s + c] * (1 - alpha) + (px(x + best.dx, y + best.dy, c) + sum[c] / sw) * alpha
  }
  return { x: x0, y: y0, after }
}
