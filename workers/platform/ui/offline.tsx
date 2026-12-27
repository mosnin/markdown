import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowUpRight, GitBranch, Moon, Sun } from 'lucide-react'
import { Reader } from './map-reader'
import { locator, safePosition, webLink, type Inventory } from './map-model'
const data = JSON.parse(document.getElementById('inventory')!.textContent!) as Inventory
const route = () => safePosition(Object.fromEntries(new URLSearchParams(location.hash.slice(1))))
function Offline() {
  const [position, move] = useState(route)
  const [light, theme] = useState(() => window.matchMedia('(prefers-color-scheme: light)').matches)
  useEffect(() => {
    const change = () => move(route())
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = light ? 'light' : 'dark'
  }, [light])
  return (
    <div className="pm-shell">
      <header className="pm-local-header">
        <h1>
          <GitBranch size={18} aria-hidden="true" />
          Poggle <b>/</b> Product map
        </h1>
        <span>Offline copy · {data.date}</span>
        <button
          className="pm-theme"
          aria-label={light ? 'Switch to dark mode' : 'Switch to light mode'}
          onClick={() => theme(!light)}
        >
          {light ? <Moon size={16} /> : <Sun size={16} />}
        </button>
        <a href={webLink(position)} target="_blank" rel="noopener noreferrer">
          Open Poggle <ArrowUpRight size={14} />
        </a>
      </header>
      <Reader
        data={data}
        position={position}
        go={(next) => {
          location.hash = locator(next)
        }}
        offline
      />
    </div>
  )
}
createRoot(document.getElementById('map')!).render(<Offline />)
