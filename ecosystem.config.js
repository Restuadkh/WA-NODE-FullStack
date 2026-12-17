// PM2 ecosystem untuk WA Manager Controller (backend di root repo).
//
// Controller ini sendiri yang mengatur proses PM2 per device WhatsApp.
// File ini dipakai kalau ingin controller juga dijaga oleh PM2
// (auto restart saat crash / reboot).
//
// Pakai:
//   pm2 start ecosystem.config.js
//   pm2 save
//
// Jangan commit nilai rahasia. Set APP_SECRET lewat environment server
// atau file .env di root repo.

module.exports = {
  apps: [
    {
      name: 'wa-manager-controller',
      cwd: './',
      script: 'src/server.js',
      interpreter: 'node',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '512M',
      watch: false,
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
        TRUST_PROXY: 1,
      },
      error_file: './storage/logs/controller-error.log',
      out_file: './storage/logs/controller-out.log',
      merge_logs: true,
      time: true,
    },
  ],
};
