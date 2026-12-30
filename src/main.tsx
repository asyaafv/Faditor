import { createRoot } from 'react-dom/client'
import '@fontsource-variable/nunito/wght.css'
import './styles.css'
import { App } from './App'

createRoot(document.getElementById('root')!).render(<App />)

// Only the built app keeps an offline copy; while developing it would serve stale files.
if (import.meta.env.PROD && 'serviceWorker' in navigator) addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('No offline copy:', e)) })
