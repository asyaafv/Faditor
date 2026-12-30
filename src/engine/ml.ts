import { FaceLandmarker, FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision'
import { bilinear } from './imaging'
import { matte } from './matte'
import { MAX_FACES, type Pt } from './types'
import { OVAL, faceFrame } from './face'

const asset = (p: string) => new URL(p, document.baseURI).href
let ready: Promise<{ face: FaceLandmarker; seg: ImageSegmenter }> | null = null

/** Load the face and skin models from this app's own files. */
export function loadModels() {
  ready ??= (async () => {
    const files = await FilesetResolver.forVisionTasks(asset('mediapipe'))
    const face = await FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: asset('models/face_landmarker.task'), delegate: 'CPU' }, runningMode: 'IMAGE', numFaces: MAX_FACES,
    })
    const seg = await ImageSegmenter.createFromOptions(files, {
      baseOptions: { modelAssetPath: asset('models/selfie_multiclass_256x256.tflite'), delegate: 'CPU' }, runningMode: 'IMAGE', outputConfidenceMasks: true, outputCategoryMask: false,
    })
    return { face, seg }
  })().catch((e) => { ready = null; throw e })
  return ready
}

interface Seg { w: number; h: number; person: Float32Array; skin: Float32Array; hair: Float32Array; faceSkin: Float32Array }

function segment(seg: ImageSegmenter, img: HTMLCanvasElement): Seg {
  const r = seg.segment(img), m = r.confidenceMasks!
  const [bg, hair, body, face] = m.map((x) => x.getAsFloat32Array().slice())
  const w = m[0].width, h = m[0].height
  r.close()
  // The model never reports 0% or 100%: plain wall still scores about 8% "person". Stretch that out.
  return { w, h, person: bg.map((v) => Math.min(1, Math.max(0, (1 - v - 0.12) / 0.8))), skin: body.map((v, i) => v + face[i]), hair, faceSkin: face }
}

function crop(src: HTMLCanvasElement, x: number, y: number, s: number, size: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = c.height = size
  const g = c.getContext('2d')!
  g.imageSmoothingQuality = 'high'
  g.drawImage(src, x, y, s, s, 0, 0, size, size)
  return c
}

export interface Analysis {
  /** Landmarks of every face in image units, largest first. */
  faces: Pt[][]
  person: Float32Array
  skin: Float32Array
  hair: Float32Array
}

/** Patches of face skin that no detected face covers, as squares in 0..1 of the model's grid. */
function unclaimed(s: Seg, faces: Pt[][], aspect: number): { x: number; y: number; s: number }[] {
  const { w, h } = s, seen = new Uint8Array(w * h), out: { x: number; y: number; s: number }[] = []
  for (let i = 0; i < seen.length; i++) {
    if (seen[i] || s.faceSkin[i] < 0.6) continue
    const todo = [i]; seen[i] = 1
    let x0 = w, x1 = 0, y0 = h, y1 = 0, n = 0
    while (todo.length) {
      const j = todo.pop()!, x = j % w, y = (j - x) / w
      n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
      for (const k of [x ? j - 1 : -1, x < w - 1 ? j + 1 : -1, j - w, j + w]) if (k >= 0 && k < seen.length && !seen[k] && s.faceSkin[k] >= 0.6) { seen[k] = 1; todo.push(k) }
    }
    if (n < 12) continue
    // Image units: x over the width, y on the same scale.
    const cx = (x0 + x1 + 1) / 2 / w, cy = ((y0 + y1 + 1) / 2 / h) * aspect, size = Math.max((x1 - x0 + 1) / w, ((y1 - y0 + 1) / h) * aspect)
    if (faces.some((f) => { const F = faceFrame(f); return Math.hypot(F.centre.x - cx, F.centre.y - cy) < F.width * 0.8 })) continue
    out.push({ x: cx, y: cy, s: size })
  }
  return out.sort((a, b) => b.s - a.s).slice(0, MAX_FACES)
}

