// Klien API tipis di atas fetch. Semua endpoint backend membalas { error, data }.

export const API_BASE = import.meta.env.VITE_API_URL || "";
const TOKEN_KEY = "wa_token";
const USER_KEY = "wa_user";

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const getStoredUser = () => {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || "null");
  } catch {
    return null;
  }
};
export const saveSession = (token, user) => {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
};
export const clearSession = () => {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
};

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => {
  onUnauthorized = fn;
};

async function request(path, { method = "GET", body, form, timeoutMs } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let payload;
  if (form) {
    // FormData: browser menetapkan Content-Type multipart beserta boundary sendiri.
    payload = form;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }

  // Timeout: media besar butuh waktu lebih lama (upload + kirim ke WhatsApp).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || (form ? 5 * 60_000 : 30_000));

  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: payload,
      signal: controller.signal,
    });
  } catch {
    throw new Error("Tidak bisa terhubung ke server. Pastikan backend berjalan.");
  } finally {
    clearTimeout(timer);
  }

  // Baca sebagai teks dulu; respons non-JSON (proxy/redirect/HTML error) tetap bisa ditampilkan.
  const raw = await res.text();
  let json = {};
  try {
    json = raw ? JSON.parse(raw) : {};
  } catch {
    /* bukan JSON — biarkan json kosong, potongan teks dipakai di pesan error */
  }

  // 401 pada request ber-token = token kedaluwarsa. 401 saat login (tanpa token) = password salah.
  if (res.status === 401 && token) onUnauthorized();
  // 202 = pesan SUDAH terkirim ke WhatsApp tetapi gagal disimpan ke riwayat.
  // Jangan diamkan: beri tahu agent, tetapi jangan menyuruh kirim ulang (pesan ganda).
  if (res.status === 202 && json.data == null) {
    const err = new Error(json.message || "Pesan terkirim, tetapi gagal disimpan ke riwayat");
    err.sentToWhatsApp = true;
    throw err;
  }
  if (!res.ok || json.error) {
    const detail = json.message
      || (raw ? raw.slice(0, 160) : "")
      || `Permintaan gagal (HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""})`;
    throw new Error(detail);
  }
  return json;
}

const data = (r) => r.data;

export const api = {
  login: (email, password) =>
    request("/api/auth/login", { method: "POST", body: { email, password } }),

  // --- device
  listDevices: () => request("/api/devices").then(data),
  createDevice: (name, phone_number, extra = {}) =>
    request("/api/devices", {
      method: "POST",
      body: { name, phone_number: phone_number || undefined, ...extra },
    }).then(data),
  // patch: { name?, webhook_url?, webhook_secret? } — "" mengosongkan webhook/secret.
  updateDevice: (id, patch) =>
    request(`/api/devices/${id}`, { method: "PUT", body: patch }).then(data),
  deleteDevice: (id) => request(`/api/devices/${id}`, { method: "DELETE" }),
  // -> { status, qr (data URL PNG | null), pairing_code | null,
  //      attempts: { attempts_used, attempts_max } | null, cooldown_ms | null, method }.
  // method opsional: "qr" | "code". Default mengikuti device.link_mode di backend.
  deviceLinkInfo: (id, { method, phone = "" } = {}) => {
    const qs = new URLSearchParams();
    if (method) qs.set("method", method);
    if (phone) qs.set("phone", phone);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request(`/api/devices/${id}/link${suffix}`).then(data);
  },
  // Backward-compatible.
  deviceQr: (id) => request(`/api/devices/${id}/qr`).then(data),
  deviceWebhookLogs: (id, { limit = 50, before = "", status = "all", event = "all" } = {}) => {
    const qs = new URLSearchParams({ limit: String(limit), status, event });
    if (before) qs.set("before", before);
    return request(`/api/devices/${id}/webhook-logs?${qs.toString()}`).then(data);
  },
  // Kirim event uji ke webhook device. event: "messages" | "message.update" | "connection".
  deviceWebhookTest: (id, event = "messages") =>
    request(`/api/devices/${id}/webhook-test`, { method: "POST", body: { event } }).then(data),

  // --- chat
  listChats: (deviceId) => request(`/api/devices/${deviceId}/chats`).then(data),
  listContacts: (deviceId, q = "") => request(`/api/devices/${deviceId}/contacts${q ? `?q=${encodeURIComponent(q)}` : ""}`).then(data),
  updateContact: (deviceId, contactId, notify) =>
    request(`/api/devices/${deviceId}/contacts/${contactId}`, { method: "PATCH", body: { notify } }).then(data),
  openContactChat: (deviceId, contactId) => request(`/api/devices/${deviceId}/contacts/${contactId}/chat`, { method: "POST" }).then(data),
  importContactsVcf: (deviceId, file) => {
    const form = new FormData();
    form.append("file", file, file.name || "contacts.vcf");
    return request(`/api/devices/${deviceId}/contacts/import`, { method: "POST", form }).then(data);
  },
  listMessages: (chatId, limit = 200) =>
    request(`/api/chats/${chatId}/messages?limit=${limit}`).then(data),
  sendMessage: (chatId, text, { replyTo } = {}) =>
    request(`/api/chats/${chatId}/messages`, {
      method: "POST",
      body: replyTo ? { text, replyTo } : { text },
    }).then(data),
  // Kirim media: file (File/Blob), caption, type (image|video|audio|sticker|document), ptt (voice note),
  // replyTo = wa_message_id pesan yang dibalas (opsional).
  sendMedia: (chatId, file, { caption = "", type, ptt = false, filename, replyTo } = {}) => {
    const form = new FormData();
    form.append("file", file, filename || file.name || "file");
    if (caption) form.append("caption", caption);
    if (type) form.append("type", type);
    if (ptt) form.append("ptt", "true");
    if (replyTo) form.append("replyTo", replyTo);
    return request(`/api/chats/${chatId}/messages`, { method: "POST", form }).then(data);
  },
  markRead: (chatId) => request(`/api/chats/${chatId}/read`, { method: "POST" }).then(data),

  // --- kontak (vCard)
  // Kirim kartu kontak (vCard) ke sebuah chat. `contacts` = array {name, phone};
  // bisa banyak sekaligus — terkirim sebagai satu pesan berisi daftar kontak.
  sendContact: (chatId, contacts) =>
    request(`/api/chats/${chatId}/messages`, { method: "POST", body: { contacts } }).then(data),

  // --- manajemen user (admin)
  listUsers: () => request("/api/users").then(data),
  createUser: (payload) => request("/api/users", { method: "POST", body: payload }).then(data),
  updateUser: (id, patch) => request(`/api/users/${id}`, { method: "PUT", body: patch }).then(data),
  deleteUser: (id) => request(`/api/users/${id}`, { method: "DELETE" }),
};
