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
async function session(file = photo) {
  const { browser, page, ui, log } = await openApp(url)
  const shot = (n) => ui.canvas(`${out}/${n}.png`)
  const hash = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(async () => { const c = document.querySelector('canvas'), b = await (await new Promise((k) => c.toBlob(k))).arrayBuffer(); r([...new Uint8Array(await crypto.subtle.digest('SHA-1', b))].join()) }))))
  const reset = () => ui.press('Reset')
  await ui.photo(file)
  return { browser, page, ui, log, shot, hash, reset }
}

async function tools() {
  const { browser, page, ui, log, shot, hash, reset } = await session()
  await shot('0-original')
  const original = await hash()

  // Reshape
  for (const [l, k] of [['Face width', 'width'], ['Jaw', 'jaw'], ['Chin', 'chin'], ['Nose', 'nose'], ['Eyes', 'eyes'], ['Lips', 'lips'], ['Lip length', 'lip-length'], ['Smile', 'smile'], ['Eyebrows', 'brows']]) for (const v of [-100, 100]) {
    await ui.slide(l, v); await shot(`1-${k}${v < 0 ? '-min' : '-max'}`); check(`${l} ${v} changes the picture`, (await hash()) !== original); await reset()
  }
  await ui.slide('Face width', -45); await ui.slide('Jaw', -40); await ui.slide('Nose', -35); await ui.slide('Eyes', 35); await ui.slide('Lips', 30); await shot('1-natural')
  await reset(); await ui.slide('Smile', 50); await shot('1-smile-half'); await ui.tab('Makeup'); await ui.slide('Lipstick', 80); await shot('1-smile-lipstick'); await ui.tab('Reshape'); await reset()
  check('Reset restores the original exactly', (await hash()) === original)

  await ui.slide('Slim double chin', 100); await shot('1-double-chin'); check('Slim double chin changes the picture', (await hash()) !== original); await reset()
  await ui.choose('Body')
  for (const [l, v] of [['Body width', -100], ['Body width', 100], ['Waist', -100]]) { await ui.slide(l, v); await shot(`1-${l.toLowerCase().replace(' ', '-')}${v}`); check(`${l} ${v} changes the picture`, (await hash()) !== original); await reset() }
  await ui.tab('Push'); await ui.choose('Slim'); await ui.drag([0.3, 0.75], [0.35, 0.95]); await shot('2-slim-brush'); check('Slim brush changes the picture', (await hash()) !== original); await reset(); await ui.choose('Push'); await ui.tab('Reshape')

  // Move features
  await ui.choose('Move features')
  for (const [f, n] of [['Eyes', 'eyes'], ['Brows', 'brows'], ['Nose', 'nose'], ['Lips', 'lips']]) {
    await ui.choose(f)
    for (const [l, v, d] of [['Up and down', 100, 'up'], ['Up and down', -100, 'down'], ['Left and right', -100, 'left'], ['Left and right', 100, 'right']]) { await ui.slide(l, v); await shot(`1-move-${n}-${d}`); check(`Move ${n} ${d}`, (await hash()) !== original); await reset() }
  }
  await ui.choose('Eyes'); await ui.choose('Left one'); await ui.slide('Up and down', 100); await shot('1-move-left-eye'); const one = await hash()
  await ui.choose('Right one'); check('The other eye has its own setting', await page.$eval('input[aria-label="Up and down"]', (i) => i.value === '0')); await ui.slide('Up and down', 100); check('Each eye moves by itself', (await hash()) !== one)
  await ui.press('Put features back'); check('Put features back restores the original', (await hash()) === original); await reset(); await ui.choose('Both'); await ui.choose('Face shape')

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

  // Remove an item
  await ui.tab('Remove'); await ui.slide('Brush size', 25); await ui.drag([0.08, 0.2], [0.08, 0.35]); await ui.press('Remove it'); await ui.idle(); await shot('5-removed')
  check('Remove changes the picture', (await hash()) !== original); await ui.press('Undo'); check('Undo brings a removed item back exactly', (await hash()) === original)

  // Light
  await ui.tab('Light')
  for (const l of ['Brightness', 'Contrast', 'Warmth', 'Saturation']) for (const v of [-60, 60]) { await ui.slide(l, v); await shot(`6-${l.toLowerCase()}${v}`); check(`${l} ${v} changes the picture`, (await hash()) !== original); await reset() }
  check('No errors while using the tools', !log.errors.length, log.errors.join(' | '))
  await browser.close()
}

