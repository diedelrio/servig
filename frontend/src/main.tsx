import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import '@fontsource-variable/inter'
import './index.css'
import './layout/layout.css'
import App from './App.tsx'
import { AuthProvider } from './auth.tsx'
import { ActivityIndicator } from './Spinner.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <App />
        <ActivityIndicator />
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
)
