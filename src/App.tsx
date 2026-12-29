import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { EMPTY_DOC, Engine, type Doc } from './engine/engine'
import { pushDab, restoreDab } from './engine/field'
import { exportName } from './engine/tiles'
import { FACE_KEYS, type BgMode, type Field, type Params } from './engine/types'
import { useHistory } from './history'
import { Stage, type Brush } from './Stage'

type Tab = 'shape' | 'push' | 'skin' | 'back' | 'colour'
const TABS: [Tab, string, string][] = [
  ['shape', 'Reshape', 'M12 3c4 0 6.5 3 6.5 7.5S15.5 21 12 21s-6.5-6-6.5-10.5S8 3 12 3zM9.5 10h.01M14.5 10h.01M10 15q2 1.5 4 0'],
  ['push', 'Push', 'M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3'],
  ['skin', 'Skin', 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16v4M17 18h4'],
  ['back', 'Background', 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9h.01'],
  ['colour', 'Light', 'M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6L19 19M5 19l1.4-1.4M17.6 6.4L19 5'],
]
const FACE_LABEL = { faceWidth: ['Face width', 'Slimmer', 'Wider'], jaw: ['Jaw', 'Softer', 'Stronger'], chin: ['Chin', 'Shorter', 'Longer'], nose: ['Nose', 'Narrower', 'Wider'], eyes: ['Eyes', 'Smaller', 'Bigger'], lips: ['Lips', 'Thinner', 'Fuller'] } as const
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

export function App() {
  const canvas = useRef<HTMLCanvasElement>(null), engine = useRef<Engine | null>(null), file = useRef<HTMLInputElement>(null), bgFile = useRef<HTMLInputElement>(null)
  const [photo, setPhoto] = useState<{ name: string; w: number; h: number; png: boolean } | null>(null)
  const [found, setFound] = useState<'looking' | 'done' | 'failed'>('looking')
  const [tab, setTab] = useState<Tab>('shape')
  const [push, setPush] = useState({ mode: 'push' as 'push' | 'restore', size: 30, strength: 50 })
  const [skinMode, setSkinMode] = useState<'smooth' | 'heal'>('smooth')
  const [healSize, setHealSize] = useState(20)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [before, setBefore] = useState(false)
  const [drag, setDrag] = useState(false)
  const frame = useRef(0), pending = useRef<Doc | null>(null), imgId = useRef(0)

  // At most one redraw per screen refresh, however fast the sliders fire.
  const show = useCallback((d: Doc) => {
    pending.current = d
    frame.current ||= requestAnimationFrame(() => { frame.current = 0; if (pending.current) engine.current?.setDoc(pending.current); pending.current = null })
  }, [])
  const flush = useCallback(() => { if (pending.current) { engine.current?.setDoc(pending.current); pending.current = null } }, [])
  const { h, run } = useHistory<Doc>(EMPTY_DOC, show)
  const doc = h.now, P = doc.params
  const settle = useCallback(() => h.settle(), [h])
  const set = (p: Partial<Params>, key: string | null = null) => run((x) => x.set({ ...x.now, params: { ...x.now.params, ...p } }, key))

  useEffect(() => {
    try { engine.current = new Engine(canvas.current!) } catch (e) { setNote((e as Error).message) }
    if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).petal = engine.current
  }, [])

  const open = useCallback(async (f: File | undefined | null) => {
    if (!f || !engine.current) return
    if (!/^image\/(jpeg|png)$/.test(f.type)) return setNote('Please choose a JPG or PNG photo.')
    setNote(null); setBusy('Opening photo…')
    try {
      await engine.current.load(f)
    } catch (e) {
      setBusy(null)
      return setNote(/too large/.test((e as Error).message) ? (e as Error).message : 'That file could not be opened as a photo.')
    }
    pending.current = null
    run((x) => { x.now = EMPTY_DOC; x.past = []; x.future = []; x.settle() })
    setPhoto({ name: f.name, w: engine.current.width, h: engine.current.height, png: f.type === 'image/png' })
    setFound('looking'); setBusy('Finding your face…')
    await new Promise((r) => setTimeout(r, 50)) // let the photo appear before the models take the main thread
    try {
      await engine.current.analyse()
      setFound('done')
      if (engine.current.faceCount > 1) setNote(`Found ${engine.current.faceCount} faces. Reshape works on the largest one.`)
    } catch (e) { console.error(e); setFound('failed'); setNote('The face and background tools could not start. Push, heal and light still work.') }
    setBusy(null)
  }, [run])

  const undo = useCallback(() => run((x) => x.undo()), [run]), redo = useCallback(() => run((x) => x.redo()), [run])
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

  const save = async (type: 'image/jpeg' | 'image/png') => {
    setSaving(false); setBusy('Saving at full size…'); setNote(null)
    try {
      flush()
      const blob = await engine.current!.export(type, (f) => setBusy(`Saving at full size… ${Math.round(f * 100)}%`))
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob); a.download = exportName(photo!.name, type); a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 60000)
      setNote(`Saved ${photo!.w} × ${photo!.h}.`)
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
      const radius = 0.015 + (push.size / 100) ** 1.5 * 0.3, k = push.strength / 100
      const dab = (p: { x: number; y: number }, from: { x: number; y: number }) => {
        const w = work.current
        if (!w) return
        if (push.mode === 'push') pushDab(w.field, { x: from.x, y: from.y, dx: p.x - from.x, dy: p.y - from.y, radius, strength: k })
        else restoreDab(w.field, p.x, p.y, radius, 0.08 + k * 0.35)
        show({ ...w.base, brush: { ...w.field } }) // a new object marks the texture as changed
      }
      return {
        radius,
        start: (p) => { const b = h.now.brush ?? engine.current!.newBrushField(); work.current = { base: h.now, field: { ...b, data: b.data.slice() } }; if (push.mode === 'restore') dab(p, p) },
        move: dab,
        end: () => { const w = work.current; work.current = null; if (w) run((x) => x.set({ ...w.base, brush: w.field })) },
        cancel: () => { const w = work.current; work.current = null; if (w) show(w.base) },
      }
    }
    if (tab === 'skin' && skinMode === 'heal') {
      const radius = 0.004 + (healSize / 100) ** 1.4 * 0.06
      let last: { x: number; y: number } | null = null, any = false
      const spot = (p: { x: number; y: number }) => {
        last = p; flush()
        const r = engine.current!.heal(p, radius)
        if (r) { any = true; run((x) => x.set({ ...x.now, heals: [...x.now.heals, r] }, 'heal')); flush() } else setNote('No clean skin nearby to copy from. Try a smaller size.')
      }
      return {
        radius, start: (p) => { any = false; h.settle(); spot(p) },
        move: (p) => { if (last && Math.hypot(p.x - last.x, p.y - last.y) > radius * 0.9) spot(p) },
        end: () => h.settle(),
        cancel: () => { h.settle(); if (any) run((x) => { x.undo(); x.future = [] }) },
      }
    }
    return null
  }, [photo, busy, tab, push, skinMode, healSize, h, run, show, flush])

  const noFace = found !== 'done' || !engine.current?.face, noPerson = found !== 'done' || !engine.current?.hasPerson
  const pct = (v: number) => Math.round(v * 100)
  const sl = (label: string, key: keyof Params, min = -100, disabled = false, neutral = 0) => (
    <Slider label={label} value={pct(P[key] as number)} min={min} disabled={disabled} neutral={neutral} onChange={(v) => set({ [key]: v / 100 }, key)} onSettle={settle} />
  )
  const missing = (what: string): ReactNode => found === 'looking' ? <p className="hint">Looking at your photo…</p> : <p className="hint">{what}</p>

  const panel: Record<Tab, ReactNode> = {
    shape: <>
      {noFace && missing('No face found. A clear, front-facing photo works best. You can still use Push.')}
      <div className="grid">{FACE_KEYS.map((k) => {
        const [label, a, b] = FACE_LABEL[k]
        return <Slider key={k} label={label} ends={[a, b]} disabled={noFace} value={pct(P.face[k])} onChange={(v) => set({ face: { ...P.face, [k]: v / 100 } }, k)} onSettle={settle} />
      })}</div>
    </>,
    push: <>
      <Choice<'push' | 'restore'> label="Push mode" value={push.mode} options={[['push', 'Push'], ['restore', 'Restore']]} onChange={(mode) => setPush({ ...push, mode })} />
      <p className="hint">{push.mode === 'push' ? 'Drag from an edge to move it. Small, slow strokes look best.' : 'Brush over an area to undo pushes there.'}</p>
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
        <div className="grid">{sl('Smoothing', 'smooth', 0, noPerson)}{sl('Keep texture', 'texture', 0, noPerson)}</div>
      </> : <>
        <p className="hint">Tap a spot. Make the circle a little bigger than the spot.</p>
        <div className="grid"><Slider label="Spot size" min={1} neutral={1} value={healSize} onChange={setHealSize} onSettle={settle} /></div>
      </>}
    </>,
    back: noPerson ? missing('No person found, so the background cannot be separated.') : <>
      <Choice<BgMode> label="Background" value={P.bg} options={[['none', 'Original'], ['blur', 'Blur'], ['color', 'Colour'], ['image', 'Picture']]} onChange={(bg) => { if (bg === 'image' && P.bgImage === null) bgFile.current!.click(); else set({ bg }) }} />
      {P.bg === 'color' && <div className="swatches">
        {SWATCHES.map((c) => <button key={c} aria-label={`Colour ${c}`} aria-pressed={P.bgColor === c} style={{ background: c }} onClick={() => set({ bgColor: c })} />)}
        <label className="custom">Custom<input type="color" value={P.bgColor} onChange={(e) => set({ bgColor: e.target.value }, 'bgColor')} onBlur={settle} /></label>
      </div>}
      {P.bg === 'image' && <button className="soft" onClick={() => bgFile.current!.click()}>Choose another picture</button>}
      {P.bg !== 'none' && <div className="grid">{P.bg === 'blur' && sl('Blur', 'bgBlur', 0)}{sl('Edge softness', 'feather', 0)}</div>}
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
            <button className="icon" aria-label="Undo" title="Undo" disabled={!h.past.length || !!busy} onClick={undo}><Icon d="M8 5L4 9l4 4M4 9h10a5 5 0 010 10h-3" /></button>
            <button className="icon" aria-label="Redo" title="Redo" disabled={!h.future.length || !!busy} onClick={redo}><Icon d="M16 5l4 4-4 4M20 9H10a5 5 0 000 10h3" /></button>
            <button className="text" disabled={doc === EMPTY_DOC || !!busy} onClick={() => run((x) => x.set(EMPTY_DOC))}>Reset</button>
          </div>
          <div className="tools">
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
        <Stage canvas={canvas} size={photo} brush={brush} label={before ? 'Original photo' : 'Edited photo'} />
        {!photo && <div className="welcome">
          <img src="./icon.svg" alt="" width="76" height="76" />
          <h2>Edit a photo</h2>
          <p>Reshape, smooth, heal and swap backgrounds.</p>
          <button className="main big" disabled={!!busy} onClick={() => file.current!.click()}>Choose a photo</button>
          <small>JPG or PNG. Your photo stays on this device.</small>
        </div>}
        {photo && <button className="compare" disabled={!!busy} aria-pressed={before} {...hold}>{before ? 'Before' : 'Hold for before'}</button>}
        <div className="toast" role="status">{busy ? <span><i />{busy}</span> : note && <span>{note}<button aria-label="Dismiss" onClick={() => setNote(null)}>×</button></span>}</div>
        {drag && <div className="drop">Drop your photo</div>}
      </main>
      {photo && <aside>
        <nav role="tablist" aria-label="Tools">{TABS.map(([t, l, d]) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}><Icon d={d} /><span>{l}</span></button>)}</nav>
        <section role="tabpanel" aria-label={TABS.find((t) => t[0] === tab)![1]}>{panel[tab]}</section>
      </aside>}
    </div>
  )
}
