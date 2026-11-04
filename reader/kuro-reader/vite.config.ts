import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

import { handleFTPProxy } from './server/ftpProxy';
import { handleHttpProxy } from './server/httpProxy';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    {
      name: 'ftp-proxy',
      configureServer(server) {
        server.middlewares.use('/api/ftp', (req, res, next) => {
          handleFTPProxy(req, res, next).catch(next);
        });
      },
    },
    {
      name: 'http-proxy',
      configureServer(server) {
        server.middlewares.use('/api/http-proxy', handleHttpProxy);
      },
    },
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-router-dom'],
          'vendor-zustand': ['zustand'],
          'vendor-jszip': ['jszip'],
          // 听书神经网络引擎(onnxruntime-web 等重依赖),仅在选用时随引擎动态加载
          'vendor-tts': ['@mintplex-labs/piper-tts-web', 'onnxruntime-web'],
        },
        // Supertonic(transformers.js 及其嵌套 onnxruntime 1.31-dev)经动态 import
        // 自动独立成 chunk——绝不并入 vendor-tts，与 piper 的 ort 1.29 各随各的引擎懒加载
      },
    },
  },
});
