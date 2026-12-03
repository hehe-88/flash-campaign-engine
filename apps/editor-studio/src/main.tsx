import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { CanvasSandboxApp } from './canvas/CanvasSandboxApp.js';
import { StudioWorkbench } from './workbench/StudioWorkbench.js';

const params = new URLSearchParams(window.location.search);
const isCanvasSandbox = params.get('canvas') === '1';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>{isCanvasSandbox ? <CanvasSandboxApp /> : <StudioWorkbench />}</StrictMode>,
  );
}
