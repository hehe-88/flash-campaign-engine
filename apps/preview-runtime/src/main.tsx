import React from 'react';
import { createRoot } from 'react-dom/client';
import { PreviewApp } from './PreviewApp.js';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <PreviewApp />
    </React.StrictMode>,
  );
}
