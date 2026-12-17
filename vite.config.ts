import { defineConfig } from 'vite';

export default defineConfig({
  base: '/LadderLens/',
  root: '.',
  plugins: [{
    name: 'production-csp',
    apply: 'build',
    // Insert before Vite's module script. Dev mode needs HMR connections.
    transformIndexHtml() {
      return [{
        tag: 'meta',
        injectTo: 'head-prepend',
        attrs: {
          'http-equiv': 'Content-Security-Policy',
          content: [
            "default-src 'none'", "base-uri 'none'", "form-action 'none'",
            "connect-src 'none'", "object-src 'none'", "script-src 'self'",
            "worker-src 'self'", "style-src 'self' 'unsafe-inline'",
            "img-src 'self' blob: data:",
          ].join('; '),
        },
      }];
    },
  }],
  build: {
    outDir: 'dist',
    target: 'es2022',
  },
  worker: {
    format: 'es',
  },
  test: {
    globals: true,
  },
});
