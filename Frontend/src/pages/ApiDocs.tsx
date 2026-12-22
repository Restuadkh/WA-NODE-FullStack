import { Fragment, useState } from 'react';
import { API_BASE_URL } from '../lib/api';

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

type ParamDoc = {
  name: string;
  in: 'path' | 'query' | 'body' | 'form-data';
  required?: boolean;
  desc: string;
};

type EndpointDoc = {
  method: Method;
  path: string;
  desc: string;
  group: string;
  auth?: string;
  scope?: string;
  notes?: string;
  params?: ParamDoc[];
  request?: string;
  response?: string;
  errors?: string[];
};

const BASE_URL = API_BASE_URL || 'http://localhost:3000';

const endpoints: EndpointDoc[] = [
  // ================= AUTH =================
  {
    method: 'POST',
    path: '/api/v1/auth/login',
    desc: 'Login user untuk mendapatkan JWT.',
    group: 'Auth',
    auth: 'Publik',
    params: [
      { name: 'email', in: 'body', required: true, desc: 'Email user.' },
      { name: 'password', in: 'body', required: true, desc: 'Password user.' },
    ],
    request: `curl -X POST ${BASE_URL}/api/v1/auth/login \\
  -H "Content-Type: application/json" \\
  -d '{"email":"admin@wa.local","password":"rahasia123"}'`,
    response: `{
  "token": "eyJhbGciOiJIUzI1NiIs...",
  "user": {
    "id": "u_xxx",
    "name": "Super Admin",
    "email": "admin@wa.local",
    "role": "admin"
  }
}`,
    errors: ['401 INVALID_CREDENTIALS', '403 USER_PENDING / USER_INACTIVE'],
  },
  {
    method: 'POST',
    path: '/api/v1/auth/register',
    desc: 'Registrasi user baru. Akun berstatus pending sampai disetujui admin.',
    group: 'Auth',
    auth: 'Publik',
    params: [
      { name: 'name', in: 'body', required: true, desc: 'Nama lengkap.' },
      { name: 'email', in: 'body', required: true, desc: 'Email unik.' },
      { name: 'password', in: 'body', required: true, desc: 'Minimal 6 karakter.' },
    ],
    request: `curl -X POST ${BASE_URL}/api/v1/auth/register \\
  -H "Content-Type: application/json" \\
  -d '{"name":"Alya","email":"alya@team.local","password":"rahasia123"}'`,
    response: `{
  "item": {
    "id": "u_xxx",
    "name": "Alya",
    "email": "alya@team.local",
    "role": "member",
    "status": "pending"
  },
  "note": "Akun menunggu persetujuan admin."
}`,
    errors: ['400 INVALID_PAYLOAD', '409 EMAIL_CONFLICT'],
  },
  {
    method: 'GET',
    path: '/api/v1/auth/me',
    desc: 'Data user yang sedang login.',
    group: 'Auth',
    auth: 'JWT',
    request: `curl ${BASE_URL}/api/v1/auth/me \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "user": { "id": "u_xxx", "name": "Super Admin", "email": "admin@wa.local", "role": "admin" } }`,
  },
  {
    method: 'POST',
    path: '/api/v1/auth/logout',
    desc: 'Logout (JWT bersifat stateless; frontend menghapus token).',
    group: 'Auth',
    auth: 'JWT',
    request: `curl -X POST ${BASE_URL}/api/v1/auth/logout \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "ok": true }`,
  },
  {
    method: 'GET',
    path: '/api/v1/health',
    desc: 'Health check controller: status DB dan PM2.',
    group: 'Auth',
    auth: 'Publik',
    request: `curl ${BASE_URL}/api/v1/health`,
    response: `{
  "status": "ok",
  "db": "up",
  "pm2": "up",
  "uptime": 1234,
  "timestamp": "2026-12-17T03:30:00.000Z"
}`,
  },

  // ================= DEVICES =================
  {
    method: 'GET',
    path: '/api/v1/devices',
    desc: 'Daftar device yang bisa diakses user (admin: semua, member: miliknya/shared). Bisa dipakai JWT atau API token scope devices:read.',
    group: 'Device',
    auth: 'JWT / API token (devices:read)',
    params: [
      { name: 'page', in: 'query', desc: 'Halaman, default 1.' },
      { name: 'limit', in: 'query', desc: 'Jumlah per halaman, default 20, max 100.' },
    ],
    request: `curl "${BASE_URL}/api/v1/devices?page=1&limit=20" \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{
  "items": [
    {
      "id": "d_mxoxk9knciepsu",
      "name": "WA-Test-01",
      "pm_name": "wa-wa-test-01",
      "number": "6281234567890",
      "port": 3101,
      "token": "12312412... (hanya admin/owner)",
      "auto_start": 1,
      "webhook1": null,
      "wbtoken1": null,
      "webhook2": null,
      "wbtoken2": null,
      "owner_user_id": "u_xxx",
      "shared_with_user_id": null
    }
  ],
  "total": 1,
  "page": 1,
  "limit": 20
}`,
  },
  {
    method: 'GET',
    path: '/api/v1/devices/:id',
    desc: 'Detail satu device. Token device hanya dikembalikan lewat JWT admin/owner (API token tidak pernah menerima token device).',
    group: 'Device',
    auth: 'JWT / API token (devices:read)',
    params: [{ name: 'id', in: 'path', required: true, desc: 'ID device, mis. d_mxoxk9knciepsu.' }],
    request: `curl ${BASE_URL}/api/v1/devices/d_mxoxk9knciepsu \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "item": { "id": "d_mxoxk9knciepsu", "name": "WA-Test-01", "port": 3101, "token": "..." } }`,
    errors: ['403 DEVICE_FORBIDDEN', '404 DEVICE_NOT_FOUND'],
  },
  {
    method: 'POST',
    path: '/api/v1/devices',
    desc: 'Tambah device baru. Token device opsional (dibuat otomatis jika kosong).',
    group: 'Device',
    auth: 'JWT',
    params: [
      { name: 'name', in: 'body', required: true, desc: 'Nama device unik.' },
      { name: 'number', in: 'body', required: true, desc: 'Nomor WhatsApp, mis. 6281234567890.' },
      { name: 'port', in: 'body', required: true, desc: 'Port lokal 1024-65535, unik.' },
      { name: 'token', in: 'body', desc: 'Token device; kosongkan untuk dibuat otomatis.' },
      { name: 'pmName', in: 'body', desc: 'Nama proses PM2; default wa-<nama>.' },
      { name: 'webhook1', in: 'body', desc: 'URL webhook slot 1 (kosong = nonaktif).' },
      { name: 'wbtoken1', in: 'body', desc: 'Secret HMAC untuk slot 1 (disarankan diisi).' },
      { name: 'webhook2', in: 'body', desc: 'URL webhook slot 2 (kosong = nonaktif).' },
      { name: 'wbtoken2', in: 'body', desc: 'Secret HMAC untuk slot 2.' },
      { name: 'autoStart', in: 'body', desc: 'true untuk menjalankan otomatis saat controller start.' },
      { name: 'ownerUserId', in: 'body', desc: 'Khusus admin: assign owner lain.' },
      { name: 'sharedWithUserId', in: 'body', desc: 'ID user yang di-share (maks. 1).' },
    ],
    request: `curl -X POST ${BASE_URL}/api/v1/devices \\
  -H "Authorization: Bearer $TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{
    "name": "WA-Order-01",
    "number": "6281234567890",
    "port": 3102,
    "autoStart": true,
    "webhook1": "https://contoh.com/webhook"
  }'`,
    response: `{
  "item": {
    "id": "d_xxx",
    "name": "WA-Order-01",
    "pm_name": "wa-wa-order-01",
    "number": "6281234567890",
    "port": 3102,
    "token": "wa_...",
    "auto_start": 1
  }
}`,
    errors: ['400 INVALID_PAYLOAD / INVALID_PORT / INVALID_SHARE', '409 NAME_CONFLICT / PORT_CONFLICT / PM_NAME_CONFLICT'],
  },
  {
    method: 'PATCH',
    path: '/api/v1/devices/:id',
    desc: 'Edit config device. Field yang tidak dikirim tidak berubah; token kosong = token lama dipakai.',
    group: 'Device',
    auth: 'JWT (admin/owner)',
    params: [
      { name: 'id', in: 'path', required: true, desc: 'ID device.' },
      { name: 'name / number / port / pmName', in: 'body', desc: 'Field yang ingin diubah.' },
      { name: 'token', in: 'body', desc: 'Token device baru; kosongkan untuk mempertahankan yang lama.' },
      { name: 'webhook1 / wbtoken1 / webhook2 / wbtoken2', in: 'body', desc: 'Config webhook per slot; field yang tidak dikirim dipertahankan.' },
      { name: 'autoStart', in: 'body', desc: 'Boolean.' },
      { name: 'sharedWithUserId', in: 'body', desc: 'ID user shared atau null untuk melepas.' },
    ],
    request: `curl -X PATCH ${BASE_URL}/api/v1/devices/d_xxx \\
  -H "Authorization: Bearer $TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"WA-Order-01","webhook1":"https://contoh.com/hook","wbtoken1":"TOKEN_HOOK"}'`,
    response: `{ "item": { "id": "d_xxx", "name": "WA-Order-01", "webhook1": "https://contoh.com/hook", "wbtoken1": "TOKEN_HOOK", "token": "..." } }`,
    errors: ['403 DEVICE_FORBIDDEN', '409 PORT_CONFLICT'],
  },
  {
    method: 'DELETE',
    path: '/api/v1/devices/:id',
    desc: 'Hapus device beserta proses PM2 dan data pesan/antreannya.',
    group: 'Device',
    auth: 'JWT (admin/owner)',
    params: [{ name: 'id', in: 'path', required: true, desc: 'ID device.' }],
    request: `curl -X DELETE ${BASE_URL}/api/v1/devices/d_xxx \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "ok": true }`,
  },
  {
    method: 'POST',
    path: '/api/v1/devices/:id/start',
    desc: 'Start proses PM2 device (memulai koneksi WhatsApp).',
    group: 'Device',
    auth: 'JWT / API token (devices:control)',
    params: [{ name: 'id', in: 'path', required: true, desc: 'ID device.' }],
    request: `curl -X POST ${BASE_URL}/api/v1/devices/d_xxx/start \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "ok": true, "status": "online" }`,
  },
  {
    method: 'POST',
    path: '/api/v1/devices/:id/stop',
    desc: 'Stop proses PM2 device.',
    group: 'Device',
    auth: 'JWT / API token (devices:control)',
    params: [{ name: 'id', in: 'path', required: true, desc: 'ID device.' }],
    request: `curl -X POST ${BASE_URL}/api/v1/devices/d_xxx/stop \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "ok": true, "status": "stopped" }`,
  },
  {
    method: 'POST',
    path: '/api/v1/devices/:id/restart',
    desc: 'Restart proses PM2 device.',
    group: 'Device',
    auth: 'JWT / API token (devices:control)',
    params: [{ name: 'id', in: 'path', required: true, desc: 'ID device.' }],
    request: `curl -X POST ${BASE_URL}/api/v1/devices/d_xxx/restart \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "ok": true, "status": "online" }`,
  },
  {
    method: 'GET',
    path: '/api/v1/devices/:id/process',
    desc: 'Status proses PM2 device (status, pid, CPU, RAM, uptime).',
    group: 'Device',
    auth: 'JWT / API token (devices:read)',
    params: [{ name: 'id', in: 'path', required: true, desc: 'ID device.' }],
    request: `curl ${BASE_URL}/api/v1/devices/d_xxx/process \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "status": { "status": "online", "pid": 12345, "pmId": 2, "cpu": 1.2, "ram": 52344832, "uptime": 3600000 } }`,
  },

  // ================= WHATSAPP =================
  {
    method: 'GET',
    path: '/api/v1/devices/:id/wa/status',
    desc: 'Status koneksi WhatsApp device (terpisah dari status PM2).',
    group: 'WhatsApp',
    auth: 'JWT',
    params: [{ name: 'id', in: 'path', required: true, desc: 'ID device.' }],
    request: `curl ${BASE_URL}/api/v1/devices/d_xxx/wa/status \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "wa": { "status": "connected", "qr": null, "pairingCode": null, "number": "6281234567890" } }`,
  },
  {
    method: 'POST',
    path: '/api/v1/devices/:id/wa/qr',
    desc: 'Minta QR terbaru untuk pairing WhatsApp.',
    group: 'WhatsApp',
    auth: 'JWT',
    params: [{ name: 'id', in: 'path', required: true, desc: 'ID device.' }],
    request: `curl -X POST ${BASE_URL}/api/v1/devices/d_xxx/wa/qr \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "status": "waiting_qr", "qr": "2@abc...", "pairingCode": null }`,
  },
  {
    method: 'POST',
    path: '/api/v1/devices/:id/wa/pairing',
    desc: 'Minta kode pairing 8 digit sebagai alternatif scan QR.',
    group: 'WhatsApp',
    auth: 'JWT',
    params: [
      { name: 'id', in: 'path', required: true, desc: 'ID device.' },
      { name: 'number', in: 'body', required: true, desc: 'Nomor WhatsApp (digit, 8-15 karakter), mis. 6281234567890.' },
    ],
    request: `curl -X POST ${BASE_URL}/api/v1/devices/d_xxx/wa/pairing \\
  -H "Authorization: Bearer $TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"number":"6281234567890"}'`,
    response: `{ "status": "pairing", "pairingCode": "ABCD1234" }`,
    notes: 'Buka WhatsApp di HP → Perangkat Tertaut → Tautkan perangkat → Tautkan dengan nomor telepon, lalu masukkan kode.',
  },
  {
    method: 'POST',
    path: '/api/v1/devices/:id/wa/logout',
    desc: 'Logout sesi WhatsApp device (perlu pairing ulang).',
    group: 'WhatsApp',
    auth: 'JWT',
    params: [{ name: 'id', in: 'path', required: true, desc: 'ID device.' }],
    request: `curl -X POST ${BASE_URL}/api/v1/devices/d_xxx/wa/logout \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "ok": true }`,
  },
  {
    method: 'GET',
    path: '/api/v1/devices/:id/wa/lid-map',
    desc: 'Mapping LID ↔ nomor asli + nama notify/kontak (per device).',
    group: 'WhatsApp',
    auth: 'JWT',
    params: [
      { name: 'id', in: 'path', required: true, desc: 'ID device.' },
      { name: 'lid', in: 'query', desc: 'Filter LID (boleh JID @lid).' },
      { name: 'number', in: 'query', desc: 'Filter nomor (boleh JID @s.whatsapp.net).' },
      { name: 'q', in: 'query', desc: 'Cari di lid, nomor, notify_name, contact_name.' },
      { name: 'limit', in: 'query', desc: 'Default 200, max 1000.' },
    ],
    request: `curl "${BASE_URL}/api/v1/devices/d_xxx/wa/lid-map?q=628" \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{
  "total": 1,
  "items": [
    {
      "id": 12,
      "lid": "250546934001670",
      "lidJid": "250546934001670@lid",
      "number": "6289671533195",
      "numberJid": "6289671533195@s.whatsapp.net",
      "name": "Restu Adimas Kh",
      "contactName": null,
      "notifyName": "Restu Adimas Kh",
      "updated_at": "2026-12-17 03:18:06"
    }
  ]
}`,
  },

  // ================= MESSAGES =================
  {
    method: 'POST',
    path: '/api/v1/messages/text',
    desc: 'Kirim pesan teks lewat antrean (async). Response 202 dengan status pending.',
    group: 'Pesan',
    auth: 'JWT atau API Token',
    scope: 'messages:send',
    params: [
      { name: 'deviceId', in: 'body', required: true, desc: 'ID device pengirim.' },
      { name: 'chatId', in: 'body', desc: 'JID tujuan penuh: 628xxx@s.whatsapp.net, 123...@lid, atau 120363...@g.us.' },
      { name: 'number', in: 'body', desc: 'Alternatif tujuan berupa nomor saja, mis. 6281234567890.' },
      { name: 'text', in: 'body', required: true, desc: 'Isi pesan.' },
      { name: 'replyToId', in: 'body', desc: 'Opsional: ID pesan lokal (dari daftar pesan di chat yang sama) yang mau dikutip/dibalas.' },
      { name: 'idempotencyKey', in: 'body', desc: 'Opsional, harus unik per pesan. Key sama + payload sama = replay pesan lama; key sama + payload beda = 409 IDEMPOTENCY_CONFLICT.' },
    ],
    request: `curl -X POST ${BASE_URL}/api/v1/messages/text \\
  -H "Authorization: Bearer $API_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{
    "deviceId": "d_mxoxk9knciepsu",
    "chatId": "6281234567890@s.whatsapp.net",
    "text": "Halo dari REST API",
    "idempotencyKey": "order-1234"
  }'`,
    response: `{
  "id": "m_xxx",
  "deviceId": "d_mxoxk9knciepsu",
  "number": "6281234567890",
  "chatId": "6281234567890@s.whatsapp.net",
  "jid": "6281234567890@s.whatsapp.net",
  "chatid": null,
  "waMessageId": null,
  "status": "pending",
  "idempotentReplay": false,
  "note": "Pesan masuk antrean. Status nanti update ke sent/delivered/read."
}`,
    notes:
      'Gunakan JID grup (…@g.us) untuk mengirim ke grup. Cek status via GET /api/v1/messages/:id atau GET /api/v1/messages?chatid=<ID pesan WA>. Isi replyToId dengan ID pesan lokal dari chat yang sama untuk membuat balasan yang mengutip pesan (quote/reply seperti WhatsApp). Setelah terkirim, chatid/waMessageId berisi ID pesan WhatsApp (format 3EB0..., sama dengan data.id di webhook).',
    errors: [
      '400 INVALID_PAYLOAD / REPLY_NOT_FOUND / REPLY_CHAT_MISMATCH / REPLY_NOT_SENT',
      '401 UNAUTHORIZED',
      '403 DEVICE_FORBIDDEN / scope tidak cukup',
      '409 IDEMPOTENCY_CONFLICT (idempotencyKey sudah dipakai untuk pesan lain)'
    ],
  },
  {
    method: 'POST',
    path: '/api/v1/messages/media',
    desc: 'Kirim media (image/video/audio/document) lewat antrean. Body multipart/form-data.',
    group: 'Pesan',
    auth: 'JWT atau API Token',
    scope: 'messages:send',
    params: [
      { name: 'deviceId', in: 'form-data', required: true, desc: 'ID device pengirim.' },
      { name: 'chatId / number', in: 'form-data', required: true, desc: 'Tujuan (JID penuh atau nomor).' },
      { name: 'type', in: 'form-data', required: true, desc: 'image | video | audio | document.' },
      { name: 'file', in: 'form-data', required: true, desc: 'File media, maksimal default 25 MB.' },
      { name: 'caption', in: 'form-data', desc: 'Caption opsional.' },
      { name: 'replyToId', in: 'form-data', desc: 'Opsional: ID pesan lokal di chat yang sama untuk dikutip/dibalas.' },
      { name: 'idempotencyKey', in: 'form-data', desc: 'Opsional.' },
    ],
    request: `curl -X POST ${BASE_URL}/api/v1/messages/media \\
  -H "Authorization: Bearer $API_TOKEN" \\
  -F "deviceId=d_mxoxk9knciepsu" \\
  -F "chatId=6281234567890@s.whatsapp.net" \\
  -F "type=image" \\
  -F "caption=Foto produk" \\
  -F "file=@C:/path/foto.jpg"`,
    response: `{
  "id": "m_xxx",
  "deviceId": "d_mxoxk9knciepsu",
  "number": "6281234567890",
  "chatId": "6281234567890@s.whatsapp.net",
  "jid": "6281234567890@s.whatsapp.net",
  "chatid": null,
  "waMessageId": null,
  "type": "image",
  "status": "pending",
  "media": {
    "mediaPath": "media/d_xxx/xxx.jpg",
    "mediaMime": "image/jpeg",
    "mediaSize": 84213,
    "fileName": "foto.jpg"
  },
  "note": "Pesan media masuk antrean. Status nanti update ke sent/delivered/read."
}`,
    notes:
      'Di Postman pilih Body → form-data dan biarkan Content-Type diatur otomatis (jangan diset manual). replyToId membuat balasan mengutip pesan, sama seperti fitur reply WhatsApp.',
    errors: [
      '400 INVALID_PAYLOAD / MEDIA_REQUIRED / REPLY_NOT_FOUND / REPLY_CHAT_MISMATCH / REPLY_NOT_SENT',
      '413 FILE_TOO_LARGE'
    ],
  },
  {
    method: 'GET',
    path: '/api/v1/messages',
    desc: 'Daftar pesan dengan filter. Hasil menyertakan display_number & display_name (nama kontak/grup). Untuk chat grup/newsletter, field sender_display_name & sender_display_number berisi nama + nomor pengirim (beserta sender_jid/sender_number/sender_lid/sender_name mentah). Pesan tanpa isi (tanpa teks, caption, dan media) tidak ditampilkan secara default.',
    group: 'Pesan',
    auth: 'JWT atau API Token',
    scope: 'messages:read',
    params: [
      { name: 'deviceId', in: 'query', desc: 'Filter device.' },
      { name: 'chatId', in: 'query', desc: 'Filter percakapan (JID penuh; URL-encode, mis. 120363…%40g.us).' },
      { name: 'chatid', in: 'query', desc: 'Filter ID pesan WhatsApp (format 3EB0..., sama dengan wa_message_id) atau ID internal pesan.' },
      { name: 'number', in: 'query', desc: 'Filter nomor.' },
      { name: 'status', in: 'query', desc: 'pending | sent | delivered | read | failed.' },
      { name: 'page', in: 'query', desc: 'Default 1.' },
      { name: 'limit', in: 'query', desc: 'Default 20, max 500.' },
      { name: 'order', in: 'query', desc: 'asc atau desc (default desc).' },
      { name: 'includeEmpty', in: 'query', desc: 'Isi 1 untuk ikut menampilkan pesan kosong (debug).' },
    ],
    request: `curl "${BASE_URL}/api/v1/messages?deviceId=d_mxoxk9knciepsu&chatId=6281234567890%40s.whatsapp.net&limit=50&order=asc" \\
  -H "Authorization: Bearer $API_TOKEN"`,
    response: `{
  "items": [
    {
      "id": "m_xxx",
      "device_id": "d_mxoxk9knciepsu",
      "wa_message_id": "3EB0...",
      "number": "6281234567890",
      "chat_id": "6281234567890@s.whatsapp.net",
      "chatid": "3EB0...",
      "jid": "6281234567890@s.whatsapp.net",
      "from_me": true,
      "direction": "out",
      "source": "rest_api",
      "type": "text",
      "body": "Halo dari REST API",
      "status": "sent",
      "display_number": "6281234567890",
      "display_name": "Budi Santoso",
      "sender_display_number": null,
      "sender_display_name": null,
      "sender_jid": null,
      "sender_number": null,
      "sender_lid": null,
      "sender_name": null,
      "created_at": "2026-12-17 03:30:00"
    }
  ],
  "total": 1,
  "page": 1,
  "limit": 50
}`,
  },
  {
    method: 'GET',
    path: '/api/v1/messages/conversations',
    desc: 'Ringkasan percakapan unik (pesan terakhir + jumlah pesan) untuk daftar chat. Thread dengan nomor sama (PN dan @lid yang sudah dipetakan) digabung jadi satu percakapan kanonik.',
    group: 'Pesan',
    auth: 'JWT atau API Token',
    scope: 'messages:read',
    params: [
      { name: 'deviceId', in: 'query', desc: 'Filter device.' },
      { name: 'limit', in: 'query', desc: 'Default 200, max 500.' },
      { name: 'includeEmpty', in: 'query', desc: 'Isi 1 untuk ikut menghitung pesan kosong (debug).' },
    ],
    request: `curl "${BASE_URL}/api/v1/messages/conversations?deviceId=d_mxoxk9knciepsu" \\
  -H "Authorization: Bearer $API_TOKEN"`,
    response: `{
  "items": [
    {
      "chatId": "6289671533195@s.whatsapp.net",
      "number": "6289671533195",
      "displayNumber": "6289671533195",
      "displayName": "Restu Adimas Kh",
      "last": { "id": "m_xxx", "body": "halo", "direction": "in", "created_at": "..." },
      "count": 12
    }
  ],
  "total": 1
}`,
  },
  {
    method: 'GET',
    path: '/api/v1/messages/summary',
    desc: 'Ringkasan jumlah pesan: total, masuk, keluar, pending, gagal.',
    group: 'Pesan',
    auth: 'JWT atau API Token',
    scope: 'messages:read',
    params: [
      { name: 'deviceId', in: 'query', desc: 'Filter device.' },
      { name: 'includeEmpty', in: 'query', desc: 'Isi 1 untuk ikut menghitung pesan kosong (debug).' },
    ],
    request: `curl "${BASE_URL}/api/v1/messages/summary?deviceId=d_mxoxk9knciepsu" \\
  -H "Authorization: Bearer $API_TOKEN"`,
    response: `{ "total": 42, "masuk": 20, "keluar": 22, "pending": 0, "gagal": 1 }`,
  },
  {
    method: 'GET',
    path: '/api/v1/messages/:id',
    desc: 'Detail satu pesan (cek status kirim: pending → sent → delivered → read).',
    group: 'Pesan',
    auth: 'JWT atau API Token',
    scope: 'messages:read',
    params: [{ name: 'id', in: 'path', required: true, desc: 'ID pesan.' }],
    request: `curl ${BASE_URL}/api/v1/messages/m_xxx \\
  -H "Authorization: Bearer $API_TOKEN"`,
    response: `{ "item": { "id": "m_xxx", "status": "delivered", "wa_message_id": "3EB0...", "ack_at": "2026-12-17 03:31:00" } }`,
    errors: ['404 MESSAGE_NOT_FOUND'],
  },
  {
    method: 'GET',
    path: '/api/v1/media/:messageId',
    desc: 'Download/stream media milik pesan. Token bisa lewat query ?token= agar bisa dipakai tag <img>/<video>.',
    group: 'Pesan',
    auth: 'JWT atau API Token (query token)',
    scope: 'messages:read',
    params: [
      { name: 'messageId', in: 'path', required: true, desc: 'ID pesan yang punya media.' },
      { name: 'token', in: 'query', desc: 'JWT/API token (alternatif header Authorization).' },
    ],
    request: `curl "${BASE_URL}/api/v1/media/m_xxx?token=$TOKEN" -o foto.jpg`,
    response: `Binary file (Content-Type sesuai media_mime, mis. image/jpeg).`,
    errors: ['404 MESSAGE_NOT_FOUND / MEDIA_NOT_FOUND'],
  },

  // ================= LOG & AUDIT =================
  {
    method: 'GET',
    path: '/api/v1/logs',
    desc: 'Logs terstruktur dengan filter dan pagination.',
    group: 'Log & Audit',
    auth: 'JWT atau API Token',
    scope: 'logs:read',
    params: [
      { name: 'deviceId', in: 'query', desc: 'Filter device (member dibatasi device yang diakses).' },
      { name: 'level', in: 'query', desc: 'INFO | WARN | ERROR.' },
      { name: 'source', in: 'query', desc: 'controller | device | pm2 | baileys | webhook | retention.' },
      { name: 'category', in: 'query', desc: 'audit | message | connection | webhook | dll.' },
      { name: 'q', in: 'query', desc: 'Cari di message/detail.' },
      { name: 'from / to', in: 'query', desc: 'Filter rentang waktu (UTC).' },
      { name: 'page / limit', in: 'query', desc: 'Default 1 / 20, limit max 200.' },
    ],
    request: `curl "${BASE_URL}/api/v1/logs?deviceId=d_mxoxk9knciepsu&level=INFO&page=1&limit=20" \\
  -H "Authorization: Bearer $API_TOKEN"`,
    response: `{
  "items": [
    {
      "id": "l_xxx",
      "device_id": "d_mxoxk9knciepsu",
      "level": "INFO",
      "source": "device",
      "category": "message",
      "message": "Pesan masuk dari 6281234567890",
      "detail": "{\\"type\\":\\"text\\"}",
      "created_at": "2026-12-17 03:30:00",
      "deviceName": "WA-Test-01"
    }
  ],
  "total": 1,
  "page": 1,
  "limit": 20
}`,
  },
  {
    method: 'GET',
    path: '/api/v1/logs/stream',
    desc: 'Stream log realtime (Server-Sent Events). Dipakai halaman Logs.',
    group: 'Log & Audit',
    auth: 'Query token (EventSource tidak bisa kirim header)',
    scope: 'logs:read',
    params: [
      { name: 'token', in: 'query', required: true, desc: 'JWT atau API token.' },
      { name: 'deviceId / level / source / category', in: 'query', desc: 'Filter opsional.' },
    ],
    request: `curl -N "${BASE_URL}/api/v1/logs/stream?token=$TOKEN&level=ERROR"`,
    response: `Content-Type: text/event-stream

data: {"id":"l_xxx","level":"ERROR","message":"..."}

data: {"id":"l_yyy","level":"INFO","message":"..."}`,
    notes: 'Koneksi tetap terbuka; setiap baris log baru dikirim sebagai event SSE.',
  },
  {
    method: 'GET',
    path: '/api/v1/audit',
    desc: 'Audit log aktivitas user (khusus admin).',
    group: 'Log & Audit',
    auth: 'JWT atau API Token (admin)',
    params: [
      { name: 'userId', in: 'query', desc: 'Filter user.' },
      { name: 'deviceId', in: 'query', desc: 'Filter device.' },
      { name: 'action', in: 'query', desc: 'Filter aksi (LIKE), mis. device.create.' },
      { name: 'from / to', in: 'query', desc: 'Rentang waktu.' },
      { name: 'page / limit', in: 'query', desc: 'Default 1 / 20, max 200.' },
    ],
    request: `curl "${BASE_URL}/api/v1/audit?action=device.create&page=1&limit=20" \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{
  "items": [
    {
      "id": "a_xxx",
      "user_id": "u_xxx",
      "device_id": "d_xxx",
      "action": "device.create",
      "detail": "{\\"name\\":\\"WA-Order-01\\"}",
      "ip": "127.0.0.1",
      "created_at": "2026-12-17 03:29:00",
      "userName": "Super Admin",
      "deviceName": "WA-Order-01"
    }
  ],
  "total": 1,
  "page": 1,
  "limit": 20
}`,
    errors: ['403 FORBIDDEN (bukan admin)'],
  },

  // ================= USERS =================
  {
    method: 'GET',
    path: '/api/v1/users',
    desc: 'Daftar semua user (khusus admin).',
    group: 'User',
    auth: 'JWT atau API Token (admin)',
    request: `curl ${BASE_URL}/api/v1/users \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "items": [{ "id": "u_xxx", "name": "Alya", "email": "alya@team.local", "role": "member", "status": "active" }], "total": 1 }`,
  },
  {
    method: 'GET',
    path: '/api/v1/users/shareable',
    desc: 'Daftar user aktif yang bisa di-share device (selain user login).',
    group: 'User',
    auth: 'JWT',
    request: `curl ${BASE_URL}/api/v1/users/shareable \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "items": [{ "id": "u_yyy", "name": "Alya", "email": "alya@team.local", "role": "member" }], "total": 1 }`,
  },
  {
    method: 'POST',
    path: '/api/v1/users',
    desc: 'Buat user baru (khusus admin).',
    group: 'User',
    auth: 'JWT atau API Token (admin)',
    params: [
      { name: 'name', in: 'body', required: true, desc: 'Nama.' },
      { name: 'email', in: 'body', required: true, desc: 'Email unik.' },
      { name: 'password', in: 'body', required: true, desc: 'Minimal 6 karakter.' },
      { name: 'role', in: 'body', desc: 'admin atau member (default member).' },
    ],
    request: `curl -X POST ${BASE_URL}/api/v1/users \\
  -H "Authorization: Bearer $TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"Alya","email":"alya@team.local","password":"rahasia123","role":"member"}'`,
    response: `{ "item": { "id": "u_xxx", "name": "Alya", "email": "alya@team.local", "role": "member", "status": "active" } }`,
    errors: ['409 EMAIL_CONFLICT'],
  },
  {
    method: 'PATCH',
    path: '/api/v1/users/:id',
    desc: 'Ubah data user: nama, email, role, status, atau password.',
    group: 'User',
    auth: 'JWT atau API Token (admin)',
    params: [
      { name: 'id', in: 'path', required: true, desc: 'ID user.' },
      { name: 'name / email / role / status / password', in: 'body', desc: 'Field yang diubah (status: active | inactive | pending).' },
    ],
    request: `curl -X PATCH ${BASE_URL}/api/v1/users/u_xxx \\
  -H "Authorization: Bearer $TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"status":"active","role":"member"}'`,
    response: `{ "item": { "id": "u_xxx", "name": "Alya", "status": "active" } }`,
  },
  {
    method: 'POST',
    path: '/api/v1/users/:id/approve',
    desc: 'Setujui pendaftaran user → status active.',
    group: 'User',
    auth: 'JWT atau API Token (admin)',
    params: [{ name: 'id', in: 'path', required: true, desc: 'ID user.' }],
    request: `curl -X POST ${BASE_URL}/api/v1/users/u_xxx/approve \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "item": { "id": "u_xxx", "status": "active" } }`,
  },
  {
    method: 'POST',
    path: '/api/v1/users/:id/reject',
    desc: 'Tolak pendaftaran user → status inactive.',
    group: 'User',
    auth: 'JWT atau API Token (admin)',
    params: [{ name: 'id', in: 'path', required: true, desc: 'ID user.' }],
    request: `curl -X POST ${BASE_URL}/api/v1/users/u_xxx/reject \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "item": { "id": "u_xxx", "status": "inactive" } }`,
  },

  // ================= API TOKEN =================
  {
    method: 'GET',
    path: '/api/v1/api-tokens',
    desc: 'Daftar API token milik user (admin melihat semua). Raw token tidak ikut; field has_key menandai token yang key-nya bisa di-reveal.',
    group: 'API Token',
    auth: 'JWT',
    request: `curl ${BASE_URL}/api/v1/api-tokens \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "items": [{ "id": "tok_xxx", "name": "Postman", "token_hint": "wa_1234••••abcd", "has_key": true, "scopes": "[\\"messages:send\\"]", "revoked_at": null }], "total": 1 }`,
  },
  {
    method: 'GET',
    path: '/api/v1/api-tokens/:id/reveal',
    desc: 'Lihat raw token yang sudah ada (pemilik token atau admin). Token didekripsi ulang dari penyimpanan terenkripsi.',
    group: 'API Token',
    auth: 'JWT',
    params: [{ name: 'id', in: 'path', required: true, desc: 'ID token.' }],
    request: `curl ${BASE_URL}/api/v1/api-tokens/tok_xxx/reveal \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "id": "tok_xxx", "token": "wa_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" }`,
    errors: [
      '403 FORBIDDEN (token milik user lain)',
      '404 TOKEN_NOT_FOUND',
      '409 TOKEN_REVOKED',
      '409 TOKEN_NOT_RECOVERABLE (token lama sebelum fitur ini)'
    ],
    notes:
      'Token lama yang dibuat sebelum fitur reveal tidak punya ciphertext raw sehingga tidak bisa dipulihkan; revoke lalu buat token baru satu kali.',
  },
  {
    method: 'POST',
    path: '/api/v1/api-tokens',
    desc: 'Buat API token baru. Raw token dikembalikan saat dibuat dan tetap bisa dilihat lagi lewat endpoint reveal selama belum di-revoke.',
    group: 'API Token',
    auth: 'JWT',
    params: [
      { name: 'name', in: 'body', required: true, desc: 'Nama token.' },
      { name: 'scopes', in: 'body', required: true, desc: 'Array scope: messages:send, messages:read, devices:read, devices:control, logs:read, webhook:test.' },
      { name: 'deviceScope', in: 'body', desc: 'null = semua device milik owner, atau ID satu device untuk membatasi token.' },
      { name: 'ownerUserId', in: 'body', desc: 'Khusus admin: buat token atas nama user lain. User biasa selalu membuat token miliknya sendiri.' },
      { name: 'expiresInDays', in: 'body', desc: 'Default 90 hari.' },
    ],
    request: `curl -X POST ${BASE_URL}/api/v1/api-tokens \\
  -H "Authorization: Bearer $TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"Postman","scopes":["messages:send","messages:read"],"deviceScope":"d_xxx","expiresInDays":90}'`,
    response: `{
  "item": { "id": "tok_xxx", "name": "Postman", "has_key": true, "scopes": "[\\"messages:send\\",\\"messages:read\\"]" },
  "rawToken": "wa_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  "note": "Token bisa dilihat lagi dari daftar token selama belum di-revoke."
}`,
    errors: ['400 INVALID_SCOPE', '400 INVALID_DEVICE_SCOPE', '400 INVALID_OWNER'],
  },
  {
    method: 'DELETE',
    path: '/api/v1/api-tokens/:id',
    desc: 'Revoke API token.',
    group: 'API Token',
    auth: 'JWT',
    params: [{ name: 'id', in: 'path', required: true, desc: 'ID token.' }],
    request: `curl -X DELETE ${BASE_URL}/api/v1/api-tokens/tok_xxx \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "ok": true }`,
  },

  // ================= WEBHOOK =================
  {
    method: 'POST',
    path: '/api/v1/devices/:id/webhooks/test',
    desc: 'Kirim webhook percobaan ke webhook1/webhook2 device (HMAC + retry 3x, timeout 5 detik/attempt).',
    group: 'Webhook',
    auth: 'JWT atau API Token',
    scope: 'webhook:test',
    notes:
      'Body kompatibel dokumen gateway: { id, version, event, device_id, device_name, timestamp, data }. Event: messages (pesan baru, termasuk pesan keluar REST API), message.update (status), connection, dan event lain seperti webhook.test. Header: X-Webhook-Event, X-Webhook-Id, X-Signature: sha256=<HMAC-SHA256 body mentah>; X-WA-Signature (hex tanpa prefix) tetap dikirim untuk kompatibilitas. Pada messages/message.update, data.id & data.chatid = ID pesan WhatsApp (3EB0...), data.jid = alamat chat. Attempt dicatat ke log source=webhook. Panduan lengkap: docs/WEBHOOK.md.',
    params: [
      { name: 'id', in: 'path', required: true, desc: 'ID device.' },
      { name: 'webhook', in: 'body', desc: 'webhook1 (default) atau webhook2. Nilai lain dianggap webhook1.' },
      { name: 'event', in: 'body', desc: 'Nama event di body, default webhook.test.' },
      { name: 'payload', in: 'body', desc: 'Payload JSON bebas (menjadi field data).' },
    ],
    request: `curl -X POST ${BASE_URL}/api/v1/devices/d_xxx/webhooks/test \\
  -H "Authorization: Bearer $API_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"webhook":"webhook1","event":"webhook.test","payload":{"hello":"world"}}'`,
    response: `{
  "ok": true,
  "webhook": "webhook1",
  "event": "webhook.test",
  "result": {
    "ok": true,
    "attempt": 1,
    "attempts": [{ "attempt": 1, "ok": true, "status": 200, "statusText": "OK" }],
    "signature": "d0ef840334246bbec2e0fb97e1b5fffafcf54dce7c880acd80ef41f6c685c08f"
  }
}`,
    errors: ['400 WEBHOOK_NOT_CONFIGURED'],
  },

  // ================= SYSTEM =================
  {
    method: 'GET',
    path: '/api/v1/system/retention/status',
    desc: 'Status konfigurasi retensi log/audit/media (admin).',
    group: 'System',
    auth: 'JWT atau API Token (admin)',
    request: `curl ${BASE_URL}/api/v1/system/retention/status \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "logDays": 30, "auditDays": 90, "mediaDays": 30, "disabled": false }`,
  },
  {
    method: 'POST',
    path: '/api/v1/system/retention/run',
    desc: 'Jalankan retensi manual (admin).',
    group: 'System',
    auth: 'JWT atau API Token (admin)',
    request: `curl -X POST ${BASE_URL}/api/v1/system/retention/run \\
  -H "Authorization: Bearer $TOKEN" \\
  -H "Content-Type: application/json" -d '{}'`,
    response: `{ "ok": true, "result": { "logs": 12, "audit": 3, "media": 5 } }`,
  },
  {
    method: 'POST',
    path: '/api/v1/system/backup',
    desc: 'Buat backup database sekarang (admin).',
    group: 'System',
    auth: 'JWT atau API Token (admin)',
    request: `curl -X POST ${BASE_URL}/api/v1/system/backup \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "ok": true, "backup": { "file": "backups/controller-20261217.sqlite", "size": 123456 } }`,
  },
  {
    method: 'GET',
    path: '/api/v1/system/backup/list',
    desc: 'Daftar file backup yang tersedia (admin).',
    group: 'System',
    auth: 'JWT atau API Token (admin)',
    request: `curl ${BASE_URL}/api/v1/system/backup/list \\
  -H "Authorization: Bearer $TOKEN"`,
    response: `{ "items": [{ "name": "controller-20261217.sqlite", "size": 123456, "createdAt": "2026-12-17T03:30:00.000Z" }], "total": 1 }`,
  },
];

