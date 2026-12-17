# WA Manager Web (frontend)

Frontend React + Vite + Tailwind untuk WA Manager.

Dokumentasi lengkap:

- [`docs/FRONTEND.md`](../docs/FRONTEND.md)
- [`docs/RUN.md`](../docs/RUN.md)

## Menjalankan

```bash
npm install
npm run dev
```

Frontend jalan di:

```text
http://localhost:5173
```

Build production:

```bash
npm run build
npm run preview
```

## Struktur utama

```text
src/
  components/
  lib/
  pages/
```

## Proxy API

Saat development, request `/api` di-proxy ke:

```text
http://localhost:3000
```

Konfigurasi ada di `vite.config.ts`.
