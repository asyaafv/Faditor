import { useCallback, useEffect, useRef, useState } from 'react'
import { fileOf, remove, saved, type Saved } from './store'

/** A picture from a blob; its address is released when it goes away. */
function Picture({ blob, alt }: { blob: Blob; alt: string }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => { const u = URL.createObjectURL(blob); setUrl(u); return () => URL.revokeObjectURL(u) }, [blob])
  return url ? <img src={url} alt={alt} /> : null
}
const day = (t: number) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

interface Props { onClose(): void; onEdit(f: File): void; onDownload(f: File): void; onShare: ((f: File) => void) | null }

/** Every photo saved from Petal on this device. */
export function Gallery({ onClose, onEdit, onDownload, onShare }: Props) {
  const box = useRef<HTMLDialogElement>(null)
  const [list, setList] = useState<Saved[] | null>(null), [one, setOne] = useState<{ item: Saved; file: File } | null>(null), [sure, setSure] = useState(false), [error, setError] = useState(false)
  const load = useCallback(() => saved().then(setList, () => setError(true)), [])
  useEffect(() => { box.current!.showModal(); void load() }, [load])
  const open = (item: Saved) => fileOf(item).then((file) => { setSure(false); setOne({ item, file }) }, () => setError(true))
  const drop = () => { if (!sure) return setSure(true); void remove(one!.item.id).then(() => { setOne(null); void load() }, () => setError(true)) }
  return (
    <dialog ref={box} className="gallery" aria-label="Your gallery" onClose={onClose} onCancel={(e) => { if (one) { e.preventDefault(); setOne(null) } }}>
      <div className="bar">
        {one ? <button className="text" onClick={() => setOne(null)}>‹ Gallery</button> : <h2>Your gallery</h2>}
        <button className="text" onClick={() => box.current!.close()}>Close</button>
      </div>
      {error && <p className="hint">The gallery could not be opened. Private browsing can block it.</p>}
      {one ? <>
        <div className="full"><Picture blob={one.file} alt={one.item.name} /></div>
        <small>{day(one.item.date)} · {one.item.w} × {one.item.h}</small>
        <div className="acts">
          <button className="soft" onClick={() => { box.current!.close(); onEdit(one.file) }}>Edit again</button>
          {onShare && <button className="soft" onClick={() => onShare(one.file)}>Save or share</button>}
          <button className="soft" onClick={() => onDownload(one.file)}>Download</button>
          <button className="soft" onClick={drop} onBlur={() => setSure(false)}>{sure ? 'Delete for good?' : 'Delete'}</button>
        </div>
      </> : list && <>
        {list.length ? <div className="shots">{list.map((s) => <button key={s.id} aria-label={`${s.name}, ${day(s.date)}`} onClick={() => void open(s)}><Picture blob={s.thumb} alt="" /></button>)}</div>
          : <p className="hint">Photos you save from Petal appear here.</p>}
        <p className="hint">Kept only in this browser on this device. Clearing its data or removing the app deletes them, so save favourites to your photos too.</p>
      </>}
    </dialog>
  )
}
