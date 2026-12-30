import { BROW_L, BROW_R, EYE_L, EYE_R, LIPS_OUTER, NOSTRILS, OVAL, faceField, faceFrame } from './face'
import { emptyField, outputToSource } from './field'
import { flyaways, refineHair, strandFlow } from './hair'
import { healPatch, type Heal } from './heal'
import { bilinear, blur, fillHoles, guided, planesOf, toRGBA8 } from './imaging'
import { LAYERS, MASKS, faceMasks, type Box } from './makeup'
import { applyFix } from './matte'
import { analyse } from './ml'
import { inside, ownerMap, type Owner } from './owner'
import { FRAG, VERT } from './shaders'
import { coverCrop, fitWithin, sourceRect, tileRects, type Rect } from './tiles'
import { fillFrom, isLoop, type Stroke } from './remove'
import { bodyField, findBody, type Body } from './body'
import { DEFAULTS, DEFAULT_FACE, MATCH_SKIN, MAX_FACES, type FaceEdit, type Field, type Fix, type Params, type Pt } from './types'

/** One complete, immutable edit. Undo and redo just switch between these. */
export interface Doc { params: Params; brush: Field | null; heals: readonly Heal[]; stillBg: boolean; fix: Fix | null }
export const EMPTY_DOC: Doc = { params: DEFAULTS, brush: null, heals: [], stillBg: true, fix: null }

const PREVIEW = 1800, WORK = 1024, TILE = 1024, GRID = 144
const UNITS = ['uSrc', 'uCoefA', 'uCoefB', 'uFine', 'uMask', 'uPlate', 'uBlur', 'uBgImg', 'uBrush', 'uOwner', 'uFix', 'uFlow', 'uSleek', 'uFace', 'uMakeup'] as const
type Tex = (typeof UNITS)[number] | 'before'
const isArray = (n: Tex) => n === 'uFace' || n === 'uMakeup'
/** Unit kept free for uploads. */
const SPARE = 15

/** What the photo itself says about one face; edits are applied relative to this. */
interface Look { box: Box; skin: number[]; hair: number[]; lip: number; iris: number; hairL: number; hairTop: number; body: Body | null }
const lumaOf = (c: readonly number[]) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]
const rgb = (hex: string) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255] }

function makeCanvas(w: number, h: number) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c }
function ctx2d(c: HTMLCanvasElement, read = false) {
  const g = c.getContext('2d', { willReadFrequently: read })
  if (!g) throw new Error('This photo is too large for this browser to open.')
  g.imageSmoothingQuality = 'high'
  return g
}
const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/** The photo on a canvas of at most `limit` pixels, or null if this browser cannot hold that. */
function drawn(bmp: ImageBitmap, limit: number): HTMLCanvasElement | null {
  const k = Math.min(1, Math.sqrt(limit / (bmp.width * bmp.height))), c = makeCanvas(Math.floor(bmp.width * k), Math.floor(bmp.height * k))
  try {
    // Over the cap, browsers draw nothing rather than complain, so check that a marker really arrives.
    const g = ctx2d(c, true), x = c.width - 1, y = c.height - 1
    g.fillRect(x, y, 1, 1)
    if (g.getImageData(x, y, 1, 1).data[3] === 255) { g.clearRect(x, y, 1, 1); g.drawImage(bmp, 0, 0, c.width, c.height); return c }
  } catch { /* same as not fitting */ }
  c.width = 0
  return null
}

