import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  // Alamat backend untuk proxy dev (`/api` -> backend). Bisa dioverride lewat
  // Frontend/.env, mis. VITE_PROXY_TARGET=http://192.168.1.10:3000
  const env = loadEnv(mode, process.cwd(), '');
  const proxyTarget = env.VITE_PROXY_TARGET || 'http://localhost:3000';

  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        '/api': proxyTarget,
      },
    },
  };
});
