import React from 'react'
import { createRoot } from 'react-dom/client'
import { IconoirProvider } from 'iconoir-react'
import App from './App.jsx'
import { ConfirmProvider } from './components/Confirm.jsx'
import './styles.css'

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <IconoirProvider iconProps={{ width: '1.15em', height: '1.15em', strokeWidth: 1.7, 'aria-hidden': true }}>
      <ConfirmProvider>
        <App />
      </ConfirmProvider>
    </IconoirProvider>
  </React.StrictMode>
)

// Keeps the app available when the server is not reachable (public/sw.js). Browsers allow
// service workers only on https:// and http://localhost; elsewhere an open tab still works
// offline, but a reload needs the server.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {})
}
