export interface Pt { x: number; y: number }

export const FACE_KEYS = ['faceWidth', 'jaw', 'chin', 'nose', 'eyes', 'lips'] as const
export type FaceKey = (typeof FACE_KEYS)[number]
/** Slider values, -1..1, 0 = unchanged. */
export type FaceParams = Record<FaceKey, number>

export type BgMode = 'none' | 'blur' | 'color' | 'image'

/** Everything the sliders control. Plain and immutable, so undo is just keeping old copies. */
export interface Params {
  face: FaceParams
  smooth: number // 0..1
  texture: number // 0..1, how much fine skin detail stays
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
  face: { faceWidth: 0, jaw: 0, chin: 0, nose: 0, eyes: 0, lips: 0 },
  smooth: 0, texture: 0.5,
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
