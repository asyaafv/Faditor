import { useCallback, useRef, useState } from 'react'

/** How to take a document apart and put it back. Part 0 is shared; part i + 1 belongs to person i. */
export interface Parts<T> { split(doc: T): readonly unknown[]; join(parts: readonly unknown[]): T }
export type Who = number | 'all'
/** `value` is what the part held on the other side of this step. `whole` steps come back in one go for everybody. */
interface Step { id: number; part: number; value: unknown; whole: boolean }

/**
 * Undo history with a trail per person. Undo for someone reaches only their own changes and the shared
 * ones (background, light, brushes), never another person's. Changes made with the same key without
 * settle() in between count as one step, so dragging a slider is a single undo.
 */
export class History<T> {
  past: Step[] = []
  future: Step[] = []
  private key: string | null = null
  private id = 0
  constructor(public now: T, private parts: Parts<T>, private limit = 150) {}

  reset(now: T) { this.now = now; this.past = []; this.future = []; this.key = null }
  settle() { this.key = null }
  set(next: T, key: string | null = null, whole = false) {
    const a = this.parts.split(this.now), b = this.parts.split(next), changed = a.map((_, i) => i).filter((i) => a[i] !== b[i])
    if (!changed.length) return
    if (key === null || key !== this.key) this.id++
    for (const part of changed) if (!this.past.some((s) => s.id === this.id && s.part === part)) this.past.push({ id: this.id, part, value: a[part], whole })
    while (this.past.length > this.limit) this.past.shift()
    this.future = this.future.filter((s) => !changed.includes(s.part))
    this.key = key; this.now = next
  }
  canUndo(who: Who) { return !!last(this.past, who) }
  canRedo(who: Who) { return !!last(this.future, who) }
  undo(who: Who) { this.step(this.past, this.future, who) }
  redo(who: Who) { this.step(this.future, this.past, who) }
  /** Undo the latest shared change as if it had never been made. */
  drop() { this.step(this.past, [], -1) }

  private step(from: Step[], to: Step[], who: Who) {
    this.key = null
    const top = last(from, who)
    if (!top) return
    const now = [...this.parts.split(this.now)]
    // Everything that changed together, except where that person has had newer changes since.
    const take = from.filter((s, i) => s.id === top.id && (top.whole || reaches(who, s.part)) && !from.some((t, j) => j > i && t.part === s.part))
    for (const s of take) { from.splice(from.indexOf(s), 1); to.push({ ...s, value: now[s.part] }); now[s.part] = s.value }
    this.now = this.parts.join(now)
  }
}
const reaches = (who: Who, part: number) => who === 'all' || part === 0 || part === who + 1
const last = (steps: readonly Step[], who: Who) => steps.findLast((s) => reaches(who, s.part))

export function useHistory<T>(initial: T, parts: Parts<T>, onChange: (v: T) => void) {
  const h = useRef<History<T>>(null as unknown as History<T>)
  h.current ??= new History(initial, parts)
  const [, bump] = useState(0)
  const cb = useRef(onChange)
  cb.current = onChange
  const run = useCallback((f: (h: History<T>) => void) => { f(h.current); cb.current(h.current.now); bump((n) => n + 1) }, [])
  return { h: h.current, run }
}
