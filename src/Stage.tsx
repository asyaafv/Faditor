import { useEffect, useRef, useState, type PointerEvent as PE, type RefObject } from 'react'
import { isLoop, type Stroke } from './engine/remove'
import type { Pt } from './engine/types'

/**
 * `radius` is the size at 100% zoom, in image units. On screen the brush keeps that size at any
 * zoom, so it covers less of the picture the closer you are; strokes get the size that applies.
 * `min` is the smallest useful size in the picture.
 */
export interface Brush { radius: number; min: number; start(p: Pt, r: number): void; move(p: Pt, from: Pt, r: number): void; end(): void; cancel(): void }
export interface Tag { x: number; y: number; label: string; on: boolean; pick(): void }
interface Props { canvas: RefObject<HTMLCanvasElement | null>; size: { w: number; h: number } | null; brush: Brush | null; label: string; tags: Tag[]; marks: readonly Stroke[]; onTap(p: Pt): void }

/** The picture, with pinch or wheel zoom. One pointer paints when a brush is active, otherwise it pans. */
export function Stage({ canvas, size, brush, label, tags, marks, onTap }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const [area, setArea] = useState({ w: 1, h: 1 })
  const [view, setView] = useState({ k: 1, x: 0, y: 0 })
  const [cursor, setCursor] = useState<Pt | null>(null)
  const pts = useRef(new Map<number, Pt>())
  const last = useRef<Pt | null>(null)
  const painting = useRef(false)
  const tap = useRef<{ at: Pt; still: boolean } | null>(null)

  useEffect(() => {
    const o = new ResizeObserver(([e]) => setArea({ w: e.contentRect.width, h: e.contentRect.height }))
    o.observe(box.current!)
    return () => o.disconnect()
  }, [])
  useEffect(() => setView({ k: 1, x: 0, y: 0 }), [size])

  const fit = size ? Math.min((area.w - 24) / size.w, (area.h - 24) / size.h) : 1
  const w = (size?.w ?? 0) * fit, h = (size?.h ?? 0) * fit

  const zoomAt = (cx: number, cy: number, f: number, dx = 0, dy = 0) => setView((v) => {
    const k = Math.min(10, Math.max(1, v.k * f)), g = k / v.k
    const mx = (w * (k - 1)) / 2 + 40, my = (h * (k - 1)) / 2 + 40
    const lim = (a: number, m: number) => (k === 1 ? 0 : Math.max(-m, Math.min(m, a)))
    return { k, x: lim(cx - (cx - v.x) * g + dx, mx), y: lim(cy - (cy - v.y) * g + dy, my) }
  })
  const zoomRef = useRef(zoomAt)
  zoomRef.current = zoomAt
  useEffect(() => {
    const el = box.current!
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      zoomRef.current(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2, Math.exp(-e.deltaY * 0.0015))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])

  const toImage = (e: PE): Pt => { const r = canvas.current!.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.width } }
  const local = (e: PE): Pt => { const r = box.current!.getBoundingClientRect(); return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 } }

  const reach = brush ? Math.max(brush.min, brush.radius / view.k) : 0
  const down = (e: PE) => {
    if (!size || (e.target as Element).closest('button')) return
    box.current!.setPointerCapture(e.pointerId)
    pts.current.set(e.pointerId, local(e))
    tap.current = pts.current.size === 1 && !brush ? { at: local(e), still: true } : null
    if (pts.current.size === 1 && brush) { painting.current = true; last.current = toImage(e); brush.start(last.current, reach) }
    else if (painting.current) { painting.current = false; brush?.cancel() } // a second finger means zoom
  }
  const move = (e: PE) => {
    if (!size) return
    if (e.pointerType !== 'touch' || painting.current) setCursor(local(e))
    const old = pts.current.get(e.pointerId)
    if (!old) return
    if (painting.current && brush) { const p = toImage(e); brush.move(p, last.current!, reach); last.current = p; return }
    const now = local(e)
    if (tap.current && Math.hypot(now.x - tap.current.at.x, now.y - tap.current.at.y) > 6) tap.current.still = false
    const others = [...pts.current].filter(([id]) => id !== e.pointerId)
    pts.current.set(e.pointerId, now)
    if (others.length) {
      const o = others[0][1], d0 = Math.hypot(old.x - o.x, old.y - o.y), d1 = Math.hypot(now.x - o.x, now.y - o.y)
      zoomAt((now.x + o.x) / 2, (now.y + o.y) / 2, d1 / Math.max(1, d0), (now.x - old.x) / 2, (now.y - old.y) / 2)
    } else if (!brush) zoomAt(0, 0, 1, now.x - old.x, now.y - old.y)
  }
  const up = (e: PE) => {
    if (pts.current.delete(e.pointerId) && tap.current?.still && e.type === 'pointerup') onTap(toImage(e))
    tap.current = null
    if (painting.current) { painting.current = false; brush?.end() }
    if (e.pointerType === 'touch') setCursor(null)
  }
  const r = reach * w * view.k
  return (
    <div ref={box} className={`stage${brush ? ' painting' : ''}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => setCursor(null)}>
      <canvas ref={canvas} role="img" aria-label={label} style={{ display: size ? 'block' : 'none', width: w, height: h, transform: `translate(${view.x}px,${view.y}px) scale(${view.k})` }} />
      {size && !!marks.length && <svg className="marks" viewBox={`0 0 1 ${size.h / size.w}`} style={{ width: w, height: h, transform: `translate(${view.x}px,${view.y}px) scale(${view.k})` }}>
        {marks.map((s, i) => <polyline key={i} points={(s.pts.length > 1 ? s.pts : [s.pts[0], { x: s.pts[0].x + 1e-5, y: s.pts[0].y }]).map((p) => `${p.x},${p.y}`).join(' ')} strokeWidth={s.r * 2} fill={isLoop(s) ? 'currentColor' : 'none'} />)}
      </svg>}
      {size && tags.map((t) => <button key={t.label} className="tag" aria-label={`Edit person ${t.label}`} aria-pressed={t.on} onClick={t.pick} style={{ transform: `translate(${area.w / 2 + view.x + (t.x - 0.5) * w * view.k - 15}px,${area.h / 2 + view.y + (t.y * w - h / 2) * view.k - 34}px)` }}>{t.label}</button>)}
      {brush && cursor && size && <div className="ring" style={{ width: r * 2, height: r * 2, transform: `translate(${cursor.x + area.w / 2 - r}px,${cursor.y + area.h / 2 - r}px)` }} />}
      {view.k > 1 && <button className="fit" onClick={() => setView({ k: 1, x: 0, y: 0 })}>{Math.round(view.k * 100)}% · Fit</button>}
    </div>
  )
}
