import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const WASM = 'node_modules/@mediapipe/tasks-vision/wasm'
const METRICS_URL = 'https://odml.pa.googleapis.com/v1/log'

/** Serve the MediaPipe runtime from this app rather than Google's CDN. */
function localMediapipe(): Plugin {
  return {
    name: 'local-mediapipe',
    buildStart() {
      mkdirSync('public/mediapipe', { recursive: true })
      for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) cpSync(`${WASM}/${f}`, `public/mediapipe/${f}`)
    },
  }
}

/**
 * MediaPipe Tasks reports usage metrics to Google by default (see "Privacy Notice" in its README)
 * and offers no switch. Point that request at an address the browser cannot reach.
 * If an update moves the URL, fail loudly instead of silently letting metrics through.
 */
function removeMediapipeMetrics(): Plugin {
  return {
    name: 'remove-mediapipe-metrics',
    enforce: 'pre',
    transform(code, id) {
      if (!/tasks-vision[\\/]vision_bundle/.test(id)) return
      if (!code.includes(METRICS_URL)) this.error('MediaPipe metrics URL not found: re-check what the library sends before upgrading.')
      return { code: code.replaceAll(METRICS_URL, 'blocked:metrics'), map: null }
    },
  }
}

/** Second lock: the browser itself refuses any connection that is not to this app. */
function contentSecurityPolicy(): Plugin {
  let dev = false
  return {
    name: 'csp',
    configResolved(c) { dev = c.command === 'serve' && !c.isProduction },
    transformIndexHtml() {
      const csp = [
        "default-src 'self'",
        `script-src 'self' 'wasm-unsafe-eval'${dev ? " 'unsafe-inline'" : ''}`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' blob: data:",
        "font-src 'self' data:",
        `connect-src 'self'${dev ? ' ws://localhost:* ws://127.0.0.1:*' : ''}`,
        "object-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
      ].join('; ')
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: csp }, injectTo: 'head-prepend' as const }]
    },
  }
}

/** Write the offline worker with a list of everything that was built. */
function offline(): Plugin {
  let out = ''
  return {
    name: 'offline',
    apply: 'build',
    configResolved(c) { out = join(c.root, c.build.outDir) },
    closeBundle() {
      const files = readdirSync(out, { recursive: true }).map((f) => join(out, String(f))).filter((f) => statSync(f).isFile() && !f.endsWith('sw.js')).sort()
      const list = Object.fromEntries(files.map((f) => [relative(out, f).replaceAll('\\', '/'), createHash('sha256').update(readFileSync(f)).digest('hex')]))
      const code = readFileSync('pwa/sw.js', 'utf8')
      if (!code.includes('const FILES = {}')) throw new Error('pwa/sw.js has no FILES line to fill in')
      writeFileSync(join(out, 'sw.js'), code.replace('const FILES = {}', `const FILES = ${JSON.stringify(list)}`))
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [localMediapipe(), removeMediapipeMetrics(), contentSecurityPolicy(), react(), offline()],
  // Pre-bundling would skip the transform above.
  optimizeDeps: { exclude: ['@mediapipe/tasks-vision'] },
  build: { chunkSizeWarningLimit: 900 },
})
