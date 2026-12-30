import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { EMPTY_DOC, Engine, type Doc } from './engine/engine'
import { pushDab, restoreDab, slimDab } from './engine/field'
import type { Stroke } from './engine/remove'
import { emptyFix, fixDab } from './engine/matte'
import { exportName } from './engine/tiles'
import { faceFrame } from './engine/face'
import { DEFAULT_FACE, MATCH_SKIN, FACE_KEYS, NO_MOVES, editFaces, type BgMode, type FaceEdit, type Field, type Fix, type MoveKey, type Params, type Pt } from './engine/types'
import { DOC_PARTS } from './engine/parts'
import { useHistory } from './history'
import { Gallery } from './Gallery'
import { keep } from './store'
import { Stage, type Brush, type Tag } from './Stage'

type Tab = 'shape' | 'push' | 'skin' | 'eyes' | 'makeup' | 'hair' | 'erase' | 'back' | 'colour'
const TABS: [Tab, string, string][] = [
  ['shape', 'Reshape', 'M12 3c4 0 6.5 3 6.5 7.5S15.5 21 12 21s-6.5-6-6.5-10.5S8 3 12 3zM9.5 10h.01M14.5 10h.01M10 15q2 1.5 4 0'],
  ['skin', 'Skin', 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16v4M17 18h4'],
  ['eyes', 'Eyes', 'M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6zM12 9.2a2.8 2.8 0 100 5.6 2.8 2.8 0 000-5.6z'],
  ['makeup', 'Makeup', 'M9 11V5.5L14 3v8M7.5 11h8v4h-8zM8.5 15h6v6h-6z'],
  ['hair', 'Hair', 'M5 20c-1-6-1-9 0-11 1.5-4 4-5.500 7-5.500s5.500 1.500 7 5.500c1 2 1 5 0 11M8.500 20c.5-3 .2-5-.5-7 3 0 5-1.500 6-4 .5 2 1.500 3 3 4-.8 2-1 4-.5 7'],
  ['push', 'Push', 'M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3'],
  ['erase', 'Remove', 'M4 15l9-9 7 7-6 6H8zM8.5 10.500l7 7M4 20h16'],
  ['back', 'Background', 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9h.01'],
  ['colour', 'Light', 'M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6L19 19M5 19l1.400-1.400M17.6 6.4L19 5'],
]
/** Tabs whose settings belong to one person. */
const PERSONAL: Tab[] = ['shape', 'skin', 'eyes', 'makeup', 'hair']
type Num = { [K in keyof FaceEdit]: FaceEdit[K] extends number ? K : never }[keyof FaceEdit]
type Col = { [K in keyof FaceEdit]: FaceEdit[K] extends string ? K : never }[keyof FaceEdit]
type Area = 'lips' | 'eyes' | 'cheeks' | 'brows' | 'base'
const AREAS: [Area, string][] = [['lips', 'Lips'], ['eyes', 'Eyes'], ['cheeks', 'Cheeks'], ['brows', 'Brows'], ['base', 'Base']]
const PALETTE: Record<Col, [string, string][]> = {
  lipColor: [['#c98579', 'Nude'], ['#c9697a', 'Rose'], ['#b8455a', 'Berry pink'], ['#c2283a', 'Red'], ['#8c2f45', 'Wine'], ['#d8695a', 'Coral'], ['#7a4238', 'Brown']],
  baseColor: [[MATCH_SKIN, 'Match my skin'], ['#f3d9c9', 'Porcelain'], ['#ecc8b0', 'Ivory'], ['#dfb394', 'Beige'], ['#d3a27c', 'Sand'], ['#c18b62', 'Honey'], ['#a9714b', 'Tan'], ['#8a5638', 'Caramel'], ['#683d28', 'Chestnut'], ['#472a1e', 'Espresso']],
  blushColor: [['#e8828f', 'Pink'], ['#e88f74', 'Peach'], ['#c8606f', 'Rose'], ['#b5585a', 'Brick'], ['#b073a0', 'Mauve']],
  shadowColor: [['#a9705f', 'Rose brown'], ['#8a5a44', 'Bronze'], ['#c79a7a', 'Champagne'], ['#7b5a86', 'Plum'], ['#5e6b88', 'Slate blue'], ['#5b6b52', 'Olive'], ['#4b4046', 'Smoky']],
  linerColor: [['#1d1416', 'Black'], ['#4b2f22', 'Brown'], ['#25305a', 'Navy'], ['#4a2448', 'Plum']],
  browColor: [['#2a1d18', 'Soft black'], ['#4a3228', 'Dark brown'], ['#6d4c38', 'Brown'], ['#93704f', 'Blonde'], ['#7a4630', 'Auburn']],
  irisColor: [['#5b8fb5', 'Blue'], ['#6f9a6a', 'Green'], ['#8b7a4a', 'Hazel'], ['#8c9aa6', 'Grey'], ['#8a5530', 'Amber'], ['#8a78b8', 'Violet']],
  hairColor: [['#1f1a1d', 'Black'], ['#4a2e22', 'Dark brown'], ['#8a4b2d', 'Chestnut'], ['#a83e22', 'Copper'], ['#b98a56', 'Honey'], ['#d8b077', 'Blonde'], ['#7a2036', 'Burgundy'], ['#d987ae', 'Pink'], ['#9b83cf', 'Lavender'], ['#3f6fa8', 'Blue']],
}
const FACE_LABEL = { faceWidth: ['Face width', 'Slimmer', 'Wider'], jaw: ['Jaw', 'Softer', 'Stronger'], chin: ['Chin', 'Shorter', 'Longer'], nose: ['Nose', 'Narrower', 'Wider'], eyes: ['Eyes', 'Smaller', 'Bigger'], lips: ['Lips', 'Thinner', 'Fuller'], lipLength: ['Lip length', 'Shorter', 'Longer'], smile: ['Smile', 'Less', 'More'], brows: ['Eyebrows', 'Thinner', 'Thicker'] } as const
type Part = 'eyes' | 'brows' | 'nose' | 'mouth'
const PARTS: [Part, string][] = [['eyes', 'Eyes'], ['brows', 'Brows'], ['nose', 'Nose'], ['mouth', 'Lips']]
type Side = 'both' | 'left' | 'right'
/** The person's right eye is on the left of the picture. */
const PAIR: Partial<Record<Part, [MoveKey, MoveKey]>> = { eyes: ['eyeR', 'eyeL'], brows: ['browR', 'browL'] }
const SWATCHES = ['#f7d6e6', '#ddd2f7', '#fff6ec', '#d4e8f5', '#ffffff', '#2b2333']

const Icon = ({ d }: { d: string }) => <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>

function Slider({ label, value, min = -100, max = 100, ends, disabled, onChange, onSettle, neutral = 0 }: { label: string; value: number; min?: number; max?: number; ends?: readonly [string, string]; disabled?: boolean; neutral?: number; onChange(v: number): void; onSettle(): void }) {
  const at = (v: number) => ((v - min) / (max - min)) * 100, a = Math.min(at(value), at(neutral)), b = Math.max(at(value), at(neutral))
  return (
    <label className={`slider${disabled ? ' off' : ''}`}>
      <span className="row"><span>{label}</span><output>{value > 0 && min < 0 ? '+' : ''}{value}</output></span>
      <input type="range" aria-label={label} min={min} max={max} value={value} disabled={disabled} style={{ '--a': `${a}%`, '--b': `${b}%` } as React.CSSProperties}
        onChange={(e) => onChange(+e.target.value)} onPointerUp={onSettle} onKeyUp={onSettle} onBlur={onSettle} onDoubleClick={() => { onSettle(); onChange(neutral); onSettle() }} />
      {ends && <span className="row ends"><span>{ends[0]}</span><span>{ends[1]}</span></span>}
    </label>
  )
}
const Choice = <T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange(v: T): void; label: string }) => (
  <div className="choice" role="group" aria-label={label}>{options.map(([v, l]) => <button key={v} aria-pressed={v === value} onClick={() => onChange(v)}>{l}</button>)}</div>
)