async function looks() {
  const { browser, ui, log, shot, hash, reset } = await session(), original = await hash()
  const each = async (label, v, name, before) => { if (before) await before(); await ui.slide(label, v); await shot(name); check(`${label} changes the picture`, (await hash()) !== original); await reset(); }
  await ui.tab('Eyes')
  for (const [l, n] of [['Brighten eyes', 'bright'], ['Whiten', 'white'], ['Definition', 'define'], ['Under-eye circles', 'under'], ['Eye colour', 'colour']]) await each(l, 80, `a-eyes-${n}`)
  await ui.tab('Makeup')
  for (const [area, list] of [['Lips', ['Lipstick', 'Gloss']], ['Eyes', ['Eyeshadow', 'Mascara', 'Eyeliner']], ['Cheeks', ['Blush', 'Contour', 'Highlighter']], ['Brows', ['Brows']], ['Base', ['Foundation']]]) {
    await ui.choose(area)
    for (const l of list) await each(l, 75, `b-${l.toLowerCase()}`)
  }
  await ui.choose('Eyes'); await ui.slide('Eyeliner', 80); const flat = await hash(); await ui.slide('Wing', 90); check('Wing adds to the eyeliner', (await hash()) !== flat); await shot('b-wing'); await reset()
  await ui.choose('Lips'); await ui.press('Lipstick: Red'); check('Picking a colour turns it on', (await hash()) !== original); await reset()
  await ui.choose('Base'); await ui.press('Foundation: Match my skin'); const own = await hash(); await shot('b-foundation-mine')
  for (const n of ['Ivory', 'Honey', 'Chestnut']) { await ui.press(`Foundation: ${n}`); check(`Foundation in ${n} differs from my own skin`, (await hash()) !== own); await shot(`b-foundation-${n.toLowerCase()}`) }
  await ui.press('Foundation: Match my skin'); check('Match my skin brings my own shade back', (await hash()) === own); await reset()
  await ui.tab('Hair')
  for (const [l, n] of [['Colour', 'colour'], ['Shine', 'shine'], ['Smooth frizz', 'sleek'], ['Tidy flyaways', 'fly'], ['Volume', 'volume']]) await each(l, 90, `c-hair-${n}`)
  check('Reset after every look restores the original exactly', (await hash()) === original)
  check('No errors in eyes, makeup and hair', !log.errors.length, log.errors.join(' | '))
  await browser.close()
}

