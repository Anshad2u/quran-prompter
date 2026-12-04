import { defineConfig } from 'vite'

// Quran Prompter is served from GitHub Pages at https://anshad2u.github.io/quran-prompter/
export default defineConfig({
  base: '/quran-prompter/',
  build: {
    // the SDK's Node-only modules are never loaded in a browser (Quran Lab web reference)
    rollupOptions: { external: [/^node:/] },
  },
  optimizeDeps: { exclude: ['@quran-lab/tajweedformer'] },
})
