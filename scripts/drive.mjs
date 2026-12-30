// Shared helper for the browser checks: opens the app in the installed Chrome and drives the real UI.
import puppeteer from 'puppeteer-core'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
const CHROME = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find((p) => p && existsSync(p))
export async function openApp(url, { width = 1280, height = 860, touch = false } = {}) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--use-angle=default', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage()
  await page.setViewport({ width, height, hasTouch: touch, isMobile: touch, deviceScaleFactor: touch ? 2 : 1 })
  const log = { errors: [], requests: [] }
  page.on('pageerror', (e) => log.errors.push(String(e)))
  page.on('console', (m) => { if (m.type() === 'error' && !/INFO:|XNNPACK/.test(m.text())) log.errors.push(m.text()) })
  page.on('request', (r) => log.requests.push(`${r.method()} ${r.url()}`))
  await page.goto(url, { waitUntil: 'load' })
  const idle = () => page.waitForFunction(() => !document.querySelector('.toast i'), { timeout: 60000 })
  const ui = {
    async photo(p) { await (await page.$('[data-testid=photo]')).uploadFile(resolve(p)); await page.waitForSelector('aside'); await idle() },
    async tab(n) { await page.evaluate((n) => [...document.querySelectorAll('nav button')].find((b) => b.textContent === n).click(), n) },
    async press(n) { await page.evaluate((n) => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(n) || b.getAttribute('aria-label') === n); if (!b) throw Error('no button ' + n); b.click() }, n) },
    /** One of the side-by-side choices in the panel. */
    async choose(n) { await page.evaluate((n) => [...document.querySelectorAll('.choice button')].find((b) => b.textContent === n).click(), n) },
    async slide(label, v) {
      await page.evaluate((l, v) => { const i = document.querySelector(`input[type=range][aria-label="${l}"]`); if (!i || i.disabled) throw Error('no slider ' + l); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, v); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })) }, label, v)
    },
    /** Picture position (fractions of width and height) to page pixels. */
    async at(x, y) { const r = await page.$eval('canvas', (c) => { const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } }); return [r.x + x * r.w, r.y + y * r.h] },
    async drag(a, b, steps = 12) { const p = await this.at(...a), q = await this.at(...b); await page.mouse.move(...p); await page.mouse.down(); await page.mouse.move(...q, { steps }); await page.mouse.up() },
    async tap(x, y) { await page.mouse.click(...(await this.at(x, y))) },
    async canvas(file) { await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); const d = await page.$eval('canvas', (c) => c.toDataURL('image/png')); const { writeFileSync } = await import('node:fs'); writeFileSync(file, Buffer.from(d.split(',')[1], 'base64')) },
    idle,
  }
  return { browser, page, ui, log }
}