/** Colour choices plus how much of it. Picking a colour while it is off turns it on. */
const Swatches = ({ label, value, options, on, own, disabled, onChange, onSettle }: { label: string; value: string; on: boolean; own?: string; options: [string, string][]; disabled?: boolean; onChange(v: string, dragging: boolean): void; onSettle(): void }) => (
  <div className="swatches" role="group" aria-label={label}>
    {options.map(([c, n]) => <button key={c} title={n} className={c === MATCH_SKIN ? 'own' : undefined} aria-label={`${label}: ${n}`} aria-pressed={on && value === c} disabled={disabled} style={{ background: c === MATCH_SKIN ? own : c }} onClick={() => onChange(c, false)}>{c === MATCH_SKIN && 'Mine'}</button>)}
    <label className="custom" title="Your own colour"><input type="color" aria-label={`${label}: your own colour`} value={value === MATCH_SKIN ? own : value} disabled={disabled} onChange={(e) => onChange(e.target.value, true)} onBlur={onSettle} /></label>
  </div>
)

export function App() {
  const canvas = useRef<HTMLCanvasElement>(null), engine = useRef<Engine | null>(null), file = useRef<HTMLInputElement>(null), bgFile = useRef<HTMLInputElement>(null)
  const [photo, setPhoto] = useState<{ name: string; w: number; h: number; png: boolean } | null>(null)
  const [found, setFound] = useState<'looking' | 'done' | 'failed'>('looking')
  const [tab, setTab] = useState<Tab>('shape')
  const [push, setPush] = useState({ mode: 'push' as 'push' | 'slim' | 'restore', size: 30, strength: 50 })
  const [skinMode, setSkinMode] = useState<'smooth' | 'heal'>('smooth')
  const [healSize, setHealSize] = useState(20)
  const [area, setArea] = useState<Area>('lips')
  const [shapeMode, setShapeMode] = useState<'size' | 'move' | 'body'>('size')
  const [part, setPart] = useState<Part>('eyes')
  const [side, setSide] = useState<Side>('both')
  const [who, setWho] = useState<number | 'all'>(0)
  const [thumbs, setThumbs] = useState<string[]>([])
  const [edge, setEdge] = useState<{ mode: 'off' | 'keep' | 'remove'; size: number }>({ mode: 'off', size: 30 })
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [ready, setReady] = useState<File | null>(null)
  const [marks, setMarks] = useState<Stroke[]>([])
  const [eraser, setEraser] = useState(25)
  const [gallery, setGallery] = useState(false)
  const [offline, setOffline] = useState(false)
  const [before, setBefore] = useState(false)
  const [drag, setDrag] = useState(false)
  const frame = useRef(0), pending = useRef<Doc | null>(null), live = useRef(false), imgId = useRef(0)

  // At most one redraw per screen refresh, however fast the sliders fire.
  const show = useCallback((d: Doc) => {
    pending.current = d
    frame.current ||= requestAnimationFrame(() => { frame.current = 0; if (pending.current) engine.current?.setDoc(pending.current, live.current); pending.current = null })
  }, [])
  const flush = useCallback(() => { if (pending.current) { engine.current?.setDoc(pending.current); pending.current = null } }, [])
  const { h, run } = useHistory<Doc>(EMPTY_DOC, DOC_PARTS, show)
  const doc = h.now, P = doc.params
  const settle = useCallback(() => h.settle(), [h])
  const set = (p: Partial<Params>, key: string | null = null) => run((x) => x.set({ ...x.now, params: { ...x.now.params, ...p } }, key))

  useEffect(() => {
    try { engine.current = new Engine(canvas.current!) } catch (e) { setNote((e as Error).message) }
    if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).petal = engine.current
  }, [])

  useEffect(() => { if (import.meta.env.PROD) void navigator.serviceWorker?.ready.then(() => setOffline(true)) }, [])

  const open = useCallback(async (f: File | undefined | null) => {
    if (!f || !engine.current) return
    if (!/^image\/(jpeg|png)$/.test(f.type)) return setNote('Please choose a JPG or PNG photo.')
    setNote(null); setReady(null); setBusy('Opening photo…')
    try {
      await engine.current.load(f)
    } catch (e) {
      setBusy(null)
      return setNote(/too large/.test((e as Error).message) ? (e as Error).message : 'That file could not be opened as a photo.')
    }
    pending.current = null
    run((x) => x.reset(EMPTY_DOC)); setMarks([])
    setPhoto({ name: f.name, w: engine.current.width, h: engine.current.height, png: f.type === 'image/png' })
    setFound('looking'); setWho(0); setThumbs([]); setEdge((v) => ({ ...v, mode: 'off' })); setBusy('Finding people in your photo…')
    await new Promise((r) => setTimeout(r, 50)) // let the photo appear before the models take the main thread
    try {
      await engine.current.analyse()
      setFound('done')
      const n = engine.current.faces.length
      if (n > 1) { setThumbs(engine.current.faces.map((_, i) => engine.current!.thumbnail(i))); const tip = `Found ${n} people. Tap a face to choose who to edit.`; setNote(tip); setTimeout(() => setNote((v) => (v === tip ? null : v)), 6000) }
    } catch (e) { console.error(e); setFound('failed'); setNote('The face and background tools could not start. Push, heal and light still work.') }
    const { original: o, width, height } = engine.current
    if (width < o.w) setNote(`This device cannot edit ${o.w} × ${o.h}, so the photo was made smaller: ${width} × ${height}.`)
    setBusy(null)
  }, [run])

  const undo = useCallback(() => run((x) => x.undo(who)), [run, who]), redo = useCallback(() => run((x) => x.redo(who)), [run, who])
  useEffect(() => { flush(); engine.current?.draw(before) }, [before, flush])
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      const k = e.key.toLowerCase()
      if (k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo() } else if (k === 'y') { e.preventDefault(); redo() }
    }
    const paste = (e: ClipboardEvent) => void open(e.clipboardData?.files[0])
    const leave = (e: BeforeUnloadEvent) => { if (h.past.length) e.preventDefault() }
    addEventListener('keydown', down); addEventListener('paste', paste); addEventListener('beforeunload', leave)
    return () => { removeEventListener('keydown', down); removeEventListener('paste', paste); removeEventListener('beforeunload', leave) }
  }, [undo, redo, open, h])

  const download = (f: File) => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(f); a.download = f.name; a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 60000)
    setReady(null); setNote(`Downloaded ${f.name}.`)
  }
  const share = async (f: File) => {
    try { await navigator.share({ files: [f] }); setReady(null) }
    catch (e) { if ((e as Error).name !== 'AbortError') setNote('Sharing did not work. Use Download instead.') } // closing the share sheet is fine
  }
  const canShare = (f: File) => matchMedia('(pointer: coarse)').matches && !!navigator.canShare?.({ files: [f] })
  const save = async (type: 'image/jpeg' | 'image/png') => {
    setSaving(false); setBusy('Saving at full size…'); setNote(null); setReady(null)
    try {
      flush()
      const blob = await engine.current!.export(type, (f) => setBusy(`Saving at full size… ${Math.round(f * 100)}%`))
      const f = new File([blob], exportName(photo!.name, type), { type })
      try {
        const c = canvas.current!, t = document.createElement('canvas'), z = 360 / Math.min(c.width, c.height)
        t.width = Math.round(c.width * z); t.height = Math.round(c.height * z); t.getContext('2d')!.drawImage(c, 0, 0, t.width, t.height)
        await keep(f, photo!.w, photo!.h, await new Promise<Blob>((ok, no) => t.toBlob((b) => (b ? ok(b) : no(new Error('thumbnail'))), 'image/jpeg', 0.85)))
      } catch (e) { console.warn('Not added to the gallery:', e) } // full or blocked storage must not stop the save itself
      // On a phone the share sheet is the way into the photo library, and it only opens from a fresh tap.
      if (canShare(f)) setReady(f)
      else download(f)
    } catch (e) { setNote((e as Error).message) }
    setBusy(null)
  }
  const pickBg = async (f: File | undefined) => {
    if (!f) return
    try {
      let img = await createImageBitmap(f)
      const k = 4096 / Math.max(img.width, img.height)
      if (k < 1) img = await createImageBitmap(img, { resizeWidth: Math.round(img.width * k), resizeHeight: Math.round(img.height * k), resizeQuality: 'high' })
      const id = ++imgId.current
      engine.current!.addImage(id, img); set({ bg: 'image', bgImage: id })
    } catch { setNote('That background picture could not be opened.') }
  }

  const work = useRef<{ base: Doc; field: Field } | null>(null)
  const brush = useMemo<Brush | null>(() => {
    if (!photo || busy) return null
    if (tab === 'push') {
      const base = 0.015 + (push.size / 100) ** 1.5 * 0.3, k = push.strength / 100
      const dab = (p: Pt, from: Pt, radius: number) => {
        const w = work.current
        if (!w) return
        if (push.mode === 'push') pushDab(w.field, { x: from.x, y: from.y, dx: p.x - from.x, dy: p.y - from.y, radius, strength: k })
        else if (push.mode === 'slim') slimDab(w.field, p.x, p.y, radius, k * (p === from ? 1 : Math.min(1, Math.hypot(p.x - from.x, p.y - from.y) / (radius * 0.35))))
        else restoreDab(w.field, p.x, p.y, radius, 0.08 + k * 0.35)
        show({ ...w.base, brush: { ...w.field } }) // a new object marks the texture as changed
      }
      return {
        radius: base, min: 0.006,
        start: (p, r) => { const b = h.now.brush ?? engine.current!.newBrushField(); work.current = { base: h.now, field: { ...b, data: b.data.slice() } }; if (push.mode !== 'push') dab(p, p, r) },
        move: dab,
        end: () => { const w = work.current; work.current = null; if (w) run((x) => x.set({ ...w.base, brush: w.field })) },
        cancel: () => { const w = work.current; work.current = null; if (w) show(w.base) },
      }
    }
    if (tab === 'skin' && skinMode === 'heal') {
      const base = 0.004 + (healSize / 100) ** 1.4 * 0.06
      let last: Pt | null = null, any = false
      const spot = (p: Pt, radius: number) => {
        last = p; flush()
        const r = engine.current!.heal(p, radius)
        if (r) { any = true; run((x) => x.set({ ...x.now, heals: [...x.now.heals, r] }, 'heal')); flush() } else setNote('No clean skin nearby to copy from. Try a smaller size.')
      }
      return {
        radius: base, min: 0.0015, start: (p, r) => { any = false; h.settle(); spot(p, r) },
        move: (p, _, r) => { if (last && Math.hypot(p.x - last.x, p.y - last.y) > r * 0.9) spot(p, r) },
        end: () => h.settle(),
        cancel: () => { h.settle(); if (any) run((x) => x.drop()) },
      }
    }
    if (tab === 'erase') return {
      radius: 0.004 + (eraser / 100) ** 1.5 * 0.15, min: 0.002,
      start: (p, r) => setMarks((m) => [...m, { pts: [p], r }]),
      move: (p) => setMarks((m) => [...m.slice(0, -1), { ...m[m.length - 1], pts: [...m[m.length - 1].pts, p] }]),
      end: () => {}, cancel: () => setMarks((m) => m.slice(0, -1)),
    }
    if (tab === 'back' && edge.mode !== 'off') {
      const base = 0.006 + (edge.size / 100) ** 1.5 * 0.2
      let job: { base: Doc; fix: Fix } | null = null
      const dab = (p: Pt, from: Pt, r: number) => {
        if (!job) return
        // Fill in between pointer positions, so quick strokes leave no gaps.
        const n = Math.max(1, Math.ceil(Math.hypot(p.x - from.x, p.y - from.y) / (r * 0.4)))
        for (let i = 1; i <= n; i++) fixDab(job.fix, engine.current!.toSource({ x: from.x + ((p.x - from.x) * i) / n, y: from.y + ((p.y - from.y) * i) / n }), r, edge.mode === 'keep')
        show({ ...job.base, fix: { ...job.fix } })
      }
      const stop = (keep: boolean) => { const j = job; job = null; live.current = false; if (j) { if (keep) run((x) => x.set({ ...j.base, fix: j.fix })); else show(j.base) } }
      return {
        radius: base, min: 0.002,
        start: (p, r) => { const { w, h: hh } = engine.current!.workSize, f = h.now.fix ?? emptyFix(w, hh); live.current = true; job = { base: h.now, fix: { ...f, data: f.data.slice() } }; dab(p, p, r) },
        move: dab, end: () => stop(true), cancel: () => stop(false),
      }
    }
    return null
  }, [photo, busy, tab, push, skinMode, healSize, edge, eraser, h, run, show, flush])
  const erase = async () => {
    flush(); setBusy('Removing…'); setNote(null)
    await new Promise((r) => setTimeout(r, 50)) // show the message before the work starts
    try {
      const r = engine.current!.erase(marks)
      if (r) run((x) => x.set({ ...x.now, heals: [...x.now.heals, r] })); else setNote('There is not enough around it to fill the gap. Mark a smaller area.')
      setMarks([])
    } catch (e) { console.error(e); setNote('That could not be removed. Try a smaller area.') }
    setBusy(null)
  }
  const fixing = tab === 'back' && edge.mode !== 'off' && P.bg !== 'none'
  useEffect(() => { if (engine.current && engine.current.showCut !== fixing) { engine.current.showCut = fixing; flush(); engine.current.draw() } }, [fixing, flush])

  const faces = engine.current?.faces ?? [], noFace = found !== 'done' || !faces.length, noPerson = found !== 'done' || !engine.current?.hasPerson
  const pct = (v: number) => Math.round(v * 100)
  const sl = (label: string, key: keyof Params, min = -100, disabled = false, neutral = 0) => (
    <Slider label={label} value={pct(P[key] as number)} min={min} disabled={disabled} neutral={neutral} onChange={(v) => set({ [key]: v / 100 }, key)} onSettle={settle} />
  )
  // ---- Settings that belong to a person
  const mine = P.faces[who === 'all' ? 0 : who] ?? DEFAULT_FACE
  const setFace = (change: (f: FaceEdit) => Partial<FaceEdit>, key: string | null = null) => run((x) => x.set({ ...x.now, params: { ...x.now.params, faces: editFaces(x.now.params.faces, faces.length, who, change) } }, key && `${who}:${key}`))
  const fs = (label: string, key: Num, o: { min?: number; ends?: [string, string]; off?: boolean; neutral?: number } = {}) => (
    <Slider key={key} label={label} value={pct(mine[key])} min={o.min ?? 0} ends={o.ends} neutral={o.neutral ?? 0} disabled={noFace || o.off} onChange={(v) => setFace(() => ({ [key]: v / 100 }), key)} onSettle={settle} />
  )
  const colour = (label: string, key: Col, amount: Num) => (
    <Swatches label={label} value={mine[key]} on={mine[amount] > 0} own={key === 'baseColor' && !noFace ? engine.current?.skinTone(who === 'all' ? 0 : who) : undefined} options={PALETTE[key]} disabled={noFace} onSettle={settle}
      onChange={(c, dragging) => setFace((f) => ({ [key]: c, ...(f[amount] > 0 ? {} : { [amount]: 0.6 }) }), dragging ? key : null)} />
  )
  const picker = faces.length > 1 && PERSONAL.includes(tab) && !(tab === 'skin' && skinMode === 'heal') && (
    <div className="people" role="group" aria-label="Who to edit">
      {thumbs.map((t, i) => <button key={i} aria-label={`Person ${i + 1}`} aria-pressed={who === i} onClick={() => setWho(i)}><img src={t} alt="" /><b>{i + 1}</b></button>)}
      <button className="all" aria-pressed={who === 'all'} onClick={() => setWho('all')}>Everyone</button>
    </div>
  )
  const tags: Tag[] = !before && !busy && faces.length > 1 && PERSONAL.includes(tab) && !brush ? faces.map((f, i) => { const F = faceFrame(f); return { x: f[10].x - F.uy.x * F.width * 0.55, y: f[10].y - F.uy.y * F.width * 0.55, label: String(i + 1), on: who === i || who === 'all', pick: () => setWho(i) } }) : []
  const onTap = (p: Pt) => { if (faces.length > 1 && PERSONAL.includes(tab)) { const i = engine.current!.faceAt(p); if (i !== null) setWho(i) } }
  const pair = PAIR[part], moving: MoveKey[] = !pair ? [part as MoveKey] : side === 'both' ? pair : [pair[side === 'left' ? 0 : 1]]
  const shift = (label: string, axis: 'x' | 'y', sign: 1 | -1, ends: [string, string]) => (
    <Slider label={label} ends={ends} disabled={noFace} value={pct(mine.move[moving[0]][axis] * sign) || 0} onSettle={settle}
      onChange={(v) => setFace((f) => ({ move: { ...f.move, ...Object.fromEntries(moving.map((k) => [k, { ...f.move[k], [axis]: (v / 100) * sign }])) } }), `${moving}${axis}`)} />
  )
  const missing = (what: string): ReactNode => found === 'looking' ? <p className="hint">Looking at your photo…</p> : <p className="hint">{what}</p>

  const panel: Record<Tab, ReactNode> = {
    shape: <>
      {noFace && missing('No face found. A clear, front-facing photo works best. You can still use Push.')}
      <Choice<'size' | 'move' | 'body'> label="Reshape mode" value={shapeMode} options={[['size', 'Face shape'], ['move', 'Move features'], ['body', 'Body']]} onChange={setShapeMode} />
      {shapeMode === 'move' ? <>
        <Choice<Part> label="Feature to move" value={part} options={PARTS} onChange={setPart} />
        {pair && <Choice<Side> label="Which side" value={side} options={[['both', 'Both'], ['left', 'Left one'], ['right', 'Right one']]} onChange={setSide} />}
        <div className="grid moving">{shift('Up and down', 'y', -1, ['Down', 'Up'])}{shift('Left and right', 'x', 1, ['Left', 'Right'])}</div>
        {pair && <p className="hint">Left and right as you see them in the photo.</p>}
        <button className="soft" disabled={mine.move === NO_MOVES} onClick={() => setFace(() => ({ move: NO_MOVES }))}>Put features back</button>
      </> : shapeMode === 'body' ? <>
        <div className="grid">{fs('Body width', 'slim', { min: -100, ends: ['Slimmer', 'Wider'] })}{fs('Waist', 'waist', { min: -100, ends: ['Slimmer', 'Wider'] })}{fs('Waist height', 'waistAt', { ends: ['Higher', 'Lower'], neutral: 50, off: !mine.waist })}</div>
        <p className="hint">Works from the shoulders down. For just an arm or leg, use Push, then Slim.</p>
      </> : <div className="grid">{FACE_KEYS.map((k) => {
        const [label, a, b] = FACE_LABEL[k]
        return <Slider key={k} label={label} ends={[a, b]} disabled={noFace} value={pct(mine.shape[k])} onChange={(v) => setFace((f) => ({ shape: { ...f.shape, [k]: v / 100 } }), k)} onSettle={settle} />
      })}{fs('Slim double chin', 'tuck')}</div>}
    </>,
    push: <>
      <Choice<'push' | 'slim' | 'restore'> label="Push mode" value={push.mode} options={[['push', 'Push'], ['slim', 'Slim'], ['restore', 'Restore']]} onChange={(mode) => setPush({ ...push, mode })} />
      <p className="hint">{push.mode === 'push' ? 'Drag from an edge to move it. Small, slow strokes look best.' : push.mode === 'slim' ? 'Paint along the middle of an arm, leg or waist to slim it. Make the circle a bit wider than it.' : 'Brush over an area to undo pushing and slimming there.'}</p>
      <div className="grid">
        <Slider label="Brush size" min={1} neutral={1} value={push.size} onChange={(size) => setPush({ ...push, size })} onSettle={settle} />
        <Slider label="Strength" min={5} neutral={5} value={push.strength} onChange={(strength) => setPush({ ...push, strength })} onSettle={settle} />
      </div>
      <label className="check"><input type="checkbox" checked={doc.stillBg && !noPerson} disabled={noPerson} onChange={(e) => run((x) => x.set({ ...x.now, stillBg: e.target.checked }))} /> Keep the background still</label>
    </>,
    skin: <>
      <Choice<'smooth' | 'heal'> label="Skin tool" value={skinMode} options={[['smooth', 'Smooth'], ['heal', 'Spot heal']]} onChange={setSkinMode} />
      {skinMode === 'smooth' ? <>
        {noPerson && missing('No skin found in this photo.')}
        <div className="grid">{(['smooth', 'texture'] as const).map((k) => <Slider key={k} label={k === 'smooth' ? 'Smoothing' : 'Keep texture'} min={0} value={pct(mine[k])} disabled={noPerson} onChange={(v) => setFace(() => ({ [k]: v / 100 }), k)} onSettle={settle} />)}</div>
      </> : <>
        <p className="hint">Tap a spot. Make the circle a little bigger than the spot.</p>
        <div className="grid"><Slider label="Spot size" min={1} neutral={1} value={healSize} onChange={setHealSize} onSettle={settle} /></div>
      </>}
    </>,
    eyes: <>
      {noFace && missing('No face found, so the eye tools are off.')}
      <div className="grid">{fs('Brighten eyes', 'iris')}{fs('Whiten', 'white')}{fs('Definition', 'define')}{fs('Under-eye circles', 'under')}{fs('Eye colour', 'irisTint')}</div>
      {colour('Eye colour', 'irisColor', 'irisTint')}
    </>,
    makeup: <>
      {noFace && missing('No face found, so makeup is off.')}
      <Choice<Area> label="Makeup area" value={area} options={AREAS} onChange={setArea} />
      {area === 'lips' && <>{colour('Lipstick', 'lipColor', 'lips')}<div className="grid">{fs('Lipstick', 'lips')}{fs('Gloss', 'gloss')}{fs('Whiten teeth', 'teeth')}</div></>}
      {area === 'eyes' && <>
        {colour('Eyeshadow', 'shadowColor', 'shadow')}<div className="grid">{fs('Eyeshadow', 'shadow')}{fs('Mascara', 'lashes')}</div>
        {colour('Eyeliner', 'linerColor', 'liner')}<div className="grid">{fs('Eyeliner', 'liner')}{fs('Wing', 'wing', { off: !mine.liner })}</div>
      </>}
      {area === 'cheeks' && <>{colour('Blush', 'blushColor', 'blush')}<div className="grid">{fs('Blush', 'blush')}{fs('Contour', 'contour')}{fs('Highlighter', 'highlight')}</div></>}
      {area === 'brows' && <>{colour('Brows', 'browColor', 'brows')}<div className="grid">{fs('Brows', 'brows')}</div></>}
      {area === 'base' && <>{colour('Foundation', 'baseColor', 'foundation')}<p className="hint">Mine matches your own skin. Shades close to it look most natural.</p><div className="grid">{fs('Foundation', 'foundation')}{fs('Shade', 'shade', { min: -100, ends: ['Deeper', 'Lighter'], off: !mine.foundation })}</div></>}
    </>,
    hair: <>
      {noFace && missing('No face found, so the hair tools are off.')}
      {colour('Hair colour', 'hairColor', 'hairTint')}
      <div className="grid">{fs('Colour', 'hairTint')}{fs('Shine', 'shine')}{fs('Smooth frizz', 'sleek')}{fs('Tidy flyaways', 'flyaway')}{fs('Volume', 'volume', { min: -100, ends: ['Flatter', 'Fuller'] })}</div>
    </>,
    erase: <>
      <p className="hint">Paint over what should go, or draw a loop around it. Cover all of it, shadow too, then press Remove it.</p>
      <div className="grid"><Slider label="Brush size" min={1} neutral={1} value={eraser} onChange={setEraser} onSettle={settle} /></div>
      <div className="acts"><button className="main" disabled={!marks.length || !!busy} onClick={() => void erase()}>Remove it</button><button className="soft" disabled={!marks.length || !!busy} onClick={() => setMarks([])}>Clear marks</button></div>
    </>,
    back: noPerson ? missing('No person found, so the background cannot be separated.') : <>
      <Choice<BgMode> label="Background" value={P.bg} options={[['none', 'Original'], ['blur', 'Blur'], ['color', 'Colour'], ['image', 'Picture']]} onChange={(bg) => { if (bg === 'image' && P.bgImage === null) bgFile.current!.click(); else set({ bg }) }} />
      {P.bg === 'color' && <div className="swatches">
        {SWATCHES.map((c) => <button key={c} aria-label={`Colour ${c}`} aria-pressed={P.bgColor === c} style={{ background: c }} onClick={() => set({ bgColor: c })} />)}
        <label className="custom">Custom<input type="color" value={P.bgColor} onChange={(e) => set({ bgColor: e.target.value }, 'bgColor')} onBlur={settle} /></label>
      </div>}
      {P.bg === 'image' && <button className="soft" onClick={() => bgFile.current!.click()}>Choose another picture</button>}
      {P.bg !== 'none' && <div className="grid">{P.bg === 'blur' && sl('Blur', 'bgBlur', 0)}{sl('Edge softness', 'feather', 0)}</div>}
      {P.bg !== 'none' && <>
        <b className="sub">Fix the edges</b>
        <Choice<'off' | 'keep' | 'remove'> label="Fix the edges" value={edge.mode} options={[['off', 'Off'], ['keep', 'Keep'], ['remove', 'Remove']]} onChange={(mode) => setEdge({ ...edge, mode })} />
        {edge.mode !== 'off' && <>
          <p className="hint">{edge.mode === 'keep' ? 'Paint over anything that should stay sharp.' : 'Paint over anything that belongs to the background.'} Pink marks the background.</p>
          <div className="grid"><Slider label="Brush size" min={1} neutral={1} value={edge.size} onChange={(size) => setEdge({ ...edge, size })} onSettle={settle} /></div>
        </>}
      </>}
    </>,
    colour: <div className="grid">{sl('Brightness', 'brightness')}{sl('Contrast', 'contrast')}{sl('Warmth', 'warmth')}{sl('Saturation', 'saturation')}</div>,
  }
  const hold = { onPointerDown: () => setBefore(true), onPointerUp: () => setBefore(false), onPointerLeave: () => setBefore(false), onPointerCancel: () => setBefore(false), onKeyDown: (e: React.KeyboardEvent) => { if (e.key === ' ' || e.key === 'Enter') setBefore(true) }, onKeyUp: () => setBefore(false), onBlur: () => setBefore(false), onContextMenu: (e: React.MouseEvent) => e.preventDefault() }

  return (
    <div className={`app${photo ? '' : ' empty'}`} onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={(e) => { if (!e.relatedTarget) setDrag(false) }} onDrop={(e) => { e.preventDefault(); setDrag(false); void open(e.dataTransfer.files[0]) }}>
      <input ref={file} type="file" hidden accept="image/jpeg,image/png" data-testid="photo" onChange={(e) => { void open(e.target.files?.[0]); e.target.value = '' }} />
      <input ref={bgFile} type="file" hidden accept="image/*" data-testid="background" onChange={(e) => { void pickBg(e.target.files?.[0]); e.target.value = '' }} />
      <header>
        <h1><img src="./icon.svg" alt="" width="26" height="26" /><span>Petal</span></h1>
        {photo && <>
          <div className="tools">
            <button className="icon" aria-label="Undo" title="Undo" disabled={!h.canUndo(who) || !!busy} onClick={undo}><Icon d="M8 5L4 9l4 4M4 9h10a5 5 0 010 10h-3" /></button>
            <button className="icon" aria-label="Redo" title="Redo" disabled={!h.canRedo(who) || !!busy} onClick={redo}><Icon d="M16 5l4 4-4 4M20 9H10a5 5 0 000 10h3" /></button>
            <button className="text" disabled={doc === EMPTY_DOC || !!busy} onClick={() => run((x) => x.set(EMPTY_DOC, null, true))}>Reset</button>
          </div>
          <div className="tools">
            <button className="icon" aria-label="Your gallery" title="Your gallery" disabled={!!busy} onClick={() => setGallery(true)}><Icon d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" /></button>
            <button className="icon" aria-label="Open another photo" title="Open another photo" disabled={!!busy} onClick={() => file.current!.click()}><Icon d="M4 7h5l2 2h9v10H4zM12 12v4M10 14h4" /></button>
            <div className="menu" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setSaving(false) }}>
              <button className="main" disabled={!!busy} aria-expanded={saving} onClick={() => setSaving((v) => !v)}>Save</button>
              {saving && <div className="pop">
                <button onClick={() => void save('image/jpeg')}><b>JPG</b> best for posting</button>
                <button onClick={() => void save('image/png')}><b>PNG</b> no quality loss</button>
                <small>{photo.w} × {photo.h}, full size. Location data is removed.</small>
              </div>}
            </div>
          </div>
        </>}
      </header>
      <main>
        <Stage canvas={canvas} size={photo} brush={brush} label={before ? 'Original photo' : 'Edited photo'} tags={tags} marks={tab === 'erase' && !before ? marks : []} onTap={onTap} />
        {!photo && <div className="welcome">
          <img src="./icon.svg" alt="" width="76" height="76" />
          <h2>Edit a photo</h2>
          <p>Reshape, retouch, makeup, hair and backgrounds.</p>
          <button className="main big" disabled={!!busy} onClick={() => file.current!.click()}>Choose a photo</button>
          <button className="soft" disabled={!!busy} onClick={() => setGallery(true)}>Your gallery</button>
          <small>JPG or PNG. Your photo stays on this device.{offline && ' Ready to use offline.'}</small>
        </div>}
        {photo && <button className="compare" disabled={!!busy} aria-pressed={before} {...hold}>{before ? 'Before' : 'Hold for before'}</button>}
        <div className="toast" role="status">{busy ? <span><i />{busy}</span> : note ? <span>{note}<button aria-label="Dismiss" onClick={() => setNote(null)}>×</button></span>
          : ready && <span className="ready">Photo ready<button className="act" onClick={() => void share(ready)}>Save or share</button><button className="act" onClick={() => download(ready)}>Download</button><button aria-label="Dismiss" onClick={() => setReady(null)}>×</button></span>}</div>
        {gallery && <Gallery onClose={() => setGallery(false)} onEdit={(f) => void open(f)} onDownload={download} onShare={canShare(new File([''], 'a.jpg', { type: 'image/jpeg' })) ? (f) => void share(f) : null} />}
        {drag && <div className="drop">Drop your photo</div>}
      </main>
      {photo && <aside>
        <nav role="tablist" aria-label="Tools">{TABS.map(([t, l, d]) => <button key={t} role="tab" aria-selected={tab === t} onClick={(e) => { setTab(t); e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'center' }) }}><Icon d={d} /><span>{l}</span></button>)}</nav>
        <section role="tabpanel" aria-label={TABS.find((t) => t[0] === tab)![1]}>{picker}{panel[tab]}</section>
      </aside>}
    </div>
  )
}