const GROUPS = ['Semua', ...Array.from(new Set(endpoints.map((e) => e.group)))];

const METHOD_TONE: Record<Method, string> = {
  GET: 'bg-emerald-50 text-emerald-700',
  POST: 'bg-sky-50 text-sky-700',
  PATCH: 'bg-amber-50 text-amber-700',
  DELETE: 'bg-rose-50 text-rose-700',
};

const PARAM_IN_TONE: Record<ParamDoc['in'], string> = {
  path: 'bg-violet-50 text-violet-700',
  query: 'bg-sky-50 text-sky-700',
  body: 'bg-amber-50 text-amber-700',
  'form-data': 'bg-orange-50 text-orange-700',
};

export default function ApiDocs() {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [group, setGroup] = useState<string>('Semua');
  const [search, setSearch] = useState('');

  const keyword = search.trim().toLowerCase();
  const filtered = endpoints.filter((e) => {
    if (group !== 'Semua' && e.group !== group) return false;
    if (!keyword) return true;
    return `${e.method} ${e.path} ${e.desc} ${e.group}`.toLowerCase().includes(keyword);
  });

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-4 sm:space-y-6">
      <header>
        <p className="text-sm text-muted">Integrasi REST API & webhook</p>
        <h1 className="text-2xl sm:text-3xl font-extrabold mt-1">API Documentation</h1>
        <p className="text-sm text-muted mt-1">
          Klik salah satu baris endpoint untuk melihat keterangan lengkap, parameter, contoh request, dan contoh response.
        </p>
      </header>

      <section className="bg-white rounded-3xl border border-orange-100 shadow-card p-6 space-y-4">
        <h2 className="font-bold text-lg">Base URL & Autentikasi</h2>
        <pre className="bg-[#1f1a17] text-[#FBE9DD] rounded-2xl p-4 text-xs overflow-x-auto">
{`Base URL : ${BASE_URL}/api/v1

# Opsi 1 — JWT (hasil POST /auth/login)
Authorization: Bearer <JWT>

# Opsi 2 — API Token (Settings → API Token)
Authorization: Bearer <API_TOKEN>
Content-Type: application/json`}
        </pre>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="rounded-2xl border border-orange-100 bg-brand-50/40 p-4">
            <p className="font-bold text-ink mb-1">Scope API Token</p>
            <p className="text-muted leading-relaxed">
              <code>messages:send</code>, <code>messages:read</code>, <code>devices:read</code>,{' '}
              <code>devices:control</code>, <code>logs:read</code>, <code>webhook:test</code>.
            </p>
          </div>
          <div className="rounded-2xl border border-orange-100 bg-brand-50/40 p-4">
            <p className="font-bold text-ink mb-1">Format Error</p>
            <pre className="text-[11px] whitespace-pre-wrap text-muted">{`{
  "error": {
    "code": "INVALID_PAYLOAD",
    "message": "...",
    "details": null
  }
}`}</pre>
          </div>
          <div className="rounded-2xl border border-orange-100 bg-brand-50/40 p-4">
            <p className="font-bold text-ink mb-1">Kirim Pesan = Async</p>
            <p className="text-muted leading-relaxed">
              Endpoint <code>/messages/text</code> dan <code>/messages/media</code> membalas <code>202</code>{' '}
              dengan status <code>pending</code>. Cek status via <code>GET /messages/:id</code> sampai{' '}
              <code>sent</code>/<code>delivered</code>/<code>read</code>.
            </p>
          </div>
        </div>
      </section>

      <section className="bg-white rounded-3xl border border-orange-100 shadow-card overflow-hidden">
        <div className="px-6 py-4 border-b border-orange-100 bg-[#FFFCFA] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 bg-brand-50/70 p-1.5 rounded-2xl w-fit">
            {GROUPS.map((g) => (
              <button
                key={g}
                onClick={() => setGroup(g)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition ${
                  group === g ? 'bg-brand-500 text-white shadow-soft' : 'text-muted hover:bg-brand-50'
                }`}
              >
                {g}
              </button>
            ))}
          </div>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari method, endpoint, atau deskripsi..."
            className="w-full md:w-72 rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-brand-200"
          />
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-[#FFFBF8] text-left text-xs uppercase text-muted">
              <tr>
                <th className="px-5 py-4">Method</th>
                <th className="px-4 py-4">Endpoint</th>
                <th className="px-4 py-4">Deskripsi</th>
                <th className="px-4 py-4">Auth</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-orange-50">
              {filtered.map((e) => {
                const key = `${e.method} ${e.path}`;
                const isOpen = expanded === key;
                return (
                  <Fragment key={key}>
                    <tr
                      className="hover:bg-brand-50/30 cursor-pointer align-top"
                      onClick={() => setExpanded(isOpen ? null : key)}
                    >
                      <td className="px-5 py-4 whitespace-nowrap">
                        <span className={`px-2.5 py-1 rounded-lg text-xs font-bold ${METHOD_TONE[e.method]}`}>
                          {e.method}
                        </span>
                      </td>
                      <td className="px-4 py-4 font-mono text-xs whitespace-nowrap">
                        <span className="inline-flex items-center gap-2">
                          <span
                            className={`inline-block text-[10px] text-muted transition-transform ${isOpen ? 'rotate-90' : ''}`}
                          >
                            ▶
                          </span>
                          {e.path}
                        </span>
                      </td>
                      <td className="px-4 py-4 text-muted">{e.desc}</td>
                      <td className="px-4 py-4 text-xs whitespace-nowrap">
                        <span className="px-2 py-1 rounded-lg bg-brand-50 text-brand-700 font-semibold">
                          {e.auth || 'JWT'}
                        </span>
                        {e.scope && (
                          <div className="mt-1 font-mono text-[10px] text-muted">{e.scope}</div>
                        )}
                      </td>
                    </tr>

                    {isOpen && (
                      <tr className="bg-[#FFFCFA]">
                        <td colSpan={4} className="px-5 py-5">
                          <div className="space-y-4">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className={`px-2.5 py-1 rounded-lg font-bold ${METHOD_TONE[e.method]}`}>
                                {e.method}
                              </span>
                              <span className="font-mono text-ink">{BASE_URL}{e.path}</span>
                              <span className="px-2 py-0.5 rounded-full bg-white border border-orange-100 text-muted">
                                {e.group}
                              </span>
                              <span className="px-2 py-0.5 rounded-full bg-white border border-orange-100 text-muted">
                                Auth: {e.auth || 'JWT'}
                              </span>
                              {e.scope && (
                                <span className="px-2 py-0.5 rounded-full bg-white border border-orange-100 text-muted font-mono">
                                  scope: {e.scope}
                                </span>
                              )}
                            </div>

                            <p className="text-sm text-ink/80">{e.desc}</p>

                            {e.notes && (
                              <div className="rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-800">
                                <span className="font-bold">Catatan: </span>
                                {e.notes}
                              </div>
                            )}

                            {e.params && e.params.length > 0 && (
                              <div>
                                <p className="text-xs font-bold text-muted uppercase mb-2">Parameter</p>
                                <div className="overflow-x-auto rounded-2xl border border-orange-100 bg-white">
                                  <table className="min-w-full text-xs">
                                    <thead className="bg-[#FFFBF8] text-left text-[10px] uppercase text-muted">
                                      <tr>
                                        <th className="px-4 py-2.5">Nama</th>
                                        <th className="px-4 py-2.5">Lokasi</th>
                                        <th className="px-4 py-2.5">Wajib</th>
                                        <th className="px-4 py-3">Keterangan</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-orange-50">
                                      {e.params.map((p) => (
                                        <tr key={`${p.name}-${p.in}`}>
                                          <td className="px-4 py-2.5 font-mono text-ink whitespace-nowrap">{p.name}</td>
                                          <td className="px-4 py-2.5 whitespace-nowrap">
                                            <span className={`px-2 py-0.5 rounded-md font-semibold ${PARAM_IN_TONE[p.in]}`}>
                                              {p.in}
                                            </span>
                                          </td>
                                          <td className="px-4 py-2.5 whitespace-nowrap">
                                            {p.required ? (
                                              <span className="text-rose-600 font-semibold">Ya</span>
                                            ) : (
                                              <span className="text-muted">Tidak</span>
                                            )}
                                          </td>
                                          <td className="px-4 py-2.5 text-muted">{p.desc}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            )}

                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                              {e.request && (
                                <div>
                                  <p className="text-xs font-bold text-muted uppercase mb-2">Contoh Request</p>
                                  <pre className="bg-[#1f1a17] text-[#FBE9DD] rounded-2xl p-4 text-xs overflow-x-auto whitespace-pre-wrap break-words">
                                    {e.request}
                                  </pre>
                                </div>
                              )}
                              {e.response && (
                                <div>
                                  <p className="text-xs font-bold text-muted uppercase mb-2">Contoh Response</p>
                                  <pre className="bg-[#1f1a17] text-[#FBE9DD] rounded-2xl p-4 text-xs overflow-x-auto whitespace-pre-wrap break-words">
                                    {e.response}
                                  </pre>
                                </div>
                              )}
                            </div>

                            {e.errors && e.errors.length > 0 && (
                              <div>
                                <p className="text-xs font-bold text-muted uppercase mb-2">Kemungkinan Error</p>
                                <div className="flex flex-wrap gap-2">
                                  {e.errors.map((err) => (
                                    <span
                                      key={err}
                                      className="px-2.5 py-1 rounded-lg bg-rose-50 text-rose-700 text-[11px] font-mono"
                                    >
                                      {err}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}

              {filtered.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-5 py-8 text-center text-muted">
                    Tidak ada endpoint yang cocok.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
