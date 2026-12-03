import { defineConfig } from 'vite';

// A relative base lets the same static build work at a GitHub Pages
// project path (https://user.github.io/repo/) or at a domain root.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    rolldownOptions: {
      input: { map: 'index.html', renderCheck: 'render-check.html' },
    },
  },
});
