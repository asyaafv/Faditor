export interface Pt { x: number; y: number }

export const FACE_KEYS = ['faceWidth', 'jaw', 'chin', 'nose', 'eyes', 'lips', 'lipLength', 'smile', 'brows'] as const
export type FaceKey = (typeof FACE_KEYS)[number]
/** Slider values, -1..1, 0 = unchanged. */
export type FaceParams = Record<FaceKey, number>

export const NEUTRAL_SHAPE: FaceParams = { faceWidth: 0, jaw: 0, chin: 0, nose: 0, eyes: 0, lips: 0, lipLength: 0, smile: 0, brows: 0 }

export const MOVE_KEYS = ['eyeR', 'eyeL', 'browR', 'browL', 'nose', 'mouth'] as const
export type MoveKey = (typeof MOVE_KEYS)[number]
/** Where features are moved to, -1..1 each way along the face's own axes: x to picture right, y down. */
export type Moves = Record<MoveKey, Pt>
const HOME: Pt = { x: 0, y: 0 }
export const NO_MOVES: Moves = { eyeR: HOME, eyeL: HOME, browR: HOME, browL: HOME, nose: HOME, mouth: HOME }

/** Everything that belongs to one person in the photo. Amounts are 0..1 unless noted. */
export interface FaceEdit {
  shape: FaceParams
  move: Moves
  tuck: number // slims a double chin
  slim: number; waist: number; waistAt: number // body width and waist -1..1 (-1 = slimmer), and how low the waist sits
  smooth: number
  texture: number // how much fine skin detail stays
  // Eyes
  white: number; iris: number; define: number; under: number; irisTint: number; irisColor: string
  // Makeup
  foundation: number; baseColor: string // MATCH_SKIN or a colour
  shade: number // shade -1..1, relative to that colour
  teeth: number
  lips: number; gloss: number; lipColor: string
  blush: number; blushColor: string; contour: number; highlight: number
  shadow: number; shadowColor: string; liner: number; wing: number; linerColor: string; lashes: number
  brows: number; browColor: string
  // Hair
  hairTint: number; hairColor: string; sleek: number; flyaway: number; shine: number; volume: number // volume -1..1
}
/** Foundation in the person's own skin tone. */
export const MATCH_SKIN = 'match'
export const DEFAULT_FACE: FaceEdit = {
  shape: NEUTRAL_SHAPE, move: NO_MOVES, tuck: 0, slim: 0, waist: 0, waistAt: 0.5, smooth: 0, texture: 0.5,
  white: 0, iris: 0, define: 0, under: 0, irisTint: 0, irisColor: '#5b8fb5',
  foundation: 0, baseColor: MATCH_SKIN, shade: 0,
  teeth: 0,
  lips: 0, gloss: 0, lipColor: '#b8455a',
  blush: 0, blushColor: '#e8828f', contour: 0, highlight: 0,
  shadow: 0, shadowColor: '#a9705f', liner: 0, wing: 0, linerColor: '#1d1416', lashes: 0,
  brows: 0, browColor: '#4a3228',
  hairTint: 0, hairColor: '#8a4b2d', sleek: 0, flyaway: 0, shine: 0, volume: 0,
}
export const MAX_FACES = 6

export type BgMode = 'none' | 'blur' | 'color' | 'image'

/** Everything the sliders control. Plain and immutable, so undo is just keeping old copies. */
export interface Params {
  /** One entry per detected face, largest first. Missing entries mean "unchanged". */
  faces: readonly FaceEdit[]
  brightness: number // -1..1
  contrast: number
  warmth: number
  saturation: number
  bg: BgMode
  bgBlur: number // 0..1
  bgColor: string
  bgImage: number | null // id in the engine's image store
  feather: number // 0..1
}

export const DEFAULTS: Params = {
  faces: [],
  brightness: 0, contrast: 0, warmth: 0, saturation: 0,
  bg: 'none', bgBlur: 0.3, bgColor: '#f7d6e6', bgImage: null, feather: 0.35,
}

/**
 * A grid of displacements covering the rectangle x0,y0 to x1,y1 (all in image units, see below).
 * Output pixel p shows source pixel p + d(p). Outside the rectangle d = 0.
 *
 * Image units: x runs 0..1 across the image WIDTH and y uses the same scale (0..height/width),
 * so circles stay circles and one field works at preview and export size alike.
 */
export interface Field {
  w: number
  h: number
  x0: number
  y0: number
  x1: number
  y1: number
  /** Interleaved dx,dy, row by row. */
  data: Float32Array
}

/** Hand-painted corrections to the cutout: 128 = automatic, 255 = keep, 0 = background. */
export interface Fix { w: number; h: number; data: Uint8Array }

/** Change some settings for one person, or for everyone. Returns a new list. */
export function editFaces(faces: readonly FaceEdit[], count: number, who: number | 'all', change: (f: FaceEdit) => Partial<FaceEdit>): FaceEdit[] {
  return Array.from({ length: Math.max(1, count) }, (_, i) => {
    const f = faces[i] ?? DEFAULT_FACE
    return who === 'all' || who === i ? { ...f, ...change(f) } : f
  })
}
