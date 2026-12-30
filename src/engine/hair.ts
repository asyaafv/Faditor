import { blur, fillHoles } from './imaging'

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/**
 * Hair coverage. The model is only roughly right about where hair ends, so near its edge each pixel is
 * placed between the hair colour and the skin or clothes colour found close by. At the person's
 * outline the cutout's own soft edge is used instead. `features` marks brows and eyes to stay off.
 */
export function refineHair(planes: Float32Array[], hair: Float32Array, person: Float32Array, features: Float32Array, w: number, h: number, faceW: number): Float32Array {
  const s = Math.max(2, faceW * 0.065), sure = hair.map((v, i) => clamp01((v - 0.7) / 0.2) * person[i]), other = hair.map((v, i) => clamp01((0.3 - v) / 0.2) * person[i])
  const nh = blur(sure, w, h, s), no = blur(other, w, h, s), bh = blur(hair, w, h, s * 0.6), bp = blur(person, w, h, s * 0.6)
  const H = planes.map((p) => blur(p.map((v, i) => v * sure[i]), w, h, s)), O = planes.map((p) => blur(p.map((v, i) => v * other[i]), w, h, s))
  return hair.map((v, i) => {
    const plain = clamp01((v - 0.25) / 0.5)
    let k = plain
    if (nh[i] > 0.004 && no[i] > 0.004) {
      let dot = 0, len = 0
      for (let c = 0; c < 3; c++) { const o = O[c][i] / no[i], d = H[c][i] / nh[i] - o; dot += (planes[c][i] - o) * d; len += d * d }
      // Trust colour more the further apart the two are, and only where the model was unsure or close by.
      const trust = clamp01((len - 0.004) / 0.02) * clamp01((nh[i] - 0.012) * 25) * (1 - clamp01((v - 0.93) * 20)) * (1 - features[i])
      k += (clamp01((dot / Math.max(len, 1e-4) - 0.25) / 0.7) - k) * trust
    }
    const share = clamp01((bh[i] / Math.max(0.02, bp[i]) - 0.35) / 0.35), outline = clamp01((0.97 - person[i]) * 6)
    return Math.min(person[i], k * (1 - outline) + clamp01((person[i] - 0.3) / 0.65) * share * outline)
  })
}

/** Direction the strands run, as cos and sin of twice the angle (so opposite directions agree), scaled to 0..1. */
export function strandFlow(luma: Float32Array, w: number, h: number, sigma: number): [Float32Array, Float32Array] {
  const xx = new Float32Array(w * h), xy = new Float32Array(w * h), yy = new Float32Array(w * h)
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, gx = luma[i + 1] - luma[i - 1], gy = luma[i + w] - luma[i - w]
    xx[i] = gx * gx; xy[i] = gx * gy; yy[i] = gy * gy
  }
  const a = blur(xx, w, h, sigma), b = blur(xy, w, h, sigma), c = blur(yy, w, h, sigma), C = new Float32Array(w * h), S = new Float32Array(w * h)
  for (let i = 0; i < C.length; i++) {
    // Strands run across the brightness gradient, hence the minus signs.
    const d = a[i] - c[i], e = 2 * b[i], l = Math.hypot(d, e) + 1e-9
    C[i] = 0.5 - (0.5 * d) / l; S[i] = 0.5 - (0.5 * e) / l
  }
  return [C, S]
}

/** Where flyaways sit (just outside a smoothed hair outline) and what the backdrop there looks like. */
export function flyaways(planes: Float32Array[], hair: Float32Array, person: Float32Array, w: number, h: number, faceW: number) {
  const close = blur(hair, w, h, Math.max(2, faceW * 0.07)), smooth = blur(person, w, h, Math.max(1.5, faceW * 0.035))
  const band = close.map((v, i) => clamp01((v - 0.015) * 14) * (1 - clamp01((smooth[i] - 0.4) / 0.3)))
  const fill = fillHoles(planes, band.map((b, i) => (1 - clamp01(b * 1.5)) * (1 - clamp01((smooth[i] - 0.01) * 12))), w, h)
  return { band, fill }
}
