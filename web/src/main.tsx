import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { startSession } from './api';
import { App } from './App';
import './index.css';

startSession();
// Earlier versions kept the chosen period here; nothing of a session is stored any more.
localStorage.removeItem('period');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
