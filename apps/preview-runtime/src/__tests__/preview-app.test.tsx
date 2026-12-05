import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PreviewApp } from '../PreviewApp.js';

describe('preview-runtime sandbox app', () => {
  it('renders waiting state safely under SSR', () => {
    const html = renderToStaticMarkup(
      React.createElement(PreviewApp, { allowedStudioOrigin: 'https://studio.example.com' }),
    );
    expect(html).toContain('预览沙箱已就绪');
  });

  it('ships strict CSP header in nginx.conf', () => {
    const nginxConf = readFileSync(join(process.cwd(), 'nginx.conf'), 'utf8');
    expect(nginxConf).toContain("default-src 'none'");
    expect(nginxConf).toContain('frame-ancestors');
    expect(nginxConf).toContain('X-Content-Type-Options "nosniff"');
  });
});
