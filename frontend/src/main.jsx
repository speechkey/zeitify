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
