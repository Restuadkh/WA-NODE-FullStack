import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Kosongkan folder `dist` sebelum build, TAPI pertahankan file/dotfile milik
 * panel hosting di dalam web root (mis. `.user.ini` dari Baota yang biasanya
 * di-immutable). `emptyOutDir` bawaan Vite akan mencoba menghapus semuanya dan
 * gagal dengan ENOTDIR/EACCES kalau file seperti itu ada.
 */
function cleanDistKeepDotfiles(): Plugin {
  return {
    name: 'clean-dist-keep-dotfiles',
    apply: 'build',
    buildStart() {
      const outDir = path.resolve(process.cwd(), 'dist');
      if (!fs.existsSync(outDir)) return;
      for (const entry of fs.readdirSync(outDir)) {
        if (entry.startsWith('.')) continue;
        fs.rmSync(path.join(outDir, entry), { recursive: true, force: true });
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  // Alamat backend untuk proxy dev (`/api` -> backend). Bisa dioverride lewat
  // Frontend/.env, mis. VITE_PROXY_TARGET=http://192.168.1.10:3000
  const env = loadEnv(mode, process.cwd(), '');
  const proxyTarget = env.VITE_PROXY_TARGET || 'http://localhost:3000';

  return {
    plugins: [react(), cleanDistKeepDotfiles()],
    build: {
      // Pembersihan diurus plugin di atas supaya `.user.ini` tidak ikut terhapus.
      emptyOutDir: false,
    },
    server: {
      port: 5173,
      proxy: {
        '/api': proxyTarget,
      },
    },
  };
});