async function people() {
  const { browser, page, ui, log, shot, hash, reset } = await session('test-assets/two-people.jpg')
  const half = (left) => page.evaluate((left) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(async () => { const c = document.querySelector('canvas'), o = document.createElement('canvas'); o.width = c.width * 0.45; o.height = c.height; o.getContext('2d').drawImage(c, left ? 0 : -c.width * 0.55, 0); r(o.toDataURL()) }))), left)
  const L = await half(true), R = await half(false)
  check('Both people are found', (await page.$$('.people img')).length === 2)
  const right = (await page.$$eval('.tag', (t) => t.map((x) => x.getBoundingClientRect().x))), who = right[0] > right[1] ? 1 : 2, other = 3 - who
  for (const [tab, act] of [['Reshape', () => ui.slide('Face width', -80)], ['Skin', () => ui.slide('Smoothing', 80)], ['Eyes', () => ui.slide('Brighten eyes', 80)], ['Makeup', () => ui.press('Lipstick: Red')], ['Hair', () => ui.press('Hair colour: Copper')]]) {
    await ui.tab(tab)
    for (const [n, still, moved] of [[who, true, false], [other, false, true]]) {
      await ui.press(`Person ${n}`); await act()
      check(`${tab} edits only person ${n}`, (await half(still)) === (still ? L : R) && (await half(moved)) !== (moved ? L : R))
      await shot(`d-${tab.toLowerCase()}-${n}`); await reset()
    }
  }
  await ui.press('Everyone'); await ui.press('Hair colour: Copper'); check('Everyone edits both', (await half(true)) !== L && (await half(false)) !== R); await reset()
  await ui.press(`Person ${other}`); const [x, y] = [0.75, 0.55]; await ui.tap(x, y)
  check('Tapping a face chooses that person', await page.$eval(`[aria-label="Person ${who}"]`, (b) => b.ariaPressed === 'true'))

  // The brush keeps its size on screen, so it covers less of the photo when zoomed in.
  await ui.tab('Push'); await ui.slide('Brush size', 50)
  const box = await page.$eval('.stage', (e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] }), ring = () => page.$eval('.ring', (e) => e.getBoundingClientRect().width), wide = () => page.$eval('canvas', (e) => e.getBoundingClientRect().width)
  await page.mouse.move(...box); const r1 = await ring(), w1 = await wide()
  for (let i = 0; i < 6; i++) await page.mouse.wheel({ deltaY: -120 })
  await page.mouse.move(box[0] + 1, box[1]); const r2 = await ring(), w2 = await wide()
  check('Brush looks the same size when zoomed in', w2 / w1 > 2 && Math.abs(r2 / r1 - 1) < 0.02, `zoom ${(w2 / w1).toFixed(1)}x, ring ${r1.toFixed(0)} then ${r2.toFixed(0)} px`)
  const area = async () => { const a = await page.$eval('canvas', (c) => Array.from(c.getContext('webgl2') && (() => { const o = document.createElement('canvas'); o.width = 448; o.height = 300; const g = o.getContext('2d'); g.drawImage(c, 0, 0, 448, 300); return g.getImageData(0, 0, 448, 300).data })())); return a }
  const base = await area(); await page.mouse.down(); await page.mouse.move(box[0] + 40, box[1] + 10, { steps: 8 }); await page.mouse.up(); await hash()
  const near = await area(), cells = near.reduce((n, v, i) => n + (Math.abs(v - base[i]) > 3 ? 1 : 0), 0); await reset()
  await page.evaluate(() => document.querySelector('.fit').click()); await page.mouse.move(...box); await page.mouse.down(); await page.mouse.move(box[0] + 40, box[1] + 10, { steps: 8 }); await page.mouse.up(); await hash()
  const far = (await area()).reduce((n, v, i) => n + (Math.abs(v - base[i]) > 3 ? 1 : 0), 0)
  check('Zoomed-in strokes change a smaller area', cells > 0 && cells < far * 0.5, `${cells} vs ${far}`); await reset()

  // Undo follows the chosen person
  const can = (n) => page.$eval(`button[aria-label=${n}]`, (b) => !b.disabled)
  await ui.photo('test-assets/two-people.jpg') // starts with an empty history
  await ui.tab('Reshape'); await ui.choose('Face shape'); await ui.press('Person 1'); await ui.slide('Smile', 70); const first = await hash()
  await ui.press('Person 2'); check('Nothing to undo for someone unchanged', !(await can('Undo')))
  await ui.slide('Smile', 70); await ui.press('Undo'); check('Undo takes back only this person', (await hash()) === first && !(await can('Undo')))
  await ui.tab('Light'); await ui.slide('Brightness', 40); check('Shared changes can be undone from anyone', await can('Undo')); await ui.press('Undo'); check('and only those', (await hash()) === first && !(await can('Undo')))
  await ui.tab('Reshape'); await ui.press('Person 1'); check('The other person still has their undo', await can('Undo')); await ui.press('Undo'); await reset().catch(() => {})

  // Fixing the cutout by hand
  await ui.tab('Background'); await ui.press('Colour'); const auto = await hash(); await shot('e-cutout')
  await ui.choose('Remove'); await ui.drag([0.2, 0.9], [0.4, 0.9]); await ui.press('Off'); const less = await hash(); await shot('e-removed'); check('Remove brush changes the cutout', less !== auto)
  await ui.press('Undo'); check('Undo restores the automatic cutout', (await hash()) === auto)
  await ui.press('Keep'); await ui.drag([0.5, 0.1], [0.55, 0.1]); await ui.press('Off'); check('Keep brush changes the cutout', (await hash()) !== auto); await shot('e-kept'); await reset()
  check('No errors with two people', !log.errors.length, log.errors.join(' | '))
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
  await ui.tab('Eyes'); await ui.slide('Brighten eyes', 40); await ui.tab('Makeup'); await ui.press('Lipstick: Rose'); await ui.choose('Eyes'); await ui.slide('Eyeliner', 60); await ui.slide('Mascara', 60)
  await ui.tab('Hair'); await ui.press('Hair colour: Chestnut'); await ui.slide('Smooth frizz', 50); await ui.slide('Volume', 30)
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
  await m.ui.photo('test-assets/two-people.jpg')
  for (const n of ['Reshape', 'Skin', 'Eyes', 'Makeup', 'Hair', 'Push', 'Background', 'Light']) { await m.ui.tab(n); await m.page.screenshot({ path: `${out}/9-phone-${n.toLowerCase()}.png` }) }
  check('Phone layout has no sideways scroll', await m.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  // Saving goes through the share sheet
  await m.page.evaluate(() => { navigator.canShare = () => true; navigator.share = async (d) => { window.shared = [d.files[0].name, d.files[0].type, d.files[0].size > 1e5] } })
  await m.ui.press('Save'); await m.ui.press('JPG'); await m.page.waitForSelector('.ready', { timeout: 60000 }); await m.page.screenshot({ path: `${out}/9-phone-save.png` })
  await m.ui.press('Save or share'); await new Promise((r) => setTimeout(r, 200))
  const shared = await m.page.evaluate(() => window.shared); check('Phone save opens the share sheet', shared?.[1] === 'image/jpeg' && shared[2], JSON.stringify(shared))
  check('Phone save fits the screen', await m.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  // Saved photos land in the gallery and survive a reload
  await m.page.evaluate(() => navigator.serviceWorker.ready.then(() => 0))
  await m.page.goto(url, { waitUntil: 'load' }); await m.ui.press('Your gallery')
  await m.page.waitForSelector('.shots img', { timeout: 10000 }); await new Promise((r) => setTimeout(r, 300)); await m.page.screenshot({ path: `${out}/9-phone-gallery.png` })
  await m.page.click('.shots button'); await m.page.waitForSelector('.full img'); await new Promise((r) => setTimeout(r, 300)); await m.page.screenshot({ path: `${out}/9-phone-gallery-one.png` })
  check('Gallery keeps the full-size photo', await m.page.$eval('.full img', (i) => i.naturalWidth) === 2240)
  await m.ui.press('Edit again'); await m.page.waitForSelector('aside'); await m.ui.idle(); check('A gallery photo can be edited again', (await m.page.$$('.people img')).length === 2)
  await m.ui.press('Your gallery'); await m.page.waitForSelector('.shots button'); await m.page.click('.shots button'); await m.page.waitForSelector('.acts'); await m.ui.press('Delete'); await m.ui.press('Delete for good'); await new Promise((r) => setTimeout(r, 400))
  check('Gallery photos can be deleted', !(await m.page.$('.shots')) && !!(await m.page.$('dialog.gallery')))
  check('No errors on the phone', !m.log.errors.length, m.log.errors.join(' | '))
  await m.browser.close()
}

/** Its own server, in a subfolder like GitHub Pages, which is then switched off for real. */
async function offline() {
  const site = await preview({ base: '/Faditor/', preview: { port: 5199, strictPort: true }, logLevel: 'error' }), at = 'http://localhost:5199/Faditor/'
  const { browser, page, ui, log } = await openApp(at)
  await page.waitForFunction(() => document.body.innerText.includes('Ready to use offline'), { timeout: 60000 })
  await new Promise((r) => { site.httpServer.close(r); site.httpServer.closeAllConnections() })
  check('The server is really off', await fetch(at).then(() => false, () => true))
  await page.goto(at, { waitUntil: 'load' }); await ui.photo('test-assets/two-people.jpg')
  check('Works offline, with faces and background tools', (await page.$$('.people img')).length === 2)
  check('No errors offline', !log.errors.length, log.errors.join(' | '))
  const cdp = await page.createCDPSession(), { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors')
  check('Chrome accepts it as an installable app', !installabilityErrors.length, JSON.stringify(installabilityErrors))
  await browser.close()
}

const giveUp = setTimeout(() => { console.log('FAIL timed out'); process.exit(1) }, process.argv.includes('--wait') ? 170000 : 110000)
for (const r of await Promise.allSettled([tools(), looks(), people(), together(), phone(), offline()])) if (r.status === 'rejected') check('Section finished', false, r.reason?.stack ?? r.reason)
clearTimeout(giveUp)
server.httpServer.close()
console.log(failed ? `${failed} FAILED` : 'All browser checks passed')
process.exit(failed ? 1 : 0)
