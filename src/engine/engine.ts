import { BROW_L, BROW_R, EYE_L, EYE_R, LIPS_OUTER, NOSTRILS, OVAL, faceField, faceFrame } from './face'
import { emptyField, outputToSource } from './field'
import { healPatch, type Heal } from './heal'
import { bilinear, blur, fillHoles, guided, planesOf, toRGBA8 } from './imaging'
import { analyse } from './ml'
import { FRAG, VERT } from './shaders'
import { coverCrop, fitWithin, sourceRect, tileRects, type Rect } from './tiles'
import { DEFAULTS, type Field, type Params, type Pt } from './types'

/** One complete, immutable edit. Undo and redo just switch between these. */
export interface Doc { params: Params; brush: Field | null; heals: readonly Heal[]; stillBg: boolean }
export const EMPTY_DOC: Doc = { params: DEFAULTS, brush: null, heals: [], stillBg: true }

const PREVIEW = 1800, WORK = 1024, TILE = 1024
type Tex = 'uSrc' | 'uCoefA' | 'uCoefB' | 'uFine' | 'uMask' | 'uPlate' | 'uBlur' | 'uBgImg' | 'uFace' | 'uBrush' | 'before'
const UNITS: Tex[] = ['uSrc', 'uCoefA', 'uCoefB', 'uFine', 'uMask', 'uPlate', 'uBlur', 'uBgImg', 'uFace', 'uBrush']

function makeCanvas(w: number, h: number) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c }
function ctx2d(c: HTMLCanvasElement, read = false) {
  const g = c.getContext('2d', { willReadFrequently: read })
  if (!g) throw new Error('This photo is too large for this browser to open.')
  g.imageSmoothingQuality = 'high'
  return g
}
const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