/** img is the downscaled working copy and full the photo itself; masks come back at img's size. */
export async function analyse(img: HTMLCanvasElement, full: HTMLCanvasElement): Promise<Analysis> {
  const { face, seg } = await loadModels()
  const W = img.width, H = img.height, FW = full.width, n = W * H
  const whole = segment(seg, img)
  const units = (l: { x: number; y: number }[], ox = 0, oy = 0, sw = 1, sh = H / W): Pt[] => l.map((p) => ({ x: ox + p.x * sw, y: oy + p.y * sh }))
  /** Look for faces in a square around (cx, cy), all in image units. */
  const lookNear = (cx: number, cy: number, s: number) => face.detect(crop(full, (cx - s / 2) * FW, (cy - s / 2) * FW, s * FW, 640)).faceLandmarks.map((l) => units(l, cx - s / 2, cy - s / 2, s, s))
  let faces = face.detect(img).faceLandmarks.map((l) => units(l))
  // The detector misses small faces, as in group and full-body photos. Look again where face skin was found.
  for (const u of unclaimed(whole, faces, H / W)) for (const f of lookNear(u.x, u.y, u.s * 2.2)) {
    const c = faceFrame(f).centre
    if (!faces.some((g) => { const G = faceFrame(g); return Math.hypot(G.centre.x - c.x, G.centre.y - c.y) < G.width * 0.6 })) faces.push(f)
  }
  // Place the landmarks again from a close-up, which is much more exact for lips and lash lines.
  faces = faces.map((f) => {
    const F = faceFrame(f), c = OVAL.reduce((s, i) => ({ x: s.x + f[i].x / OVAL.length, y: s.y + f[i].y / OVAL.length }), { x: 0, y: 0 })
    const again = lookNear(c.x, c.y, F.width * 2.1).map((g) => ({ g, G: faceFrame(g) })).filter(({ G }) => Math.hypot(G.centre.x - F.centre.x, G.centre.y - F.centre.y) < F.width * 0.25 && G.width / F.width > 0.75 && G.width / F.width < 1.33)
    return again[0]?.g ?? f
  })
  faces.sort((a, b) => faceFrame(b).width - faceFrame(a).width)
  faces = faces.slice(0, MAX_FACES)

  const cut = await matte(full.width > 2048 || full.height > 2048 ? img : full)
  const person = new Float32Array(n), coarse = new Float32Array(n), skin = new Float32Array(n), hair = new Float32Array(n)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = (x + 0.5) / W, v = (y + 0.5) / H, i = y * W + x, a = u * whole.w - 0.5, b = v * whole.h - 0.5
    person[i] = bilinear(cut.data, cut.w, cut.h, u * cut.w - 0.5, v * cut.h - 0.5)
    coarse[i] = bilinear(whole.person, whole.w, whole.h, a, b); skin[i] = bilinear(whole.skin, whole.w, whole.h, a, b); hair[i] = bilinear(whole.hair, whole.w, whole.h, a, b)
  }
  for (const f of faces) {
    // The model only sees 256×256 pixels, so run it again on each head for a finer hairline.
    const F = faceFrame(f), s = Math.min(F.width * W * 2.6, Math.max(W, H)), cx = F.centre.x * W - s / 2, cy = (F.centre.y + F.width * 0.15) * W - s / 2, q = FW / W
    const near = segment(seg, crop(full, cx * q, cy * q, s * q, 512))
    const bx0 = Math.max(0, cx), by0 = Math.max(0, cy), bx1 = Math.min(W, cx + s), by1 = Math.min(H, cy + s)
    for (let y = Math.ceil(by0); y < Math.floor(by1); y++) for (let x = Math.ceil(bx0); x < Math.floor(bx1); x++) {
      // Fade towards the crop's edges, except where the crop edge is the photo edge.
      const edge = Math.min(bx0 > 0 ? x - bx0 : s, by0 > 0 ? y - by0 : s, bx1 < W ? bx1 - x : s, by1 < H ? by1 - y : s)
      const k = Math.min(1, edge / (s * 0.12)), i = y * W + x
      const u = ((x + 0.5 - cx) / s) * near.w - 0.5, v = ((y + 0.5 - cy) / s) * near.h - 0.5
      coarse[i] += (bilinear(near.person, near.w, near.h, u, v) - coarse[i]) * k
      skin[i] += (bilinear(near.skin, near.w, near.h, u, v) - skin[i]) * k
      hair[i] += (bilinear(near.hair, near.w, near.h, u, v) - hair[i]) * k
    }
  }
  // If the cutout left out someone whose face was found, fall back to the coarser model as well.
  const missed = faces.some((f) => {
    const c = f[1], i = Math.min(H - 1, Math.max(0, Math.round(c.y * W))) * W + Math.min(W - 1, Math.max(0, Math.round(c.x * W)))
    return person[i] < 0.5
  })
  if (missed) for (let i = 0; i < n; i++) person[i] = Math.max(person[i], coarse[i])
  return { faces, person, skin, hair }
}
