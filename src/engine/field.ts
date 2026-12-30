import type { Field, Pt } from './types'

export function emptyField(w: number, h: number, x0: number, y0: number, x1: number, y1: number): Field {
  return { w, h, x0, y0, x1, y1, data: new Float32Array(w * h * 2) }
}

/** Bilinear lookup. Must stay in step with sampleField() in shaders.ts. */
export function sampleField(f: Field | null, x: number, y: number, out: Pt = { x: 0, y: 0 }): Pt {
  out.x = 0; out.y = 0
  if (!f || x < f.x0 || y < f.y0 || x > f.x1 || y > f.y1) return out
  const gx = ((x - f.x0) / (f.x1 - f.x0)) * (f.w - 1)
  const gy = ((y - f.y0) / (f.y1 - f.y0)) * (f.h - 1)
  const ix = Math.min(f.w - 2, Math.floor(gx)), iy = Math.min(f.h - 2, Math.floor(gy))
  const tx = gx - ix, ty = gy - iy, d = f.data
  const a = (iy * f.w + ix) * 2, b = a + f.w * 2
  const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty
  out.x = d[a] * w00 + d[a + 2] * w10 + d[b] * w01 + d[b + 2] * w11
  out.y = d[a + 1] * w00 + d[a + 3] * w10 + d[b + 1] * w01 + d[b + 3] * w11
  return out
}

/** Which source point ends up at output point p: the brush is applied on top of every face's reshape. */
export function outputToSource(faces: readonly (Field | null)[], brush: Field | null, p: Pt): Pt {
  const b = sampleField(brush, p.x, p.y)
  const qx = p.x + b.x, qy = p.y + b.y
  const out = { x: qx, y: qy }, f = { x: 0, y: 0 }
  for (const face of faces) { sampleField(face, qx, qy, f); out.x += f.x; out.y += f.y }
  return out
}

/** Smooth bump: 1 at the centre, 0 with zero slope at the rim. */
export const bump = (t: number) => (t >= 1 ? 0 : (1 - t * t) ** 2)

export interface Dab { x: number; y: number; dx: number; dy: number; radius: number; strength: number }

/**
 * Push the picture at (x,y) by (dx,dy), fading to nothing at the brush edge. Mutates f.
 * One dab never moves further than 40% of the radius, so the picture cannot fold over itself.
 */
export function pushDab(f: Field, dab: Dab): void {
  const { x, y, radius: r, strength } = dab
  const len = Math.hypot(dab.dx, dab.dy)
  if (!len || r <= 0) return
  const steps = Math.ceil((len * strength) / (r * 0.4))
  const k = strength / Math.max(1, steps)
  for (let s = 0; s < Math.max(1, steps); s++) pushOnce(f, x + (dab.dx * s) / Math.max(1, steps), y + (dab.dy * s) / Math.max(1, steps), dab.dx * k, dab.dy * k, r)
}

function pushOnce(f: Field, x: number, y: number, dx: number, dy: number, r: number) {
  // The bump is centred where the dragged point lands.
  const cx = x + dx / 2, cy = y + dy / 2
  const box = gridBox(f, cx, cy, r)
  if (!box) return
  const [ix0, iy0, ix1, iy1] = box
  const bw = ix1 - ix0 + 1
  const next = new Float32Array(bw * (iy1 - iy0 + 1) * 2)
  const s: Pt = { x: 0, y: 0 }
  for (let iy = iy0; iy <= iy1; iy++) for (let ix = ix0; ix <= ix1; ix++) {
    const px = f.x0 + (ix / (f.w - 1)) * (f.x1 - f.x0), py = f.y0 + (iy / (f.h - 1)) * (f.y1 - f.y0)
    const w = bump(Math.hypot(px - cx, py - cy) / r)
    const o = ((iy - iy0) * bw + ix - ix0) * 2
    const mx = -dx * w, my = -dy * w
    sampleField(f, px + mx, py + my, s)
    next[o] = s.x + mx; next[o + 1] = s.y + my
  }
  for (let iy = iy0; iy <= iy1; iy++) f.data.set(next.subarray((iy - iy0) * bw * 2, (iy - iy0 + 1) * bw * 2), (iy * f.w + ix0) * 2)
}

