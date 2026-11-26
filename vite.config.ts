import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

const API = `http://127.0.0.1:${process.env.UVE_PORT ?? 4317}`;

export default defineConfig({
  root: path.resolve(__dirname, 'src/web'),
  plugins: [react()],
  build: {outDir: path.resolve(__dirname, 'dist/web'), emptyOutDir: true, chunkSizeWarningLimit: 2000},
  server: {
    port: Number(process.env.UVE_WEB_PORT ?? 5173),
    host: '127.0.0.1',
    proxy: {'/api': {target: API, changeOrigin: false}, '/media': API, '/fonts': API},
  },
});
