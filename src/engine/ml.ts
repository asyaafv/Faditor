import { FaceLandmarker, FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision'
import { bilinear } from './imaging'
import type { Pt } from './types'
import { faceFrame } from './face'

const asset = (p: string) => new URL(p, document.baseURI).href
let ready: Promise<{ face: FaceLandmarker; seg: ImageSegmenter }> | null = null

/** Load both models from this app's own files. */
export function loadModels() {
  ready ??= (async () => {
    const files = await FilesetResolver.forVisionTasks(asset('mediapipe'))
    const face = await FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: asset('models/face_landmarker.task'), delegate: 'CPU' }, runningMode: 'IMAGE', numFaces: 4,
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
  /** Landmarks of the largest face in image units, or null. */
  face: Pt[] | null
  faceCount: number
  person: Float32Array
  skin: Float32Array
  hair: Float32Array
}

/** img is the downscaled working copy; masks come back at its size. */
export async function analyse(img: HTMLCanvasElement): Promise<Analysis> {
  const { face, seg } = await loadModels()
  const W = img.width, H = img.height
  const whole = segment(seg, img)
  const units = (l: { x: number; y: number }[], ox = 0, oy = 0, sw = W, sh = H): Pt[] => l.map((p) => ({ x: (ox + p.x * sw) / W, y: (oy + p.y * sh) / W }))
  let faces = face.detect(img).faceLandmarks.map((l) => units(l))
  if (!faces.length) {
    // The detector misses small faces, as in full-body photos. Look again where face skin was found.
    let x0 = W, y0 = H, x1 = 0, y1 = 0
    for (let i = 0; i < whole.faceSkin.length; i++) if (whole.faceSkin[i] > 0.6) {
      const x = ((i % whole.w) / whole.w) * W, y = (Math.floor(i / whole.w) / whole.h) * H
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
    }
    if (x1 > x0) {
      const s = Math.max(x1 - x0, y1 - y0) * 2.2, cx = (x0 + x1) / 2 - s / 2, cy = (y0 + y1) / 2 - s / 2
      faces = face.detect(crop(img, cx, cy, s, 512)).faceLandmarks.map((l) => units(l, cx, cy, s, s))
    }
  }
  faces.sort((a, b) => faceFrame(b).width - faceFrame(a).width)
  const best = faces[0] ?? null

  const person = new Float32Array(W * H), skin = new Float32Array(W * H), hair = new Float32Array(W * H)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = ((x + 0.5) / W) * whole.w - 0.5, v = ((y + 0.5) / H) * whole.h - 0.5, i = y * W + x
    person[i] = bilinear(whole.person, whole.w, whole.h, u, v); skin[i] = bilinear(whole.skin, whole.w, whole.h, u, v); hair[i] = bilinear(whole.hair, whole.w, whole.h, u, v)
  }
  if (best) {
    // The model only sees 256×256 pixels, so run it again on the head for a finer hairline.
    const f = faceFrame(best), s = Math.min(f.width * W * 2.6, Math.max(W, H)), cx = f.centre.x * W - s / 2, cy = (f.centre.y + f.width * 0.15) * W - s / 2
    const near = segment(seg, crop(img, cx, cy, s, 512))
    const bx0 = Math.max(0, cx), by0 = Math.max(0, cy), bx1 = Math.min(W, cx + s), by1 = Math.min(H, cy + s)
    for (let y = Math.ceil(by0); y < Math.floor(by1); y++) for (let x = Math.ceil(bx0); x < Math.floor(bx1); x++) {
      // Fade towards the crop's edges, except where the crop edge is the photo edge.
      const edge = Math.min(bx0 > 0 ? x - bx0 : s, by0 > 0 ? y - by0 : s, bx1 < W ? bx1 - x : s, by1 < H ? by1 - y : s)
      const k = Math.min(1, edge / (s * 0.12)), i = y * W + x
      const u = ((x + 0.5 - cx) / s) * near.w - 0.5, v = ((y + 0.5 - cy) / s) * near.h - 0.5
      person[i] += (bilinear(near.person, near.w, near.h, u, v) - person[i]) * k
      skin[i] += (bilinear(near.skin, near.w, near.h, u, v) - skin[i]) * k
      hair[i] += (bilinear(near.hair, near.w, near.h, u, v) - hair[i]) * k
    }
  }
  return { face: best, faceCount: faces.length, person, skin, hair }
}
