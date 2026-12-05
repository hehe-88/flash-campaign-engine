import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { DesignWorkspace } from './design/DesignWorkspace.js';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <DesignWorkspace />
    </StrictMode>,
  );
}
