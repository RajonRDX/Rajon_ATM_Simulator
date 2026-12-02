import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { engine } from './atm/engine';
import './index.css';

(window as unknown as { __atm?: unknown }).__atm = engine;

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
