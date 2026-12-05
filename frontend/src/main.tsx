import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { engine } from './atm/engine';
import './index.css';
import './modern.css'; // [atm_modern_touch_v2]

(window as unknown as { __atm?: unknown }).__atm = engine;

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
