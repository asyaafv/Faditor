import type { Parts } from '../history'
import { EMPTY_DOC, type Doc } from './engine'
import { DEFAULT_FACE, MAX_FACES, type FaceEdit } from './types'

/** Shared settings as one value that stays the same object for as long as nothing in it changes. */
let latest: Doc[] = [EMPTY_DOC]
const shared = (d: Doc): Doc => {
  const same = (a: Doc, b: Doc) => a.brush === b.brush && a.heals === b.heals && a.stillBg === b.stillBg && a.fix === b.fix && (Object.keys(a.params) as (keyof Doc['params'])[]).every((k) => k === 'faces' || a.params[k] === b.params[k])
  const hit = latest.find((x) => same(x, d))
  if (!hit) latest = [EMPTY_DOC, d, ...latest.slice(1, 3)]
  return hit ?? d
}
export const DOC_PARTS: Parts<Doc> = {
  split: (d) => [shared(d), ...Array.from({ length: MAX_FACES }, (_, i) => d.params.faces[i] ?? DEFAULT_FACE)],
  join: (p) => {
    const base = p[0] as Doc, all = p.slice(1) as FaceEdit[], n = all.findLastIndex((f) => f !== DEFAULT_FACE) + 1
    return n || base !== EMPTY_DOC ? { ...base, params: { ...base.params, faces: all.slice(0, n) } } : EMPTY_DOC
  },
}