export class Engine {
  /** Size of the photo as it was opened; larger than width and height if this device had to shrink it. */
  original = { w: 0, h: 0 }
  width = 0
  height = 0
  /** Landmarks of every face found, largest first, in image units. */
  faces: Pt[][] = []
  /** Tint the background while the cutout is being corrected by hand. Never exported. */
  showCut = false
  hasPerson = false
  private gl: WebGL2RenderingContext
  private prog!: WebGLProgram
  private tex = new Map<Tex, WebGLTexture>()
  private loc = new Map<string, WebGLUniformLocation | null>()
  /** Full-resolution pixels with heals applied. */
  private full = makeCanvas(1, 1)
  private preview = makeCanvas(1, 1)
  private before = makeCanvas(1, 1)
  private work = makeCanvas(1, 1)
  private person: Float32Array = new Float32Array(1)
  private skin: Float32Array = new Float32Array(1)
  private hair: Float32Array = new Float32Array(1)
  /** person with the hand-painted corrections applied. */
  private cut: Float32Array = new Float32Array(1)
  private owner: Owner = { w: 1, h: 1, data: new Uint8Array(1) }
  private looks: Look[] = []
  private maskSize = 0
  private plate: Float32Array[] = []
  private heals: readonly Heal[] = []
  private doc: Doc = EMPTY_DOC
  private fields: (Field | null)[] = []
  private images = new Map<number, ImageBitmap>()
  private done = { faces: [] as string[], bodies: [] as string[], brush: null as Field | null, blur: '', bg: null as number | null, fix: null as Fix | null, cut: null as Fix | null, hair: false }
  private loadId = 0

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false })
    if (!gl) throw new Error('This browser has no WebGL2, which the editor needs.')
    this.gl = gl
    this.initGL()
    canvas.addEventListener('webglcontextlost', (e) => e.preventDefault())
    canvas.addEventListener('webglcontextrestored', () => { this.initGL(); if (this.width) { this.uploadAll(); this.draw() } })
  }

  private initGL() {
    const gl = this.gl, prog = gl.createProgram()!
    for (const [t, s] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
      const sh = gl.createShader(t)!
      gl.shaderSource(sh, s); gl.compileShader(sh)
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(sh) ?? 'shader')
      gl.attachShader(prog, sh)
    }
    gl.linkProgram(prog); gl.useProgram(prog)
    this.prog = prog; this.tex.clear(); this.loc.clear()
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)
    const a = gl.getAttribLocation(prog, 'aPos')
    gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    UNITS.forEach((n, i) => { gl.uniform1i(this.u(n), i); if (!isArray(n)) this.setPixels(n, 1, 1, new Uint8Array(4)) })
    this.maskSize = 0
    this.roomForFaces(0)
  }
  private u(n: string) { if (!this.loc.has(n)) this.loc.set(n, this.gl.getUniformLocation(this.prog, n)); return this.loc.get(n)! }

  private bindFor(n: Tex, nearest = false) {
    const gl = this.gl, kind = isArray(n) ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D
    gl.activeTexture(gl.TEXTURE0 + SPARE)
    if (!this.tex.has(n)) this.tex.set(n, gl.createTexture()!)
    gl.bindTexture(kind, this.tex.get(n)!)
    const f = nearest ? gl.NEAREST : gl.LINEAR
    gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, n === 'uMakeup' ? gl.LINEAR_MIPMAP_LINEAR : f); gl.texParameteri(kind, gl.TEXTURE_MAG_FILTER, f)
    gl.texParameteri(kind, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(kind, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }
  /** Storage for each face's warp and makeup masks. */
  private roomForFaces(count: number) {
    const gl = this.gl, n = count ? (count < 3 ? 1024 : 512) : 1, layers = Math.max(1, count)
    this.maskSize = n
    this.bindFor('uFace', true); gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RG32F, GRID, GRID, layers * 2, 0, gl.RG, gl.FLOAT, null)
    this.bindFor('uMakeup'); gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, n, n, layers * LAYERS, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY)
    // Leave no array texture on the spare unit; it is also used for plain ones.
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null)
  }
  private setBytes(n: Tex, w: number, h: number, d: Uint8Array, nearest = false) { this.bindFor(n, nearest); const gl = this.gl; gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, d) }
  private setPixels(n: Tex, w: number, h: number, d: Uint8Array) { this.bindFor(n); const gl = this.gl; gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, d) }
  private setImage(n: Tex, s: TexImageSource) { this.bindFor(n); const gl = this.gl; gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, s) }
  private setFloats(n: Tex, w: number, h: number, planes: Float32Array[]) {
    const d = new Float32Array(w * h * 4), gl = this.gl
    planes.forEach((p, c) => { for (let i = 0; i < p.length; i++) d[i * 4 + c] = p[i] })
    this.bindFor(n); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.FLOAT, d)
  }
  private setField(n: Tex, f: Field) { this.bindFor(n, true); const gl = this.gl; gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, f.w, f.h, 0, gl.RG, gl.FLOAT, f.data) }

  /** Open a photo. Resolves once it is visible; call analyse() next for the smart tools. */
  async load(file: Blob): Promise<void> {
    const id = ++this.loadId
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
    if (id !== this.loadId) return bmp.close()
    // Some phones cap the canvas size. Use the photo's own size if it fits, else the largest that does.
    let full: HTMLCanvasElement | null = null
    for (const limit of [Infinity, 16.7e6, 8e6]) if ((full = drawn(bmp, limit))) break
    this.original = { w: bmp.width, h: bmp.height }
    bmp.close()
    if (!full) throw new Error('This photo is too large for this browser to edit.')
    if (this.full) this.full.width = 0 // hand the old photo's memory back straight away
    this.full = full; this.width = full.width; this.height = full.height
    this.heals = []; this.doc = EMPTY_DOC; this.faces = []; this.looks = []; this.fields = []; this.hasPerson = false; this.showCut = false
    this.owner = { w: 1, h: 1, data: new Uint8Array(1) }
    const p = fitWithin(this.width, this.height, Math.min(PREVIEW, this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE))), w = fitWithin(this.width, this.height, WORK)
    this.preview = makeCanvas(p.w, p.h); this.before = makeCanvas(p.w, p.h); this.work = makeCanvas(w.w, w.h)
    this.canvas.width = p.w; this.canvas.height = p.h
    this.person = new Float32Array(w.w * w.h); this.skin = new Float32Array(w.w * w.h); this.hair = new Float32Array(w.w * w.h); this.cut = this.person
    this.refreshSmall()
    ctx2d(this.before).drawImage(this.preview, 0, 0)
    this.uploadAll(); this.draw()
  }

  /** Find the faces, the people, their skin and their hair. */
  async analyse(): Promise<void> {
    const id = this.loadId, a = await analyse(this.work, this.full)
    if (id !== this.loadId) return
    const w = this.work.width, h = this.work.height
    this.faces = a.faces
    const planes = planesOf(ctx2d(this.work).getImageData(0, 0, w, h)), [r, g, b] = planes
    const luma = r.map((v, i) => 0.3 * v + 0.59 * g[i] + 0.11 * b[i])
    // Snap the masks to real edges in the photo.
    const snap = (m: Float32Array, k: number, eps: number) => { const c = guided(luma, m, w, h, Math.max(2, Math.round(w * k)), eps); return m.map((_, i) => clamp01(c.a[i] * luma[i] + c.b[i])) }
    this.person = snap(a.person, 0.003, 2e-3).map((v) => clamp01((v - 0.03) / 0.94))
    this.cut = this.person
    this.skin = snap(a.skin, 0.005, 4e-4)
    this.hasPerson = this.person.reduce((s, v) => s + v, 0) / this.person.length > 0.01
    this.hair = refineHair(planes, a.hair, this.person, this.browsAndEyes(w, h), w, h, this.faceSize())
    const s = fitWithin(w, h, 320), small = (p: Float32Array) => { const o = new Float32Array(s.w * s.h); for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) o[y * s.w + x] = bilinear(p, w, h, ((x + 0.5) / s.w) * w - 0.5, ((y + 0.5) / s.h) * h - 0.5); return o }
    this.owner = ownerMap(this.faces, small(blur(luma, w, h, 1.5)), small(this.person), s.w, s.h)
    this.cutFeatures(w, h)
    this.looks = this.faces.map((f, i) => this.lookAt(f, i, planes, w, h))
    this.uploadFaces(); this.uploadAnalysis(); this.setDoc(this.doc)
  }
  private browsAndEyes(w: number, h: number): Float32Array {
    const c = makeCanvas(w, h), g = ctx2d(c)
    g.fillStyle = g.strokeStyle = '#fff'; g.lineJoin = 'round'
    for (const f of this.faces) for (const ids of [BROW_L, BROW_R, EYE_L, EYE_R]) { g.beginPath(); ids.forEach((i) => g.lineTo(f[i].x * w, f[i].y * w)); g.closePath(); g.lineWidth = faceFrame(f).width * w * 0.05; g.fill(); g.stroke() }
    const d = g.getImageData(0, 0, w, h).data
    return Float32Array.from({ length: w * h }, (_, i) => d[i * 4 + 3] / 255)
  }
  /** Typical face width in working-copy pixels. */
  private faceSize() { const w = this.work.width; return this.faces.length ? (this.faces.reduce((s, f) => s + faceFrame(f).width, 0) / this.faces.length) * w : w * 0.3 }
  private ownerAt(x: number, y: number, w: number, h: number) { const o = this.owner; return o.data[Math.min(o.h - 1, Math.floor((y / h) * o.h)) * o.w + Math.min(o.w - 1, Math.floor((x / w) * o.w))] }

  /** Average colours of one person's skin, hair, lips and irises. */
  private lookAt(f: Pt[], id: number, planes: Float32Array[], w: number, h: number): Look {
    const mean = (x0: number, y0: number, x1: number, y1: number, weight: (i: number, x: number, y: number) => number) => {
      const s = [0, 0, 0]
      let n = 0
      for (let y = Math.max(0, Math.floor(y0)); y < Math.min(h, y1); y++) for (let x = Math.max(0, Math.floor(x0)); x < Math.min(w, x1); x++) {
        const i = y * w + x, k = weight(i, x, y)
        if (k > 0) { n += k; for (let c = 0; c < 3; c++) s[c] += planes[c][i] * k }
      }
      return n > 0 ? s.map((v) => v / n) : null
    }
    const ring = (ids: number[]) => ids.map((i) => ({ x: f[i].x * w, y: f[i].y * w }))
    const within = (pts: Pt[], weight = (_: number) => 1) => { const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y); return mean(Math.min(...xs), Math.min(...ys), Math.max(...xs) + 1, Math.max(...ys) + 1, (i, x, y) => (inside(pts, x + 0.5, y + 0.5) ? weight(i) : 0)) }
    const skin = within(ring(OVAL), (i) => this.skin[i]) ?? [0.7, 0.55, 0.48]
    const hair = mean(0, 0, w, h, (i, x, y) => (this.hair[i] > 0.7 && this.ownerAt(x, y, w, h) === id ? 1 : 0)) ?? [0.2, 0.15, 0.12]
    const iris = [468, 473].map((c) => { const e = f[c === 468 ? 469 : 474], q = f[c], R = Math.max(1, Math.hypot(e.x - q.x, e.y - q.y) * w * 0.85), X = q.x * w, Y = q.y * w; return mean(X - R, Y - R, X + R + 1, Y + R + 1, (_, x, y) => { const l = Math.hypot(x + 0.5 - X, y + 0.5 - Y) / R; return l < 1 && l > 0.45 ? 1 : 0 }) }).filter((v) => v !== null)
    // How high the hair reaches above the middle of the face, where 1 is the top of the forehead.
    const F = faceFrame(f), mx = (f[10].x + f[152].x) / 2, my = (f[10].y + f[152].y) / 2, tall = Math.hypot(f[10].x - f[152].x, f[10].y - f[152].y) / 2
    let hairTop = 1.15
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (this.hair[y * w + x] > 0.5 && this.ownerAt(x, y, w, h) === id) {
      const rx = x / w - mx, ry = y / w - my, u = (rx * F.ux.x + ry * F.ux.y) / (F.width * 0.5), v = (rx * F.uy.x + ry * F.uy.y) / tall
      if (Math.abs(u) < 0.5 && v < 0) hairTop = Math.max(hairTop, Math.hypot(u, v))
    }
    const body = findBody(f, this.person, w, h, (x, y) => this.ownerAt(x, y, w, h) === id)
    return { body, hairTop: Math.min(2.4, hairTop), box: { x0: 0, y0: 0, size: 1 }, skin, hair, lip: lumaOf(within(ring(LIPS_OUTER)) ?? skin), iris: iris.length ? iris.reduce((s, v) => s + lumaOf(v) / iris.length, 0) : 0.2, hairL: lumaOf(hair) }
  }
  private uploadFaces() {
    const gl = this.gl, n = this.faces.length
    this.roomForFaces(n)
    this.done.faces = []; this.done.bodies = []
    if (n) {
      const size = this.maskSize, px = new Uint8Array(size * size * 4)
      this.faces.forEach((f, i) => {
        const { box, planes } = faceMasks(f, size)
        this.looks[i].box = box
        for (let l = 0; l < LAYERS; l++) {
          for (let c = 0; c < 4; c++) { const m = MASKS[l * 4 + c], q = m && planes[m]; for (let j = 0; j < size * size; j++) px[j * 4 + c] = q ? q[j] * 255 + 0.5 : 0 }
          this.bindFor('uMakeup'); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i * LAYERS + l, size, size, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
        }
      })
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY); gl.bindTexture(gl.TEXTURE_2D_ARRAY, null)
    }
    this.setBytes('uOwner', this.owner.w, this.owner.h, this.owner.data, true)
  }

  /** Remove eyes, brows, lips and nostrils from the skin mask and soften its edge. */
  private cutFeatures(w: number, h: number) {
    let m = this.skin.map((v) => clamp01((v - 0.45) / 0.4))
    if (this.faces.length) {
      const c = makeCanvas(w, h), g = ctx2d(c)
      g.fillStyle = g.strokeStyle = '#fff'; g.lineJoin = 'round'
      const tops = this.faces.map((f) => {
        const fw = faceFrame(f).width * w
        const shape = (ids: number[], grow: number) => {
          g.beginPath()
          ids.forEach((i, k) => { const p = f[i]; if (k) g.lineTo(p.x * w, p.y * w); else g.moveTo(p.x * w, p.y * w) })
          g.closePath(); g.lineWidth = fw * grow; g.fill(); if (grow) g.stroke()
        }
        shape(EYE_R, 0.075); shape(EYE_L, 0.075); shape(BROW_R, 0.025); shape(BROW_L, 0.025); shape(LIPS_OUTER, 0.03)
        NOSTRILS.forEach((n) => shape(n, 0))
        return Math.min(...OVAL.map((i) => f[i].y)) * w - fw * 0.12
      })
      const cut = g.getImageData(0, 0, w, h).data
      m = m.map((v, i) => v * (1 - cut[i * 4 + 3] / 255))
      // Hair reaching over the forehead: only trust skin inside or below the face outline there.
      for (let y = 0; y < Math.min(h, Math.max(...tops)); y++) for (let x = 0; x < w; x++) if (y < tops[this.ownerAt(x, y, w, h)]) m[y * w + x] = 0
    }
    // Pull in before softening, so the soft edge falls inside the skin.
    const s = Math.max(1.2, this.faces.length ? this.faceSize() * 0.012 : w * 0.003), soft = blur(m, w, h, s)
    this.skin = blur(soft.map((v, i) => Math.min(m[i], clamp01((v - 0.5) * 2))), w, h, s * 0.5)
  }

  private refreshSmall() {
    ctx2d(this.preview).drawImage(this.full, 0, 0, this.preview.width, this.preview.height)
    const g = ctx2d(this.work, true)
    g.clearRect(0, 0, this.work.width, this.work.height)
    g.drawImage(this.preview, 0, 0, this.work.width, this.work.height)
  }
  private uploadAll() {
    this.setImage('uSrc', this.preview); this.setImage('before', this.before)
    this.done = { faces: [], bodies: [], brush: null, blur: '', bg: null, fix: null, cut: null, hair: false }
    this.uploadFaces(); this.uploadAnalysis()
    this.sync()
  }
  /** Everything derived from the small working copy. */
  private uploadAnalysis() {
    const w = this.work.width, h = this.work.height, planes = planesOf(ctx2d(this.work, true).getImageData(0, 0, w, h))
    const fw = this.faceSize()
    const c = planes.map((p) => guided(p, p, w, h, Math.max(2, fw * 0.035), 0.0045))
    this.setFloats('uCoefA', w, h, c.map((x) => x.a)); this.setFloats('uCoefB', w, h, c.map((x) => x.b))
    this.setPixels('uFine', w, h, toRGBA8(planes.map((p) => blur(p, w, h, Math.max(1, fw * 0.006)))))
    this.uploadCut(planes)
  }
  /** The cutout, the filled-in background behind it, and nothing else. */
  private uploadCut(planes: Float32Array[]) {
    const w = this.work.width, h = this.work.height, fix = this.doc.fix
    this.cut = fix ? this.person.map((v, i) => applyFix(v, fix.data[i])) : this.person
    this.setPixels('uMask', w, h, toRGBA8([this.person, this.skin, this.hair, blur(this.cut, w, h, w * 0.012)]))
    const near = blur(this.cut, w, h, Math.max(1.5, w * 0.004)), known = near.map((v) => 1 - clamp01((v - 0.02) * 8))
    this.plate = this.hasPerson ? fillHoles(planes, known, w, h) : planes
    this.setPixels('uPlate', w, h, toRGBA8(this.plate))
    this.done.blur = ''; this.done.cut = fix; this.done.hair = false
  }
  private workPlanes() { return planesOf(ctx2d(this.work, true).getImageData(0, 0, this.work.width, this.work.height)) }
  /** Strand direction and flyaways, worked out the first time a hair tool needs them. */
  private uploadHair() {
    const w = this.work.width, h = this.work.height, planes = this.workPlanes(), fw = this.faceSize(), [r, g, b] = planes
    const flow = strandFlow(r.map((v, i) => 0.3 * v + 0.59 * g[i] + 0.11 * b[i]), w, h, Math.max(1.5, fw * 0.018))
    this.setPixels('uFlow', w, h, toRGBA8(flow))
    const { band, fill } = flyaways(planes, this.hair, this.cut, w, h, fw)
    this.setPixels('uSleek', w, h, toRGBA8([...fill, band]))
    this.done.hair = true
  }

  addImage(id: number, img: ImageBitmap) { this.images.set(id, img) }

  private edit(i: number): FaceEdit { return this.doc.params.faces[i] ?? DEFAULT_FACE }

  /** `live` marks a brush stroke still in progress: slower follow-up work waits until it ends. */
  setDoc(doc: Doc, live = false) {
    this.doc = doc
    if (doc.heals !== this.heals) this.applyHeals(doc.heals)
    this.sync(live); this.draw()
  }

  /** Bring textures in line with the current document, redoing only what changed. */
  private sync(live = false) {
    const { params: p, brush, fix } = this.doc, gl = this.gl
    this.faces.forEach((f, i) => {
      const e = this.edit(i), others = this.faces.filter((_, k) => k !== i), n = this.faces.length
      const put = (layer: number, field: Field | null) => {
        this.fields[layer] = field
        if (field) { this.bindFor('uFace', true); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, GRID, GRID, 1, gl.RG, gl.FLOAT, field.data); gl.bindTexture(gl.TEXTURE_2D_ARRAY, null) }
      }
      const face = JSON.stringify([e.shape, e.volume, e.move, e.tuck]), body = JSON.stringify([e.slim, e.waist, e.waistAt])
      if (face !== this.done.faces[i]) { put(i, faceField(f, e.shape, GRID, e.volume, others, this.looks[i]?.hairTop, e.move, e.tuck)); this.done.faces[i] = face }
      if (body !== this.done.bodies[i]) { put(n + i, bodyField(f, this.looks[i]?.body ?? null, e, others, GRID)); this.done.bodies[i] = body }
    })
    if (fix !== this.done.fix) { if (fix) this.setBytes('uFix', fix.w, fix.h, fix.data); this.done.fix = fix }
    if (!live && fix !== this.done.cut) this.uploadCut(this.workPlanes())
    if (!live && !this.done.hair && p.faces.some((e) => e.sleek > 0 || e.flyaway > 0)) this.uploadHair()
    if (brush !== this.done.brush) { if (brush) this.setField('uBrush', brush); this.done.brush = brush }
    if (p.bg === 'blur' && this.done.blur !== String(p.bgBlur) && this.plate.length) {
      const W = this.work.width, H = this.work.height, s = fitWithin(W, H, 400)
      const small = this.plate.map((q) => { const o = new Float32Array(s.w * s.h); for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) o[y * s.w + x] = bilinear(q, W, H, ((x + 0.5) / s.w) * W - 0.5, ((y + 0.5) / s.h) * H - 0.5); return o })
      const sigma = 0.6 + p.bgBlur ** 1.5 * 0.045 * Math.max(s.w, s.h)
      this.setPixels('uBlur', s.w, s.h, toRGBA8(small.map((q) => blur(q, s.w, s.h, sigma))))
      this.done.blur = String(p.bgBlur)
    }
    if (p.bg === 'image' && p.bgImage !== null && this.done.bg !== p.bgImage) {
      this.setImage('uBgImg', this.images.get(p.bgImage)!); this.done.bg = p.bgImage
    }
  }

  private applyHeals(next: readonly Heal[]) {
    const g = ctx2d(this.full, true)
    let same = 0
    while (same < next.length && same < this.heals.length && next[same] === this.heals[same]) same++
    for (let i = this.heals.length - 1; i >= same; i--) g.putImageData(this.heals[i].before, this.heals[i].x, this.heals[i].y)
    for (let i = same; i < next.length; i++) g.putImageData(next[i].after, next[i].x, next[i].y)
    this.heals = next
    this.refreshSmall(); this.setImage('uSrc', this.preview); this.uploadAnalysis()
  }

  /** Heal around an on-screen point. radius is in image units. Returns null if no clean patch fits. */
  heal(at: Pt, radius: number): Heal | null {
    const s = this.toSource(at), W = this.width, r = Math.max(2, radius * W), reach = Math.ceil(r * 5)
    const cx = s.x * W, cy = s.y * W
    if (cx < 0 || cy < 0 || cx >= W || cy >= this.height) return null
    const x = Math.max(0, Math.floor(cx) - reach), y = Math.max(0, Math.floor(cy) - reach)
    const region = ctx2d(this.full, true).getImageData(x, y, Math.min(W, Math.ceil(cx) + reach) - x, Math.min(this.height, Math.ceil(cy) + reach) - y)
    const k = this.work.width / W
    const res = healPatch(region, cx - x, cy - y, r, (px, py) => bilinear(this.skin, this.work.width, this.work.height, (px + x) * k, (py + y) * k))
    if (!res) return null
    const X = x + res.x, Y = y + res.y
    return { x: X, y: Y, after: res.after, before: ctx2d(this.full, true).getImageData(X, Y, res.after.width, res.after.height) }
  }

  /** Paint out whatever the strokes cover, using what surrounds it. Returns null if that is not possible. */
  erase(strokes: readonly Stroke[]): Heal | null {
    const W = this.width, H = this.height, list = strokes.map((s) => ({ loop: isLoop(s), r: s.r * W * 1.05 + 1, pts: s.pts.map((p) => { const q = this.toSource(p); return { x: q.x * W, y: q.y * W } }) }))
    let x0 = W, y0 = H, x1 = 0, y1 = 0
    for (const s of list) for (const p of s.pts) { x0 = Math.min(x0, p.x - s.r); x1 = Math.max(x1, p.x + s.r); y0 = Math.min(y0, p.y - s.r); y1 = Math.max(y1, p.y + s.r) }
    x0 = Math.max(0, Math.floor(x0) - 2); y0 = Math.max(0, Math.floor(y0) - 2); x1 = Math.min(W, Math.ceil(x1) + 2); y1 = Math.min(H, Math.ceil(y1) + 2)
    if (x1 - x0 < 3 || y1 - y0 < 3) return null
    const pad = Math.round(Math.max(x1 - x0, y1 - y0) * 0.9 + W * 0.02), X = Math.max(0, x0 - pad), Y = Math.max(0, y0 - pad), w = Math.min(W, x1 + pad) - X, h = Math.min(H, y1 + pad) - Y
    const c = makeCanvas(w, h), g = ctx2d(c, true)
    g.translate(-X, -Y); g.lineCap = g.lineJoin = 'round'
    for (const s of list) {
      g.beginPath(); s.pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)))
      if (s.pts.length === 1) g.lineTo(s.pts[0].x + 0.01, s.pts[0].y)
      g.lineWidth = s.r * 2; g.stroke(); if (s.loop) g.fill()
    }
    const paint = g.getImageData(0, 0, w, h).data, n = w * h, hole = new Uint8Array(n), use = new Uint8Array(n).fill(1)
    c.width = 0
    for (let i = 0; i < n; i++) hole[i] = paint[i * 4 + 3] > 8 ? 1 : 0
    // Something removed from the backdrop must not be filled with pieces of a person.
    const k = this.work.width / W, isPerson = (i: number) => this.person[Math.min(this.work.height - 1, Math.floor((Y + Math.floor(i / w)) * k)) * this.work.width + Math.min(this.work.width - 1, Math.floor((X + (i % w)) * k))] > 0.3
    let ring = 0, people = 0
    for (let i = 0; i < n; i++) if (!hole[i] && ((i % w && hole[i - 1]) || (i % w < w - 1 && hole[i + 1]) || (i >= w && hole[i - w]) || (i < n - w && hole[i + w]))) { ring++; if (isPerson(i)) people++ }
    if (people < ring * 0.35) for (let i = 0; i < n; i++) if (isPerson(i)) use[i] = 0
    const full = ctx2d(this.full, true), img = full.getImageData(X, Y, w, h)
    if (!fillFrom(img, hole, use)) return null
    const before = full.getImageData(x0, y0, x1 - x0, y1 - y0), after = new ImageData(before.width, before.height)
    for (let y = 0; y < after.height; y++) { const o = ((y + y0 - Y) * w + x0 - X) * 4; after.data.set(img.data.subarray(o, o + after.width * 4), y * after.width * 4) }
    return { x: x0, y: y0, before, after }
  }

  toSource(p: Pt): Pt { return outputToSource(this.fields, this.doc.brush, p) }
  get workSize() { return { w: this.work.width, h: this.work.height } }
  /** Small square picture of one face, for the person picker. */
  thumbnail(i: number, size = 96): string {
    const c = makeCanvas(size, size), F = faceFrame(this.faces[i]), k = this.before.width, s = F.width * 1.7 * k
    ctx2d(c).drawImage(this.before, F.centre.x * k - s / 2, (F.centre.y + F.width * 0.12) * k - s / 2, s, s, 0, 0, size, size)
    return c.toDataURL('image/jpeg', 0.85)
  }
  /** Which face a point in the picture (image units) belongs to, or null if it is on none. */
  faceAt(p: Pt): number | null {
    const q = this.toSource(p), i = this.faces.findIndex((f) => { const F = faceFrame(f); return Math.hypot(F.centre.x - q.x, F.centre.y + F.width * 0.1 - q.y) < F.width * 0.95 })
    return i < 0 ? null : i
  }
  newBrushField(): Field {
    const a = this.height / this.width, k = 512 / Math.max(1, a)
    return emptyField(Math.max(8, Math.round(k)), Math.max(8, Math.round(k * a)), 0, 0, 1, a)
  }

  private uniforms(before: boolean, outWidth: number) {
    const gl = this.gl, p = before ? DEFAULTS : this.doc.params, b = before ? null : this.doc.brush
    const bg = p.bg === 'image' && p.bgImage === null ? 'none' : p.bg
    gl.useProgram(this.prog)
    UNITS.forEach((n, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(isArray(n) ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D, this.tex.get(before && n === 'uSrc' ? 'before' : n)!) })
    gl.uniform1f(this.u('uAspect'), this.height / this.width)
    gl.uniform1i(this.u('uHasBrush'), b ? 1 : 0); gl.uniform1i(this.u('uHasFix'), !before && this.doc.fix ? 1 : 0)
    this.faceUniforms(before, outWidth)
    if (b) gl.uniform4f(this.u('uBrushBox'), b.x0, b.y0, b.x1, b.y1)
    gl.uniform1i(this.u('uShowCut'), 0); gl.uniform1i(this.u('uStillBg'), this.hasPerson && this.doc.stillBg ? 1 : 0)
    gl.uniform1f(this.u('uBright'), p.brightness * 0.9); gl.uniform1f(this.u('uContrast'), p.contrast)
    gl.uniform1f(this.u('uWarm'), p.warmth); gl.uniform1f(this.u('uSat'), p.saturation); gl.uniform1f(this.u('uFeather'), p.feather)
    gl.uniform1i(this.u('uBg'), this.hasPerson ? ['none', 'blur', 'color', 'image'].indexOf(bg) : 0)
    gl.uniform3fv(this.u('uBgColor'), rgb(p.bgColor))
    const img = p.bgImage !== null ? this.images.get(p.bgImage) : null
    if (img) gl.uniform4f(this.u('uCover'), ...coverCrop(img.width, img.height, this.width, this.height))
  }
  private faceUniforms(before: boolean, outWidth: number) {
    const gl = this.gl, n = this.faces.length, ids = Array.from({ length: MAX_FACES }, (_, i) => i)
    const e = ids.map((i) => (before ? DEFAULT_FACE : this.edit(i))), looks = ids.map((i) => this.looks[i])
    const v4 = (name: string, f: (i: number) => number[]) => gl.uniform4fv(this.u(name + '[0]'), ids.flatMap(f)), v3 = (name: string, f: (i: number) => number[]) => gl.uniform3fv(this.u(name + '[0]'), ids.flatMap(f))
    gl.uniform1i(this.u('uFaces'), n)
    gl.uniform4fv(this.u('uFaceBox[0]'), [...ids, ...ids.map((i) => i + MAX_FACES)].flatMap((i) => { const f = before ? null : this.fields[i]; return f ? [f.x0, f.y0, f.x1, f.y1] : [2, 2, 1, 1] }))
    v4('uBox', (i) => { const b = looks[i]?.box; return b ? [b.x0, b.y0, b.size, Math.max(0, Math.log2(this.maskSize / (b.size * outWidth)))] : [9, 9, 1, 0] })
    v4('uSkin', (i) => [e[i].smooth, e[i].texture, looks[i] ? e[i].foundation : 0, e[i].shade])
    v4('uAmtA', (i) => [e[i].lips, e[i].shadow, e[i].liner, e[i].lashes])
    v4('uAmtB', (i) => [e[i].blush, e[i].contour, e[i].highlight, e[i].brows])
    v4('uAmtC', (i) => [e[i].white, e[i].iris, e[i].under, e[i].define])
    v4('uAmtD', (i) => [e[i].wing, e[i].gloss, e[i].irisTint, 0])
    v4('uAmtE', (i) => [e[i].teeth, e[i].tuck, 0, 0])
    v4('uHair', (i) => (looks[i] ? [e[i].hairTint, e[i].sleek, e[i].flyaway, e[i].shine] : [0, 0, 0, 0]))
    v4('uRef', (i) => { const l = looks[i]; return l ? [l.lip, l.iris, l.hairL, this.strandStep(i)] : [1, 1, 1, 0] })
    v3('uSkinMean', (i) => looks[i]?.skin ?? [1, 1, 1]); v3('uHairMean', (i) => looks[i]?.hair ?? [0, 0, 0])
    v3('uLipC', (i) => rgb(e[i].lipColor)); v3('uShadowC', (i) => rgb(e[i].shadowColor)); v3('uLinerC', (i) => rgb(e[i].linerColor)); v3('uBlushC', (i) => rgb(e[i].blushColor))
    v3('uBaseC', (i) => (e[i].baseColor === MATCH_SKIN ? looks[i]?.skin ?? [1, 1, 1] : rgb(e[i].baseColor)))
    v3('uBrowC', (i) => rgb(e[i].browColor)); v3('uIrisC', (i) => rgb(e[i].irisColor)); v3('uHairC', (i) => rgb(e[i].hairColor))
  }
  /** This person's average skin tone in the photo, as a hex colour. */
  skinTone(i: number) { return '#' + (this.looks[i]?.skin ?? [0.85, 0.68, 0.58]).map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('') }
  /** Distance between samples when combing hair along its strands, in image units. */
  private strandStep(i: number) { return faceFrame(this.faces[i]).width * 0.009 }
  private tile(t: Rect, s: Rect, flip: number) {
    const gl = this.gl, W = this.width, H = this.height
    gl.uniform4f(this.u('uTile'), t.x / W, t.y / H, t.w / W, t.h / H)
    gl.uniform4f(this.u('uSrcRect'), s.x / W, s.y / H, s.w / W, s.h / H)
    gl.uniform1f(this.u('uFlip'), flip)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  draw(before = false) {
    if (!this.width) return
    const gl = this.gl, all = { x: 0, y: 0, w: this.width, h: this.height }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    this.uniforms(before, this.canvas.width)
    if (this.showCut && !before) gl.uniform1i(this.u('uShowCut'), 1)
    this.tile(all, all, -1)
  }

  /** Redraw at the photo's own size, tile by tile, from the full-resolution pixels. */
  async render(onProgress?: (f: number) => void): Promise<HTMLCanvasElement> {
    const gl = this.gl, W = this.width, H = this.height, src = ctx2d(this.full, true)
    const out = makeCanvas(W, H), og = ctx2d(out, true), tiles = tileRects(W, H, TILE), max = gl.getParameter(gl.MAX_TEXTURE_SIZE)
    const reach = Math.max(0, ...this.faces.map((_, i) => (this.edit(i).sleek > 0 ? this.strandStep(i) * 6 * W : 0)))
    const id = this.loadId, fb = gl.createFramebuffer(), target = gl.createTexture()
    gl.activeTexture(gl.TEXTURE15); gl.bindTexture(gl.TEXTURE_2D, target); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, TILE, TILE)
    try {
      for (let i = 0; i < tiles.length; i++) {
        const t = tiles[i], s = sourceRect(t, W, H, this.fields, this.doc.brush, reach)
        if (s.w > max || s.h > max) throw new Error('This edit is too large for this device to export.')
        this.setImage('uSrc', src.getImageData(s.x, s.y, s.w, s.h))
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0)
        gl.viewport(0, 0, t.w, t.h)
        this.uniforms(false, W); this.tile(t, s, 1)
        const px = new ImageData(t.w, t.h)
        gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(px.data.buffer))
        if (gl.isContextLost()) throw new Error('The graphics chip ran out of memory. Close other tabs and try again.')
        og.putImageData(px, t.x, t.y)
        onProgress?.((i + 1) / tiles.length)
        // Let the page repaint. The preview texture goes back first in case something draws meanwhile.
        this.setImage('uSrc', this.preview)
        await new Promise((r) => setTimeout(r))
        if (id !== this.loadId) throw new Error('Another photo was opened during export.')
      }
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteTexture(target)
      this.setImage('uSrc', this.preview); this.draw()
    }
    return out
  }

  async export(type: 'image/jpeg' | 'image/png', onProgress?: (f: number) => void): Promise<Blob> {
    const c = await this.render(onProgress)
    if (type === 'image/jpeg') {
      // JPG has no transparency; put see-through photos on white instead of black.
      const g = ctx2d(c, true)
      g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height)
    }
    return new Promise((ok, no) => c.toBlob((b) => { c.width = 0; if (b) ok(b); else no(new Error('The browser could not save a photo this large.')) }, type, 0.95))
  }
}