export class Engine {
  width = 0
  height = 0
  face: Pt[] | null = null
  faceCount = 0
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
  private plate: Float32Array[] = []
  private heals: readonly Heal[] = []
  private doc: Doc = EMPTY_DOC
  private faceF: Field | null = null
  private images = new Map<number, ImageBitmap>()
  private done = { face: '', brush: null as Field | null, blur: '', bg: null as number | null }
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
    UNITS.forEach((n, i) => { gl.uniform1i(this.u(n), i); this.setPixels(n, 1, 1, new Uint8Array(4)) })
  }
  private u(n: string) { if (!this.loc.has(n)) this.loc.set(n, this.gl.getUniformLocation(this.prog, n)); return this.loc.get(n)! }

  private bindFor(n: Tex, nearest = false) {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE15)
    if (!this.tex.has(n)) this.tex.set(n, gl.createTexture()!)
    gl.bindTexture(gl.TEXTURE_2D, this.tex.get(n)!)
    const f = nearest ? gl.NEAREST : gl.LINEAR
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }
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
    const full = makeCanvas(bmp.width, bmp.height), g = ctx2d(full, true)
    g.drawImage(bmp, 0, 0)
    // Browsers with a canvas size cap draw nothing rather than throwing.
    const probe = makeCanvas(1, 1), pg = ctx2d(probe); pg.drawImage(bmp, bmp.width >> 1, bmp.height >> 1, 1, 1, 0, 0, 1, 1)
    const want = pg.getImageData(0, 0, 1, 1).data, got = g.getImageData(bmp.width >> 1, bmp.height >> 1, 1, 1).data
    bmp.close()
    if (want[3] !== got[3]) throw new Error('This photo is too large for this browser to edit at full size.')
    this.full = full; this.width = full.width; this.height = full.height
    this.heals = []; this.doc = EMPTY_DOC; this.face = null; this.faceCount = 0; this.hasPerson = false; this.faceF = null
    const p = fitWithin(this.width, this.height, Math.min(PREVIEW, this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE))), w = fitWithin(this.width, this.height, WORK)
    this.preview = makeCanvas(p.w, p.h); this.before = makeCanvas(p.w, p.h); this.work = makeCanvas(w.w, w.h)
    this.canvas.width = p.w; this.canvas.height = p.h
    this.person = new Float32Array(w.w * w.h); this.skin = new Float32Array(w.w * w.h); this.hair = new Float32Array(w.w * w.h)
    this.refreshSmall()
    ctx2d(this.before).drawImage(this.preview, 0, 0)
    this.uploadAll(); this.draw()
  }

  /** Find the face, the person and the skin. */
  async analyse(): Promise<void> {
    const id = this.loadId, a = await analyse(this.work)
    if (id !== this.loadId) return
    const w = this.work.width, h = this.work.height
    this.face = a.face; this.faceCount = a.faceCount
    const [r, g, b] = planesOf(ctx2d(this.work).getImageData(0, 0, w, h))
    const luma = r.map((v, i) => 0.3 * v + 0.59 * g[i] + 0.11 * b[i])
    const fine = Math.max(2, Math.round(w * 0.005))
    // Snap both masks to real edges in the photo.
    const snap = (m: Float32Array) => { const c = guided(luma, m, w, h, fine, 4e-4); return m.map((_, i) => clamp01(c.a[i] * luma[i] + c.b[i])) }
    this.person = snap(a.person); this.skin = snap(a.skin); this.hair = a.hair
    this.hasPerson = this.person.reduce((s, v) => s + v, 0) / this.person.length > 0.01
    this.cutFeatures(w, h)
    this.done.face = ''
    this.uploadAnalysis(); this.setDoc(this.doc)
  }

  /** Remove eyes, brows, lips and nostrils from the skin mask and soften its edge. */
  private cutFeatures(w: number, h: number) {
    const s = Math.max(1.2, this.face ? faceFrame(this.face).width * w * 0.012 : w * 0.003)
    let m = this.skin.map((v) => clamp01((v - 0.45) / 0.4))
    if (this.face) {
      const c = makeCanvas(w, h), g = ctx2d(c), fw = faceFrame(this.face).width * w
      const shape = (ids: number[], grow: number) => {
        g.beginPath()
        ids.forEach((i, k) => { const p = this.face![i]; if (k) g.lineTo(p.x * w, p.y * w); else g.moveTo(p.x * w, p.y * w) })
        g.closePath(); g.lineJoin = 'round'; g.lineWidth = fw * grow; g.fill(); if (grow) g.stroke()
      }
      g.fillStyle = g.strokeStyle = '#fff'
      shape(EYE_R, 0.075); shape(EYE_L, 0.075); shape(BROW_R, 0.025); shape(BROW_L, 0.025); shape(LIPS_OUTER, 0.03)
      NOSTRILS.forEach((n) => shape(n, 0))
      const cut = g.getImageData(0, 0, w, h).data
      m = m.map((v, i) => v * (1 - cut[i * 4 + 3] / 255))
      // Hair reaching over the forehead: only trust skin inside or below the face outline there.
      const top = Math.min(...OVAL.map((i) => this.face![i].y)) * w - fw * 0.12
      for (let i = 0; i < Math.min(m.length, Math.max(0, Math.floor(top)) * w); i++) m[i] = 0
    }
    // Pull in before softening, so the soft edge falls inside the skin.
    const soft = blur(m, w, h, s)
    this.skin = soft.map((v, i) => Math.min(m[i], clamp01((v - 0.5) * 2)))
    this.skin = blur(this.skin, w, h, s * 0.5)
  }

  private refreshSmall() {
    ctx2d(this.preview).drawImage(this.full, 0, 0, this.preview.width, this.preview.height)
    const g = ctx2d(this.work, true)
    g.clearRect(0, 0, this.work.width, this.work.height)
    g.drawImage(this.preview, 0, 0, this.work.width, this.work.height)
  }
  private uploadAll() {
    this.setImage('uSrc', this.preview); this.setImage('before', this.before)
    this.uploadAnalysis()
    this.done = { face: '', brush: null, blur: '', bg: null }
    this.sync()
  }
  /** Everything derived from the small working copy. */
  private uploadAnalysis() {
    const w = this.work.width, h = this.work.height, planes = planesOf(ctx2d(this.work, true).getImageData(0, 0, w, h))
    const fw = this.face ? faceFrame(this.face).width * w : w * 0.3
    const c = planes.map((p) => guided(p, p, w, h, Math.max(2, fw * 0.035), 0.0045))
    this.setFloats('uCoefA', w, h, c.map((x) => x.a)); this.setFloats('uCoefB', w, h, c.map((x) => x.b))
    this.setPixels('uFine', w, h, toRGBA8(planes.map((p) => blur(p, w, h, Math.max(1, fw * 0.006)))))
    this.setPixels('uMask', w, h, toRGBA8([this.person, this.skin, this.hair, blur(this.person, w, h, w * 0.012)]))
    const near = blur(this.person, w, h, Math.max(1.5, w * 0.004)), known = near.map((v) => 1 - clamp01((v - 0.02) * 8))
    this.plate = this.hasPerson ? fillHoles(planes, known, w, h) : planes
    this.setPixels('uPlate', w, h, toRGBA8(this.plate))
    this.done.blur = ''
  }

  addImage(id: number, img: ImageBitmap) { this.images.set(id, img) }

  setDoc(doc: Doc) {
    this.doc = doc
    if (doc.heals !== this.heals) this.applyHeals(doc.heals)
    this.sync(); this.draw()
  }

  /** Bring textures in line with the current document, redoing only what changed. */
  private sync() {
    const { params: p, brush } = this.doc
    const key = this.face ? JSON.stringify(p.face) : ''
    if (key !== this.done.face) {
      this.faceF = this.face ? faceField(this.face, p.face) : null
      if (this.faceF) this.setField('uFace', this.faceF)
      this.done.face = key
    }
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

  toSource(p: Pt): Pt { return outputToSource(this.faceF, this.doc.brush, p) }
  newBrushField(): Field {
    const a = this.height / this.width, k = 320 / Math.max(1, a)
    return emptyField(Math.max(8, Math.round(k)), Math.max(8, Math.round(k * a)), 0, 0, 1, a)
  }

  private uniforms(before: boolean) {
    const gl = this.gl, p = before ? DEFAULTS : this.doc.params, b = before ? null : this.doc.brush, f = before ? null : this.faceF
    const bg = p.bg === 'image' && p.bgImage === null ? 'none' : p.bg
    gl.useProgram(this.prog)
    UNITS.forEach((n, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, this.tex.get(before && n === 'uSrc' ? 'before' : n)!) })
    gl.uniform1f(this.u('uAspect'), this.height / this.width)
    gl.uniform1i(this.u('uHasFace'), f ? 1 : 0); gl.uniform1i(this.u('uHasBrush'), b ? 1 : 0)
    if (f) gl.uniform4f(this.u('uFaceBox'), f.x0, f.y0, f.x1, f.y1)
    if (b) gl.uniform4f(this.u('uBrushBox'), b.x0, b.y0, b.x1, b.y1)
    gl.uniform1i(this.u('uStillBg'), this.hasPerson && this.doc.stillBg ? 1 : 0)
    gl.uniform1f(this.u('uSmooth'), p.smooth); gl.uniform1f(this.u('uTexture'), p.texture)
    gl.uniform1f(this.u('uBright'), p.brightness * 0.9); gl.uniform1f(this.u('uContrast'), p.contrast)
    gl.uniform1f(this.u('uWarm'), p.warmth); gl.uniform1f(this.u('uSat'), p.saturation); gl.uniform1f(this.u('uFeather'), p.feather)
    gl.uniform1i(this.u('uBg'), this.hasPerson ? ['none', 'blur', 'color', 'image'].indexOf(bg) : 0)
    const n = parseInt(p.bgColor.slice(1), 16)
    gl.uniform3f(this.u('uBgColor'), (n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255)
    const img = p.bgImage !== null ? this.images.get(p.bgImage) : null
    if (img) gl.uniform4f(this.u('uCover'), ...coverCrop(img.width, img.height, this.width, this.height))
  }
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
    this.uniforms(before); this.tile(all, all, -1)
  }

  /** Redraw at the photo's own size, tile by tile, from the full-resolution pixels. */
  async render(onProgress?: (f: number) => void): Promise<HTMLCanvasElement> {
    const gl = this.gl, W = this.width, H = this.height, src = ctx2d(this.full, true)
    const out = makeCanvas(W, H), og = ctx2d(out, true), tiles = tileRects(W, H, TILE), max = gl.getParameter(gl.MAX_TEXTURE_SIZE)
    const id = this.loadId, fb = gl.createFramebuffer(), target = gl.createTexture()
    gl.activeTexture(gl.TEXTURE15); gl.bindTexture(gl.TEXTURE_2D, target); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, TILE, TILE)
    try {
      for (let i = 0; i < tiles.length; i++) {
        const t = tiles[i], s = sourceRect(t, W, H, this.faceF, this.doc.brush)
        if (s.w > max || s.h > max) throw new Error('This edit is too large for this device to export.')
        this.setImage('uSrc', src.getImageData(s.x, s.y, s.w, s.h))
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0)
        gl.viewport(0, 0, t.w, t.h)
        this.uniforms(false); this.tile(t, s, 1)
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
    let c = await this.render(onProgress)
    if (type === 'image/jpeg') {
      // JPG has no transparency; put see-through photos on white instead of black.
      const flat = makeCanvas(c.width, c.height), g = ctx2d(flat)
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(c, 0, 0); c = flat
    }
    return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('The browser could not save a photo this large.'))), type, 0.95))
  }
}
