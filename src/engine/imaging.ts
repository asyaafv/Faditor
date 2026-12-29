/** CPU image helpers. All images are Float32 planes, values 0..1. */

/** Separable box mean with edge clamping; O(1) per pixel. */
export function boxMean(src: Float32Array, w: number, h: number, r: number): Float32Array {
  r = Math.max(0, Math.round(r))
  if (!r) return src.slice()
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), n = 1 / (2 * r + 1)
  for (let y = 0; y < h; y++) {
    const o = y * w
    let s = 0
    for (let i = -r; i <= r; i++) s += src[o + Math.min(w - 1, Math.max(0, i))]
    for (let x = 0; x < w; x++) {
      tmp[o + x] = s * n
      s += src[o + Math.min(w - 1, x + r + 1)] - src[o + Math.max(0, x - r)]
    }
  }
  const col = new Float64Array(w)
  for (let i = -r; i <= r; i++) { const o = Math.min(h - 1, Math.max(0, i)) * w; for (let x = 0; x < w; x++) col[x] += tmp[o + x] }
  for (let y = 0; y < h; y++) {
    const o = y * w, a = Math.min(h - 1, y + r + 1) * w, b = Math.max(0, y - r) * w
    for (let x = 0; x < w; x++) { out[o + x] = col[x] * n; col[x] += tmp[a + x] - tmp[b + x] }
  }
  return out
}

/** Three box passes: visually the same as a Gaussian of about this sigma. */
export function blur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const ideal = Math.sqrt(4 * sigma * sigma + 1), lo = Math.floor((ideal - 1) / 2)
  const passes = Math.round((12 * sigma * sigma - 3 * (2 * lo + 1) ** 2 - 12 * lo - 9) / (-4 * (2 * lo + 1) - 4))
  let a = src
  for (let i = 0; i < 3; i++) a = boxMean(a, w, h, i < passes ? lo : lo + 1)
  return a
}

/**
 * Guided filter coefficients: result = a * guide + b. Because a and b are smooth they can be
 * computed small and applied to the full-resolution guide without softening its edges.
 */
export function guided(guide: Float32Array, p: Float32Array, w: number, h: number, r: number, eps: number) {
  const n = w * h, gp = new Float32Array(n), gg = new Float32Array(n)
  for (let i = 0; i < n; i++) { gp[i] = guide[i] * p[i]; gg[i] = guide[i] * guide[i] }
  const mg = boxMean(guide, w, h, r), mp = guide === p ? mg : boxMean(p, w, h, r), mgp = boxMean(gp, w, h, r), mgg = boxMean(gg, w, h, r)
  const a = gp, b = gg
  for (let i = 0; i < n; i++) {
    a[i] = (mgp[i] - mg[i] * mp[i]) / (mgg[i] - mg[i] * mg[i] + eps)
    b[i] = mp[i] - a[i] * mg[i]
  }
  return { a: boxMean(a, w, h, r), b: boxMean(b, w, h, r) }
}

/** Fill weight-0 areas from their surroundings, coarse to fine. */
export function fillHoles(planes: Float32Array[], weight: Float32Array, w: number, h: number): Float32Array[] {
  if (w <= 2 || h <= 2) {
    let sw = 0
    for (const v of weight) sw += v
    return planes.map((p) => {
      let s = 0
      for (let i = 0; i < p.length; i++) s += p[i] * weight[i]
      return p.map((v, i) => v * weight[i] + (sw ? s / sw : 0.5) * (1 - weight[i]))
    })
  }
  const w2 = (w + 1) >> 1, h2 = (h + 1) >> 1, W2 = new Float32Array(w2 * h2), P2 = planes.map(() => new Float32Array(w2 * h2))
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    let sw = 0
    const s = [0, 0, 0], o = y * w2 + x
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const q = Math.min(h - 1, y * 2 + j) * w + Math.min(w - 1, x * 2 + i), k = weight[q]
      sw += k
      planes.forEach((p, c) => { s[c] += p[q] * k })
    }
    W2[o] = Math.min(1, sw)
    P2.forEach((p, c) => { p[o] = sw > 0 ? s[c] / sw : 0 })
  }
  const low = fillHoles(P2, W2, w2, h2)
  return planes.map((p, c) => {
    const q = new Float32Array(w * h), l = low[c]
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, k = weight[i]
      q[i] = k >= 1 ? p[i] : p[i] * k + bilinear(l, w2, h2, (x - 0.5) / 2, (y - 0.5) / 2) * (1 - k)
    }
    return q
  })
}

export function bilinear(p: Float32Array, w: number, h: number, x: number, y: number): number {
  x = Math.min(w - 1, Math.max(0, x)); y = Math.min(h - 1, Math.max(0, y))
  const ix = Math.min(Math.max(0, w - 2), Math.floor(x)), iy = Math.min(Math.max(0, h - 2), Math.floor(y)), tx = x - ix, ty = y - iy
  const a = iy * w + ix, r = w > 1 ? 1 : 0, d = h > 1 ? w : 0
  return (p[a] * (1 - tx) + p[a + r] * tx) * (1 - ty) + (p[a + d] * (1 - tx) + p[a + d + r] * tx) * ty
}

export function planesOf(img: ImageData): [Float32Array, Float32Array, Float32Array] {
  const n = img.width * img.height, r = new Float32Array(n), g = new Float32Array(n), b = new Float32Array(n), d = img.data
  for (let i = 0, o = 0; i < n; i++, o += 4) { r[i] = d[o] / 255; g[i] = d[o + 1] / 255; b[i] = d[o + 2] / 255 }
  return [r, g, b]
}

export function toRGBA8(planes: Float32Array[]): Uint8Array {
  const n = planes[0].length, out = new Uint8Array(n * 4).fill(255)
  planes.forEach((p, c) => { for (let i = 0; i < n; i++) out[i * 4 + c] = Math.min(255, Math.max(0, Math.round(p[i] * 255))) })
  return out
}
