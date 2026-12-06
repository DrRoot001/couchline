import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        popup: 'popup.html',
        room: 'room.html',
        chat: 'chat.html',
        // content scripts must only use `import type`, so each builds to one classic-script-safe file
        content: 'src/content.ts',
        'netflix-main': 'src/netflix-main.ts',
      },
      output: { entryFileNames: '[name].js' },
    },
  },
});
