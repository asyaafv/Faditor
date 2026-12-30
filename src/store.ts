/** Saved edits, kept in this browser's own database. Nothing here is ever sent anywhere. */
export interface Saved { id: number; name: string; type: string; w: number; h: number; date: number; thumb: Blob }

let opened: Promise<IDBDatabase> | null = null
const db = () => (opened ??= new Promise<IDBDatabase>((ok, no) => {
  const r = indexedDB.open('petal-gallery', 1)
  // Pictures live apart from the list, so showing the list never loads them all.
  r.onupgradeneeded = () => { r.result.createObjectStore('list', { keyPath: 'id' }); r.result.createObjectStore('files') }
  r.onsuccess = () => ok(r.result); r.onerror = () => { opened = null; no(r.error) }
}))
const run = async <T>(mode: IDBTransactionMode, work: (list: IDBObjectStore, files: IDBObjectStore) => IDBRequest<T> | void): Promise<T> => {
  const t = (await db()).transaction(['list', 'files'], mode)
  const r = work(t.objectStore('list'), t.objectStore('files'))
  return new Promise((ok, no) => { t.oncomplete = () => ok(r?.result as T); t.onerror = t.onabort = () => no(t.error) })
}

export async function keep(f: File, w: number, h: number, thumb: Blob): Promise<void> {
  void navigator.storage?.persist?.() // ask the browser not to clear these when space runs low
  const id = Date.now()
  await run('readwrite', (list, files) => { list.put({ id, name: f.name, type: f.type, w, h, date: id, thumb } satisfies Saved); files.put(f, id) })
}
export const saved = async (): Promise<Saved[]> => (await run<Saved[]>('readonly', (list) => list.getAll())).reverse()
export const fileOf = async (s: Saved): Promise<File> => new File([await run<Blob>('readonly', (_, files) => files.get(s.id))], s.name, { type: s.type })
export const remove = (id: number) => run<void>('readwrite', (list, files) => { list.delete(id); files.delete(id) })
