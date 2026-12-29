// Tries every tool in a real browser and saves before/after pictures.
// npm run build && npm run test:browser  -> pictures and exports land in ./shots
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { preview } from 'vite'
import { openApp } from './drive.mjs'

const out = resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'shots'), photo = 'test-assets/portrait.jpg'
mkdirSync(out, { recursive: true })
const server = await preview({ preview: { port: 5198, strictPort: true }, logLevel: 'error' }), url = 'http://localhost:5198/'
let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${extra}`); if (!ok) failed++ }
/** Open one browser with its own helpers. */
async function session() {
  const { browser, page, ui, log } = await openApp(url)
  const shot = (n) => ui.canvas(`${out}/${n}.png`)
  const hash = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(async () => { const c = document.querySelector('canvas'), b = await (await new Promise((k) => c.toBlob(k))).arrayBuffer(); r([...new Uint8Array(await crypto.subtle.digest('SHA-1', b))].join()) }))))
  const reset = () => ui.press('Reset')
  await ui.photo(photo)
  return { browser, page, ui, log, shot, hash, reset }
}

async function tools() {
  const { browser, page, ui, log, shot, hash, reset } = await session()
  await shot('0-original')
  const original = await hash()

  // Reshape
  for (const [l, k] of [['Face width', 'width'], ['Jaw', 'jaw'], ['Chin', 'chin'], ['Nose', 'nose'], ['Eyes', 'eyes'], ['Lips', 'lips']]) for (const v of [-100, 100]) {
    await ui.slide(l, v); await shot(`1-${k}${v < 0 ? '-min' : '-max'}`); check(`${l} ${v} changes the picture`, (await hash()) !== original); await reset()
  }
  await ui.slide('Face width', -45); await ui.slide('Jaw', -40); await ui.slide('Nose', -35); await ui.slide('Eyes', 35); await ui.slide('Lips', 30); await shot('1-natural')
  await reset()
  check('Reset restores the original exactly', (await hash()) === original)

  // Push
  await ui.tab('Push'); await ui.slide('Brush size', 45); await ui.slide('Strength', 60)
  await ui.drag([0.07, 0.76], [0.13, 0.79]); await ui.drag([0.93, 0.76], [0.87, 0.79]); await shot('2-push-shoulders')
  const pushed = await hash()
  await ui.press('Undo'); await ui.press('Undo'); check('Undo steps back through pushes', (await hash()) === original)
  await ui.press('Redo'); await ui.press('Redo'); check('Redo brings pushes back', (await hash()) === pushed)
  await ui.press('Restore'); await ui.slide('Strength', 100)
  for (let i = 0; i < 6; i++) await ui.drag([0.02, 0.76], [0.2, 0.82], 20)
  await shot('2-push-left-restored'); await reset(); await ui.press('Push')

  // Skin
  await ui.tab('Skin'); await ui.slide('Smoothing', 60); await shot('3-smooth-60'); await ui.slide('Smoothing', 100); await shot('3-smooth-100')
  await ui.slide('Keep texture', 0); await shot('3-smooth-100-no-texture'); await reset()
  await ui.press('Spot heal'); await ui.slide('Spot size', 22)
  for (const [x, y] of [[0.511, 0.292], [0.464, 0.277], [0.416, 0.481], [0.571, 0.471], [0.585, 0.501], [0.399, 0.449], [0.434, 0.527], [0.532, 0.587]]) await ui.tap(x, y)
  await shot('4-heal')
  for (let i = 0; i < 8; i++) await ui.press('Undo')
  check('Undo removes heals exactly', (await hash()) === original)

  // Background
  await ui.tab('Background')
  await ui.press('Blur'); await shot('5-blur'); await ui.slide('Blur', 90); await shot('5-blur-strong')
  await ui.press('Colour'); await shot('5-colour'); await ui.press('Colour #ffffff'); await shot('5-white')
  await (await page.$('[data-testid=background]')).uploadFile(resolve('test-assets/background.jpg')); await page.waitForFunction(() => document.querySelector('.choice button:last-child').ariaPressed === 'true'); await shot('5-picture')
  await reset()

  // Light
  await ui.tab('Light')
  for (const l of ['Brightness', 'Contrast', 'Warmth', 'Saturation']) for (const v of [-60, 60]) { await ui.slide(l, v); await shot(`6-${l.toLowerCase()}${v}`); check(`${l} ${v} changes the picture`, (await hash()) !== original); await reset() }
  check('No errors while using the tools', !log.errors.length, log.errors.join(' | '))
  await browser.close()
}

async function together() {
  const { browser, page, ui, log, shot, hash } = await session()
  const original = await hash()
  // Everything together, before/after hold, and export
  const save = async (type, name) => {
    const dir = resolve(out, 'dl'); rmSync(dir, { recursive: true, force: true }); mkdirSync(dir)
    const cdp = await browser.target().createCDPSession(); await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, eventsEnabled: true })
    const done = new Promise((r) => cdp.on('Browser.downloadProgress', (e) => e.state !== 'inProgress' && r()))
    await ui.press('Save'); await page.waitForSelector('.pop'); await ui.press(type); await done; await ui.idle()
    const f = readdirSync(dir)[0], { renameSync } = await import('node:fs'); renameSync(resolve(dir, f), `${out}/${name}`); rmSync(dir, { recursive: true }); return f
  }
  /** Compare a saved file with another picture inside the browser. */
  const compare = (a, b, scaleToA = false) => page.evaluate(async (A, B, scale) => {
    const px = async (d, w, h) => { const i = !w ? await createImageBitmap(new Blob([Uint8Array.from(atob(d.split(',')[1]), (c) => c.charCodeAt(0))], { type: d.slice(5, d.indexOf(';')) })) : await createImageBitmap(await (await new Promise((r) => { const n = new Image(); n.onload = async () => { const c = document.createElement('canvas'); c.width = w ?? n.width; c.height = h ?? n.height; const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(n, 0, 0, c.width, c.height); c.toBlob(r) }; n.src = d }))); const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0); return { w: i.width, h: i.height, d: g.getImageData(0, 0, i.width, i.height).data } }
    const p = await px(A), q = scale ? await px(B, p.w, p.h) : await px(B); let max = 0, sum = 0
    if (p.w !== q.w || p.h !== q.h) return { size: `${p.w}x${p.h} vs ${q.w}x${q.h}` }
    for (let i = 0; i < p.d.length; i++) { const e = Math.abs(p.d[i] - q.d[i]); max = Math.max(max, e); sum += e }
    return { w: p.w, h: p.h, max, mean: sum / p.d.length }
  }, ...[a, b].map((f) => `data:image/${f.endsWith('png') ? 'png' : 'jpeg'};base64,${readFileSync(f).toString('base64')}`), scaleToA)

  await save('PNG', '7-untouched.png')
  const same = await compare(`${out}/7-untouched.png`, photo)
  check('Untouched PNG export is pixel-identical at full size', same.max === 0 && same.w === 2000 && same.h === 2500, JSON.stringify(same))

  await ui.tab('Reshape'); await ui.slide('Face width', -45); await ui.slide('Eyes', 30); await ui.slide('Lips', 25)
  await ui.tab('Skin'); await ui.press('Smooth'); await ui.slide('Smoothing', 60)
  await ui.tab('Background'); await ui.press('Blur')
  await ui.tab('Light'); await ui.slide('Warmth', 15); await ui.slide('Brightness', 10)
  await shot('8-together')
  const edited = await hash()
  const [bx, by] = await page.$eval('.compare', (b) => { const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })
  await page.mouse.move(bx, by); await page.mouse.down(); check('Holding Before shows the original', (await hash()) === original)
  await page.mouse.up(); check('Letting go shows the edit', (await hash()) === edited)
  const t = Date.now(), name = await save('JPG', '8-together.jpg')
  const saved = await compare(`${out}/8-together.jpg`, `${out}/8-together.jpg`)
  check('JPG export is full size', saved.w === 2000 && saved.h === 2500, `${name} ${Date.now() - t} ms ${(statSync(`${out}/8-together.jpg`).size / 1e6).toFixed(1)} MB`)
  const like = await compare(`${out}/8-together.png`, `${out}/8-together.jpg`, true)
  check('Export looks like the preview', like.mean < 2.5, JSON.stringify(like))
  check('No errors in the console', !log.errors.length, log.errors.join(' | '))
  await page.evaluate(() => { onbeforeunload = null })
  await page.screenshot({ path: `${out}/9-desktop.png` })

  // Nothing may leave the app: wait past the library's 60 s metrics timer when asked to (--wait).
  if (process.argv.includes('--wait')) await new Promise((r) => setTimeout(r, 65000))
  const away = log.requests.filter((r) => !/^GET (http:\/\/localhost:5198\/|blob:|data:)/.test(r))
  check('No request left this app', !away.length, away.join(' | ') || `${log.requests.length} local requests`)
  const blocked = await page.evaluate(() => fetch('https://example.com/').then(() => 'reached', () => 'blocked'))
  check('The page is unable to contact other sites', blocked === 'blocked')
  await browser.close()
}

async function phone() {
  // Phone
  const m = await openApp(url, { width: 375, height: 740, touch: true })
  await m.page.screenshot({ path: `${out}/9-phone-start.png` })
  await m.ui.photo(photo)
  for (const n of ['Reshape', 'Push', 'Skin', 'Background', 'Light']) { await m.ui.tab(n); await m.page.screenshot({ path: `${out}/9-phone-${n.toLowerCase()}.png` }) }
  check('Phone layout has no sideways scroll', await m.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await m.browser.close()
}

const giveUp = setTimeout(() => { console.log('FAIL timed out'); process.exit(1) }, process.argv.includes('--wait') ? 150000 : 60000)
for (const r of await Promise.allSettled([tools(), together(), phone()])) if (r.status === 'rejected') check('Section finished', false, r.reason?.stack ?? r.reason)
clearTimeout(giveUp)
server.httpServer.close()
console.log(failed ? `${failed} FAILED` : 'All browser checks passed')
process.exit(failed ? 1 : 0)
