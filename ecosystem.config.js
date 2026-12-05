// Konfigurasi PM2 untuk Windows/Linux.
//
// Mode EMBEDDED (default, `WA_ARCH` tidak diset): aplikasi WAJIB berjalan sebagai SATU
// proses (fork, instances: 1) karena instance WhatsApp, socket, dan worker antrean hidup
// di memori proses ini. Jangan memakai "cluster"/menaikkan instances — sesi akan saling
// berebut (connectionReplaced) dan job antrean terkirim ganda.
//
// Mode TERPISAH (`WA_ARCH=separated`): main tetap SATU proses PM2; proses worker
// WhatsApp dijalankan per device (1 worker per device) dan tidak memakai mode "cluster".
//   - `WA_WORKER_TRANSPORT=ipc` (default): worker di-fork otomatis oleh main.
//   - `WA_WORKER_TRANSPORT=ws`: worker dijalankan main sebagai aplikasi PM2 mandiri
//     (`wa-worker-<key>`) dan dihubungi lewat WebSocket.
// Lihat ROADMAP-WORKER.md. Tetap jangan pakai mode "cluster" untuk main.
module.exports = {
  apps: [
    {
      name: "wa-dashboard",
      script: "src/server.js",
      cwd: __dirname,
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: "700M",
      restart_delay: 3000,
      // Beri waktu shutdown untuk menyelesaikan job antrean & menutup socket WA.
      kill_timeout: 20000,
      time: true,
      env: {
        NODE_ENV: "production",
        // WA_ARCH: "separated", // aktifkan arsitektur control + worker (1 worker/device)
      },
    },
  ],
};
