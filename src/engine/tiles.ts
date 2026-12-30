import { outputToSource } from './field'
import type { Field } from './types'

export interface Rect { x: number; y: number; w: number; h: number }

/** Cover a w×h image with tiles, no gaps and no overlaps. */
export function tileRects(w: number, h: number, size: number): Rect[] {
  const out: Rect[] = []
  for (let y = 0; y < h; y += size) for (let x = 0; x < w; x += size) out.push({ x, y, w: Math.min(size, w - x), h: Math.min(size, h - y) })
  return out
}

/**
 * Source pixels needed to draw one output tile. Includes the tile itself, because the still
 * background is read from the unwarped position. `reach` adds room for effects that look at nearby pixels.
 */
export function sourceRect(t: Rect, W: number, H: number, faces: readonly (Field | null)[], brush: Field | null, reach = 0): Rect {
  let x0 = t.x, y0 = t.y, x1 = t.x + t.w, y1 = t.y + t.h, slack = 0
  if (brush || faces.some(Boolean)) {
    const N = 48
    let px = 0, py = 0
    for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
      const q = outputToSource(faces, brush, { x: (t.x + (t.w * i) / N) / W, y: (t.y + (t.h * j) / N) / W })
      const sx = q.x * W, sy = q.y * W
      // Widest jump between neighbouring samples bounds what can hide between them.
      if (i) slack = Math.max(slack, Math.abs(sx - px), Math.abs(sy - py))
      px = sx; py = sy
      x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy)
    }
  }
  const pad = 2 + Math.ceil(slack) + Math.ceil(reach)
  x0 = Math.max(0, Math.floor(x0) - pad); y0 = Math.max(0, Math.floor(y0) - pad)
  x1 = Math.min(W, Math.ceil(x1) + pad); y1 = Math.min(H, Math.ceil(y1) + pad)
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/** Largest size with the same shape whose long edge is at most `edge`. Never enlarges. */
export function fitWithin(w: number, h: number, edge: number): { w: number; h: number } {
  const k = Math.min(1, edge / Math.max(w, h))
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) }
}

/** Part of a background picture (0..1) that fills a W×H frame without stretching. */
export function coverCrop(iw: number, ih: number, W: number, H: number): [number, number, number, number] {
  const k = Math.max(W / iw, H / ih), u = W / (iw * k), v = H / (ih * k)
  return [(1 - u) / 2, (1 - v) / 2, u, v]
}

export function exportName(original: string, type: 'image/jpeg' | 'image/png'): string {
  return `${original.replace(/\.[^.]+$/, '') || 'photo'}-edited.${type === 'image/png' ? 'png' : 'jpg'}`
}