/** Shrink the picture towards (x,y) under the brush: strength 0..1 is how much one dab does. Mutates f. */
export function slimDab(f: Field, x: number, y: number, radius: number, strength: number): void {
  const box = gridBox(f, x, y, radius)
  if (!box) return
  const [ix0, iy0, ix1, iy1] = box, bw = ix1 - ix0 + 1, next = new Float32Array(bw * (iy1 - iy0 + 1) * 2), s: Pt = { x: 0, y: 0 }
  for (let iy = iy0; iy <= iy1; iy++) for (let ix = ix0; ix <= ix1; ix++) {
    const px = f.x0 + (ix / (f.w - 1)) * (f.x1 - f.x0), py = f.y0 + (iy / (f.h - 1)) * (f.y1 - f.y0)
    const k = bump(Math.hypot(px - x, py - y) / radius) * 0.12 * strength, mx = (px - x) * k, my = (py - y) * k, o = ((iy - iy0) * bw + ix - ix0) * 2
    sampleField(f, px + mx, py + my, s)
    next[o] = s.x + mx; next[o + 1] = s.y + my
  }
  for (let iy = iy0; iy <= iy1; iy++) f.data.set(next.subarray((iy - iy0) * bw * 2, (iy - iy0 + 1) * bw * 2), (iy * f.w + ix0) * 2)
}

/** Fade earlier pushes back towards the original under the brush. Mutates f. */
export function restoreDab(f: Field, x: number, y: number, radius: number, strength: number): void {
  const box = gridBox(f, x, y, radius)
  if (!box) return
  for (let iy = box[1]; iy <= box[3]; iy++) for (let ix = box[0]; ix <= box[2]; ix++) {
    const px = f.x0 + (ix / (f.w - 1)) * (f.x1 - f.x0), py = f.y0 + (iy / (f.h - 1)) * (f.y1 - f.y0)
    const k = 1 - bump(Math.hypot(px - x, py - y) / radius) * strength
    const o = (iy * f.w + ix) * 2
    f.data[o] *= k; f.data[o + 1] *= k
  }
}

function gridBox(f: Field, x: number, y: number, r: number): [number, number, number, number] | null {
  const sx = (f.w - 1) / (f.x1 - f.x0), sy = (f.h - 1) / (f.y1 - f.y0)
  const x0 = Math.max(0, Math.ceil((x - r - f.x0) * sx)), x1 = Math.min(f.w - 1, Math.floor((x + r - f.x0) * sx))
  const y0 = Math.max(0, Math.ceil((y - r - f.y0) * sy)), y1 = Math.min(f.h - 1, Math.floor((y + r - f.y0) * sy))
  return x0 > x1 || y0 > y1 ? null : [x0, y0, x1, y1]
}

/**
 * Smallest local area scale of p -> p + d(p) over the grid. 1 = untouched; at or below 0 the
 * picture has folded over itself.
 */
export function minJacobian(f: Field): number {
  const hx = (f.x1 - f.x0) / (f.w - 1), hy = (f.y1 - f.y0) / (f.h - 1), d = f.data
  let min = Infinity
  for (let y = 0; y < f.h - 1; y++) for (let x = 0; x < f.w - 1; x++) {
    const o = (y * f.w + x) * 2, r = o + 2, b = o + f.w * 2
    const j = (1 + (d[r] - d[o]) / hx) * (1 + (d[b + 1] - d[o + 1]) / hy) - ((d[r + 1] - d[o + 1]) / hx) * ((d[b] - d[o]) / hy)
    if (j < min) min = j
  }
  return min
}
