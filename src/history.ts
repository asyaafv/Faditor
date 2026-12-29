import { useCallback, useRef, useState } from 'react'

/**
 * Undo history. Changes made with the same key without settle() in between count as one step, so
 * dragging a slider is a single undo.
 */
export class History<T> {
  past: T[] = []
  future: T[] = []
  private key: string | null = null
  constructor(public now: T, private limit = 60) {}
  set(next: T, key: string | null = null) {
    if (next === this.now) return
    if (key === null || key !== this.key) {
      this.past.push(this.now)
      if (this.past.length > this.limit) this.past.shift()
    }
    this.key = key; this.now = next; this.future = []
  }
  settle() { this.key = null }
  undo() { this.key = null; const p = this.past.pop(); if (p !== undefined) { this.future.push(this.now); this.now = p } }
  redo() { this.key = null; const n = this.future.pop(); if (n !== undefined) { this.past.push(this.now); this.now = n } }
}

export function useHistory<T>(initial: T, onChange: (v: T) => void) {
  const h = useRef<History<T>>(null as unknown as History<T>)
  h.current ??= new History(initial)
  const [, bump] = useState(0)
  const cb = useRef(onChange)
  cb.current = onChange
  const run = useCallback((f: (h: History<T>) => void) => { f(h.current); cb.current(h.current.now); bump((n) => n + 1) }, [])
  return { h: h.current, run }
}
