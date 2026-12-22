import { useEffect, useMemo, useRef, useState } from 'react';
import { api, apiUrl, getToken } from '../lib/api';
import { normalizePhoneNumber } from '../lib/phone';
import { dayMeta, fmtClock, fmtListTime, fmtTime } from '../lib/time';

type Device = { id: string; name: string };
type Message = {
  id: string;
  device_id: string;
  number: string;
  display_number?: string | null;
  display_name?: string | null;
  chat_id?: string | null;
  sender_jid?: string | null;
  sender_number?: string | null;
  sender_lid?: string | null;
  sender_name?: string | null;
  sender_display_number?: string | null;
  sender_display_name?: string | null;
  quoted_wa_message_id?: string | null;
  quoted_from_me?: number | boolean | null;
  quoted_sender_jid?: string | null;
  quoted_sender_name?: string | null;
  quoted_type?: string | null;
  quoted_body?: string | null;
  quoted_sender_display_name?: string | null;
  quoted_sender_display_number?: string | null;
  direction: 'in' | 'out';
  source: 'rest_api' | 'pesan_murni';
  type: string;
  body: string | null;
  caption: string | null;
  media_path: string | null;
  media_mime: string | null;
  media_size: number | null;
  status: string;
  created_at: string;
};
type WaState = { status: string; number: string | null; note?: string | null };
type Conversation = {
  chatId: string;
  number: string;
  displayNumber?: string | null;
  displayName?: string | null;
  last: Message | null;
  count: number;
};

function conversationLabel(c: Conversation) {
  return c.displayNumber || c.number || chatUserId(c.chatId) || c.chatId;
}

/** Judul utama percakapan: prioritaskan nama notify/kontak/nama grup. */
function conversationTitle(c: Conversation) {
  return c.displayName || conversationLabel(c);
}

function hasDisplayName(c: Conversation) {
  return Boolean(c.displayName && c.displayName !== conversationLabel(c));
}

/** LID yang sudah berhasil dipetakan ke nomor asli tidak perlu badge LID. */
function isResolvedLid(c: Conversation) {
  if (chatKindLabel(c.chatId) !== 'LID') return false;
  return Boolean(
    c.displayName || (c.displayNumber && c.displayNumber !== chatUserId(c.chatId))
  );
}

function messageLabel(m: Message) {
  return m.display_number || m.number;
}
type ChatEntry = { items: Message[]; total: number; loading: boolean; loaded: boolean };
type Summary = { total: number; masuk: number; keluar: number; pending: number; gagal: number };

const EMPTY_SUMMARY: Summary = { total: 0, masuk: 0, keluar: 0, pending: 0, gagal: 0 };

const SOURCE_LABEL: Record<string, { label: string; className: string }> = {
  rest_api: { label: 'REST API', className: 'bg-sky-50 text-sky-700' },
  pesan_murni: { label: 'PESAN MURNI', className: 'bg-violet-50 text-violet-700' }
};

const STATUS_LABEL: Record<string, { label: string; className: string; dot: string }> = {
  pending: { label: 'Pending', className: 'bg-amber-50 text-amber-700', dot: 'bg-amber-400' },
  sent: { label: 'Terkirim', className: 'bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500' },
  delivered: { label: 'Diterima', className: 'bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500' },
  read: { label: 'Terbaca', className: 'bg-sky-50 text-sky-700', dot: 'bg-sky-500' },
  failed: { label: 'Gagal', className: 'bg-rose-50 text-rose-700', dot: 'bg-rose-500' }
};

const WA_LABEL: Record<string, { label: string; className: string; dot: string }> = {
  connected: { label: 'WhatsApp terhubung', className: 'bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500' },
  connecting: { label: 'Menghubungkan…', className: 'bg-amber-50 text-amber-700', dot: 'bg-amber-400' },
  waiting_qr: { label: 'Menunggu scan QR', className: 'bg-amber-50 text-amber-700', dot: 'bg-amber-400' },
  pairing: { label: 'Menunggu pairing code', className: 'bg-amber-50 text-amber-700', dot: 'bg-amber-400' },
  logged_out: { label: 'Sudah logout', className: 'bg-slate-100 text-slate-600', dot: 'bg-slate-400' },
  disconnected: { label: 'Belum terhubung', className: 'bg-slate-100 text-slate-600', dot: 'bg-slate-400' }
};

function sourceTone(s: string) {
  return SOURCE_LABEL[s] || { label: s, className: 'bg-slate-100 text-slate-600' };
}

function statusTone(s: string) {
  return STATUS_LABEL[s] || { label: s, className: 'bg-slate-100 text-slate-600', dot: 'bg-slate-400' };
}

function waTone(s: string) {
  return WA_LABEL[s] || WA_LABEL.disconnected;
}

function previewText(m: Message) {
  if (m.type && m.type !== 'text' && !m.body && !m.caption) return `(${m.type})`;
  return m.body || m.caption || (m.media_path ? `(${m.type})` : '(kosong)');
}

function normalizeNumber(raw: string) {
  return String(raw || '').replace(/[^0-9]/g, '');
}

/** Normalisasi input chatId/JID atau nomor menjadi JID kanonik. */
function toChatId(raw: string) {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (value.includes('@')) {
    const [userPart, serverPart] = value.split('@');
    const server = String(serverPart || '').trim().toLowerCase();
    const rawUser = String(userPart || '')
      .split(':')[0]
      .replace(/[^0-9-]/g, '');
    const user =
      server === 's.whatsapp.net' || server === 'c.us'
        ? normalizePhoneNumber(rawUser) || rawUser
        : rawUser;
    return user && server ? `${user}@${server}` : '';
  }
  const digits = normalizePhoneNumber(value);
  return digits ? `${digits}@s.whatsapp.net` : '';
}

function chatUserId(chatId: string) {
  return String(chatId || '')
    .split('@')[0]
    .split(':')[0]
    .replace(/[^0-9-]/g, '');
}

function chatDigits(chatId: string) {
  return chatUserId(chatId).replace(/[^0-9]/g, '');
}

function chatKindLabel(chatId: string) {
  const server = String(chatId || '').split('@')[1] || '';
  if (server === 'g.us') return 'Grup';
  if (server === 'lid' || server === 'hosted.lid') return 'LID';
  if (server === 'newsletter') return 'Newsletter';
  return 'Pribadi';
}

function isGroupOrNewsletter(chatId: string) {
  const kind = chatKindLabel(chatId);
  return kind === 'Grup' || kind === 'Newsletter';
}

/** Nama pengirim pesan grup (kontak > notify > pushName). */
function senderName(m: Message) {
  return m.sender_display_name || m.sender_name || null;
}

/** Nomor pengirim pesan grup (PN hasil resolve LID, fallback LID). */
function senderNumber(m: Message) {
  return m.sender_display_number || m.sender_number || null;
}

/** Label pengirim: "Nama · 628xxx" (atau salah satunya saja). */
function senderLabel(m: Message) {
  const name = senderName(m);
  const num = senderNumber(m);
  if (name && num && name !== num) return `${name} · ${num}`;
  return name || num || '';
}

const QUOTED_TYPE_LABEL: Record<string, string> = {
  image: 'Foto',
  video: 'Video',
  audio: 'Audio',
  document: 'Dokumen'
};

/** Ringkasan isi pesan yang dikutip (teks, caption, atau label tipe media). */
function quotedSnippet(m: Message) {
  const body = String(m.quoted_body || '').trim();
  if (body) return body;
  const type = String(m.quoted_type || 'text').toLowerCase();
  return QUOTED_TYPE_LABEL[type] || (type === 'text' ? '(kosong)' : type);
}

/** Label pengirim pesan yang dikutip. */
function quotedSender(m: Message) {
  if (m.quoted_from_me) return 'Anda';
  const name = m.quoted_sender_display_name || m.quoted_sender_name || null;
  const num = m.quoted_sender_display_number || null;
  if (name && num && name !== num) return `${name} · ${num}`;
  if (name || num) return name || num || '';
  if (m.quoted_sender_jid) return chatUserId(m.quoted_sender_jid) || m.quoted_sender_jid;
  return 'Pesan dikutip';
}

function initials(value: string) {
  const digits = normalizeNumber(value);
  if (!digits) return 'WA';
  return digits.slice(-2);
}

function statusTicks(status: string) {
  if (status === 'pending') return '🕒';
  if (status === 'failed') return '!';
  if (status === 'read') return '✓✓';
  if (status === 'delivered') return '✓✓';
  return '✓';
}

function IconSearch() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" strokeLinecap="round" />
    </svg>
  );
}

function IconChat() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="w-10 h-10">
      <path
        d="M21 11.5a8.4 8.4 0 0 1-8.5 8.3 8.6 8.6 0 0 1-3.7-.8L3 20l1.2-4.9A8.1 8.1 0 0 1 3.5 11.5 8.4 8.4 0 0 1 12 3.2a8.4 8.4 0 0 1 9 8.3Z"
        strokeLinejoin="round"
      />
      <path d="M8.5 11.5h.01M12 11.5h.01M15.5 11.5h.01" strokeLinecap="round" strokeWidth="2.4" />
    </svg>
  );
}

function IconSend() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4">
      <path d="m22 2-7 20-4-9-9-4Z" strokeLinejoin="round" />
      <path d="M22 2 11 13" strokeLinecap="round" />
    </svg>
  );
}

function IconReply() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-3.5 h-3.5">
      <path d="m9 17-5-5 5-5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4 12h9a6 6 0 0 1 6 6v1" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconClip() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4">
      <path
        d="m21.4 11.1-8.5 8.5a5.5 5.5 0 0 1-7.8-7.8l8.5-8.5a3.7 3.7 0 0 1 5.2 5.2l-8.5 8.5a1.8 1.8 0 0 1-2.6-2.6l7.8-7.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export default function Messages() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [wa, setWa] = useState<WaState | null>(null);
  const [summary, setSummary] = useState<Summary>(EMPTY_SUMMARY);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [convLoading, setConvLoading] = useState(true);
  const [convSearch, setConvSearch] = useState('');
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [chatCache, setChatCache] = useState<Record<string, ChatEntry>>({});

  const [view, setView] = useState<'chat' | 'table'>('chat');
  const [tableMessages, setTableMessages] = useState<Message[]>([]);
  const [tableLoading, setTableLoading] = useState(false);

  const [search, setSearch] = useState('');
  const [dirFilter, setDirFilter] = useState<'all' | 'in' | 'out'>('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');

  const [text, setText] = useState('');
  const [mediaType, setMediaType] = useState<'image' | 'video' | 'audio' | 'document'>('document');
  const mediaFileRef = useRef<HTMLInputElement | null>(null);
  const [preview, setPreview] = useState<Message | null>(null);
  const [showAttach, setShowAttach] = useState(false);
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [newNumber, setNewNumber] = useState('');
  const [sending, setSending] = useState(false);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const deviceRef = useRef(deviceId);
  deviceRef.current = deviceId;
  const activeRef = useRef<string | null>(activeChatId);
  activeRef.current = activeChatId;
  const stickRef = useRef(true);
  const messagesBoxRef = useRef<HTMLDivElement | null>(null);

  const chat = activeChatId ? chatCache[activeChatId] : undefined;
  const chatItems = chat?.items || [];

  async function loadDevices() {
    try {
      const data = await api<{ items: Device[] }>('/api/v1/devices?page=1&limit=50');
      setDevices(data.items);
      if (data.items.length) setDeviceId(data.items[0].id);
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function loadConversations(id = deviceRef.current, { silent = false } = {}) {
    if (!id) return;
    if (!silent) setConvLoading(true);
    try {
      const data = await api<{ items: Conversation[] }>(
        `/api/v1/messages/conversations?deviceId=${encodeURIComponent(id)}&limit=200`
      );
      if (deviceRef.current === id) setConversations(data.items);
    } catch (err: any) {
      if (!silent) setError(err.message);
    } finally {
      if (!silent) setConvLoading(false);
    }
  }

  async function loadSummary(id = deviceRef.current, { silent = false } = {}) {
    if (!id) return;
    try {
      const data = await api<Summary>(`/api/v1/messages/summary?deviceId=${encodeURIComponent(id)}`);
      if (deviceRef.current === id) setSummary(data);
    } catch (err: any) {
      if (!silent) setError(err.message);
    }
  }

  async function loadWa(id = deviceRef.current) {
    if (!id) return;
    try {
      const res = await api<{ wa: WaState }>(`/api/v1/devices/${id}/wa/status`);
      if (deviceRef.current === id) setWa(res.wa);
    } catch {
      // status device tidak kritikal untuk halaman riwayat
    }
  }

  async function loadChat(chatId: string, { silent = false } = {}) {
    const id = deviceRef.current;
    if (!id || !chatId) return;
    setChatCache((prev) => {
      const old = prev[chatId];
      return {
        ...prev,
        [chatId]: {
          items: old?.items || [],
          total: old?.total || 0,
          loaded: old?.loaded || false,
          loading: !silent || !old?.loaded
        }
      };
    });
    try {
      const data = await api<{ items: Message[]; total: number }>(
        `/api/v1/messages?deviceId=${encodeURIComponent(id)}&chatId=${encodeURIComponent(chatId)}&limit=500&order=asc`
      );
      if (deviceRef.current !== id) return;
      setChatCache((prev) => ({
        ...prev,
        [chatId]: { items: data.items, total: data.total, loading: false, loaded: true }
      }));
    } catch (err: any) {
      if (!silent) setError(err.message);
      setChatCache((prev) => {
        const old = prev[chatId];
        if (!old) return prev;
        return { ...prev, [chatId]: { ...old, loading: false, loaded: true } };
      });
    }
  }

  async function loadTable(id = deviceRef.current, { silent = false } = {}) {
    if (!id) return;
    if (!silent) setTableLoading(true);
    try {
      const data = await api<{ items: Message[] }>(
        `/api/v1/messages?deviceId=${encodeURIComponent(id)}&page=1&limit=500&order=desc`
      );
      if (deviceRef.current === id) setTableMessages(data.items);
    } catch (err: any) {
      if (!silent) setError(err.message);
    } finally {
      if (!silent) setTableLoading(false);
    }
  }

  useEffect(() => {
    loadDevices();
  }, []);

  // Ganti device: reset semua state percakapan & muat ulang data device.
  useEffect(() => {
    if (!deviceId) return;
    setActiveChatId(null);
    setChatCache({});
    setConversations([]);
    setSummary(EMPTY_SUMMARY);
    setTableMessages([]);
    setError(null);
    setNotice(null);
    stickRef.current = true;

    loadConversations(deviceId);
    loadSummary(deviceId);
    loadWa(deviceId);

    const t = window.setInterval(() => {
      loadConversations(deviceId, { silent: true });
      loadSummary(deviceId, { silent: true });
      loadWa(deviceId);
    }, 5000);
    return () => window.clearInterval(t);
  }, [deviceId]);

  // Muat & polling pesan hanya untuk chat yang sedang dibuka.
  useEffect(() => {
    if (!deviceId || !activeChatId) return;
    loadChat(activeChatId);
    const t = window.setInterval(() => {
      if (activeRef.current === activeChatId) loadChat(activeChatId, { silent: true });
    }, 4000);
    return () => window.clearInterval(t);
  }, [deviceId, activeChatId]);

  useEffect(() => {
    if (view === 'table' && deviceId) loadTable(deviceId);
  }, [view, deviceId]);

  // Auto-scroll ke pesan terbaru (paling bawah) saat buka chat / ada pesan baru.
  useEffect(() => {
    if (!activeChatId) return;
    const el = messagesBoxRef.current;
    if (!el) return;
    if (stickRef.current) el.scrollTop = el.scrollHeight;
  }, [activeChatId, chatItems.length, chat?.loaded]);

  // Reply selalu milik percakapan yang sedang dibuka.
  useEffect(() => {
    setReplyTo(null);
  }, [deviceId, activeChatId]);

  function startReply(m: Message) {
    if (!m.wa_message_id) return;
    setReplyTo(m);
    setError(null);
    const el = messagesBoxRef.current;
    if (el) {
      // Fokus ke input supaya user bisa langsung mengetik balasan.
      const ta = el.parentElement?.querySelector('textarea');
      ta?.focus();
    }
  }

  function scrollToMessage(waId?: string | null) {
    if (!waId) return;
    const box = messagesBoxRef.current;
    if (!box) return;
    const nodes = Array.from(box.querySelectorAll<HTMLElement>('[data-wa-id]'));
    const target = nodes.find((node) => node.getAttribute('data-wa-id') === waId);
    if (!target) return;
    stickRef.current = false;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightId(waId);
    window.setTimeout(() => setHighlightId((cur) => (cur === waId ? null : cur)), 1600);
  }

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(t);
  }, [notice]);

  function openConversation(n: string) {
    stickRef.current = true;
    setActiveChatId(n);
    setError(null);
    setNotice(null);
  }

  function startNewChat(e: React.FormEvent) {
    e.preventDefault();
    const raw = newNumber.trim();
    const chatId = toChatId(raw);
    const digits = normalizePhoneNumber(raw);
    const validJid = raw.includes('@') && /^[^@\s]+@[a-z0-9.-]+$/i.test(raw);
    const validNumber = !raw.includes('@') && digits.length >= 8 && digits.length <= 18;
    if (!chatId || (!validJid && !validNumber)) {
      setError(
        'Chat ID tidak valid. Masukkan nomor (mis. 6281234567890) atau JID penuh (mis. 120363...@g.us / ...@lid).'
      );
      return;
    }
    setError(null);
    setNewChatOpen(false);
    setNewNumber('');
    stickRef.current = true;
    setActiveChatId(chatId);
  }

  async function sendMessage(e?: React.FormEvent) {
    e?.preventDefault();
    const target = activeChatId;
    if (!deviceId || !target || !text.trim() || sending) return;
    setError(null);
    setNotice(null);
    setSending(true);
    try {
      const res = await api<{ status: string }>('/api/v1/messages/text', {
        method: 'POST',
        body: JSON.stringify({
          deviceId,
          chatId: target,
          text,
          ...(replyTo ? { replyToId: replyTo.id } : {})
        })
      });
      setText('');
      setReplyTo(null);
      const connected = wa?.status === 'connected';
      setNotice(
        connected
          ? 'Pesan dikirim ke WhatsApp.'
          : `Pesan masuk antrean (${res.status}). Akan terkirim otomatis begitu device terhubung.`
      );
      stickRef.current = true;
      await Promise.all([
        loadChat(target, { silent: true }),
        loadConversations(deviceId, { silent: true }),
        loadSummary(deviceId, { silent: true })
      ]);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  }

  async function sendMedia(e: React.FormEvent) {
    e.preventDefault();
    const target = activeChatId;
    if (!deviceId || !target) return;
    setError(null);
    setNotice(null);
    const file = mediaFileRef.current?.files?.[0];
    if (!file) {
      setError('File media wajib dipilih.');
      return;
    }
    const form = new FormData();
    form.set('deviceId', deviceId);
    form.set('chatId', target);
    form.set('number', chatDigits(target));
    form.set('type', mediaType);
    form.set('caption', text);
    form.set('idempotencyKey', `media-${Date.now()}`);
    form.set('file', file);
    if (replyTo) form.set('replyToId', replyTo.id);

    setSending(true);
    try {
      await api('/api/v1/messages/media', {
        method: 'POST',
        body: form as any
      });
      setText('');
      setReplyTo(null);
      if (mediaFileRef.current) mediaFileRef.current.value = '';
      setShowAttach(false);
      setNotice('Media masuk antrean pengiriman.');
      stickRef.current = true;
      await Promise.all([
        loadChat(target, { silent: true }),
        loadConversations(deviceId, { silent: true }),
        loadSummary(deviceId, { silent: true })
      ]);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  }

  function handleChatKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendMessage();
    }
  }

  function handleChatScroll() {
    const el = messagesBoxRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
  }

  function mediaUrl(m: Message) {
    return apiUrl(`/api/v1/media/${m.id}?token=${getToken()}`);
  }

  const filteredConversations = useMemo(() => {
    let list = conversations;
    if (activeChatId && !conversations.some((c) => c.chatId === activeChatId)) {
      list = [
        {
          chatId: activeChatId,
          number: chatDigits(activeChatId) || chatUserId(activeChatId),
          last: null,
          count: chatCache[activeChatId]?.total || 0
        },
        ...list
      ];
    }
    const q = convSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (c) =>
        c.chatId.toLowerCase().includes(q) ||
        String(c.number).toLowerCase().includes(q) ||
        String(c.displayNumber || '').toLowerCase().includes(q) ||
        String(c.displayName || '').toLowerCase().includes(q) ||
        (c.last && previewText(c.last).toLowerCase().includes(q)) ||
        (c.last && senderLabel(c.last).toLowerCase().includes(q))
    );
  }, [conversations, activeChatId, chatCache, convSearch]);

  const visibleChatMessages = useMemo(() => {
    const q = search.trim().toLowerCase();
    return chatItems.filter((m) => {
      if (dirFilter !== 'all' && m.direction !== dirFilter) return false;
      if (statusFilter !== 'all' && m.status !== statusFilter) return false;
      if (sourceFilter !== 'all' && m.source !== sourceFilter) return false;
      if (q) {
        const hay =
          `${m.body || ''} ${m.caption || ''} ${m.sender_display_name || ''} ${m.sender_display_number || ''} ${m.sender_name || ''} ${m.sender_number || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [chatItems, search, dirFilter, statusFilter, sourceFilter]);

  const dayGroups = useMemo(() => {
    const groups: { key: string; label: string; items: Message[] }[] = [];
    for (const m of visibleChatMessages) {
      const meta = dayMeta(m.created_at);
      const lastGroup = groups[groups.length - 1];
      if (lastGroup && lastGroup.key === meta.key) lastGroup.items.push(m);
      else groups.push({ key: meta.key, label: meta.label, items: [m] });
    }
    return groups;
  }, [visibleChatMessages]);

  const filteredTable = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tableMessages.filter((m) => {
      if (dirFilter !== 'all' && m.direction !== dirFilter) return false;
      if (statusFilter !== 'all' && m.status !== statusFilter) return false;
      if (sourceFilter !== 'all' && m.source !== sourceFilter) return false;
      if (q) {
        const hay = `${m.number} ${m.display_number || ''} ${m.chat_id || ''} ${m.body || ''} ${m.caption || ''} ${m.sender_display_name || ''} ${m.sender_display_number || ''} ${m.sender_name || ''} ${m.sender_number || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tableMessages, search, dirFilter, statusFilter, sourceFilter]);

  const activeWa = waTone(wa?.status || 'disconnected');
  const activeDeviceName = devices.find((d) => d.id === deviceId)?.name || '-';
  const hasActiveChat = Boolean(activeChatId);
  const activeConversation = activeChatId
    ? conversations.find((c) => c.chatId === activeChatId) || {
        chatId: activeChatId,
        number: chatDigits(activeChatId) || chatUserId(activeChatId),
        last: null,
        count: chatCache[activeChatId]?.total || 0
      }
    : null;
  const canSend = Boolean(activeChatId && text.trim()) && !sending;

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-4 sm:space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-muted">Percakapan & riwayat pesan per device</p>
          <h1 className="text-2xl sm:text-3xl font-extrabold mt-1">Riwayat Pesan</h1>
        </div>
        {deviceId && (
          <a
            href={apiUrl(`/api/v1/messages/export.csv?deviceId=${encodeURIComponent(deviceId)}&token=${getToken()}`)}
            className="px-4 py-2 rounded-xl border border-orange-100 text-sm font-semibold hover:bg-brand-50"
            title="Unduh riwayat pesan device ini sebagai CSV (maks 20.000 baris terbaru)"
          >
            Export CSV
          </a>
        )}
      </header>

      <section className="bg-white rounded-3xl border border-orange-100 shadow-card p-5 space-y-4">
        <div className="flex flex-wrap items-end gap-4 justify-between">
          <label className="block flex-1 min-w-[220px]">
            <span className="text-sm font-semibold">Device</span>
            <select
              value={deviceId}
              onChange={(e) => setDeviceId(e.target.value)}
              className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
            >
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>

          <span
            className={`inline-flex items-center gap-2 px-3.5 py-2.5 rounded-2xl text-sm font-semibold ${activeWa.className}`}
          >
            <span className={`w-2 h-2 rounded-full ${activeWa.dot}`} />
            {activeWa.label}
          </span>

          <div className="flex gap-2 bg-brand-50/70 p-1.5 rounded-2xl w-fit">
            <button
              onClick={() => setView('chat')}
              className={`px-4 py-2.5 rounded-xl text-sm font-semibold transition ${
                view === 'chat' ? 'bg-brand-500 text-white shadow-soft' : 'text-muted hover:bg-brand-50'
              }`}
            >
              Chat
            </button>
            <button
              onClick={() => setView('table')}
              className={`px-4 py-2.5 rounded-xl text-sm font-semibold transition ${
                view === 'table' ? 'bg-brand-500 text-white shadow-soft' : 'text-muted hover:bg-brand-50'
              }`}
            >
              Tabel
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {[
            { label: 'Total', value: summary.total, className: 'text-slate-700' },
            { label: 'Masuk', value: summary.masuk, className: 'text-sky-700' },
            { label: 'Keluar', value: summary.keluar, className: 'text-brand-700' },
            { label: 'Pending', value: summary.pending, className: 'text-amber-700' },
            { label: 'Gagal', value: summary.gagal, className: 'text-rose-700' }
          ].map((s) => (
            <div key={s.label} className="rounded-2xl border border-orange-100 bg-[#FFFCFA] px-4 py-3">
              <p className="text-xs text-muted">{s.label}</p>
              <p className={`text-2xl font-extrabold mt-0.5 ${s.className}`}>{s.value}</p>
            </div>
          ))}
        </div>

        {notice && (
          <div className="rounded-2xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
            {notice}
          </div>
        )}
        {error && (
          <div className="rounded-2xl border border-rose-100 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {error}
          </div>
        )}
      </section>

      {wa && wa.status !== 'connected' && (
        <div className="rounded-2xl border border-amber-100 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Device ini <b>belum terhubung</b> ke WhatsApp{wa.note ? ` (${wa.note})` : ''}. Pesan yang dikirim akan
          masuk antrean dan otomatis terkirim begitu device terhubung.
        </div>
      )}

      {view === 'chat' ? (
        <section className="grid grid-cols-1 xl:grid-cols-[340px_1fr] gap-4 items-stretch">
          {/* Daftar percakapan */}
          <div
            className={`bg-white rounded-3xl border border-orange-100 shadow-card overflow-hidden h-[calc(100dvh-15rem)] min-h-[22rem] sm:h-[70vh] sm:min-h-[520px] flex-col ${
              hasActiveChat ? 'hidden xl:flex' : 'flex'
            }`}
          >
            <div className="px-5 py-4 border-b border-orange-100 bg-[#FFFCFA] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-bold text-lg">Percakapan</h3>
                  <p className="text-xs text-muted">{conversations.length} nomor</p>
                </div>
                <button
                  onClick={() => setNewChatOpen(true)}
                  className="text-xs font-semibold px-3 py-2 rounded-xl bg-brand-500 text-white hover:bg-brand-600 shadow-soft"
                >
                  + Baru
                </button>
              </div>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted">
                  <IconSearch />
                </span>
                <input
                  value={convSearch}
                  onChange={(e) => setConvSearch(e.target.value)}
                  placeholder="Cari percakapan…"
                  className="w-full rounded-xl border border-orange-100 bg-white pl-9 pr-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-orange-50">
              {convLoading && conversations.length === 0 && (
                <p className="p-5 text-sm text-muted">Memuat percakapan…</p>
              )}
              {!convLoading && filteredConversations.length === 0 && (
                <div className="p-6 text-center space-y-2">
                  <p className="text-sm font-semibold text-ink">Belum ada percakapan</p>
                  <p className="text-xs text-muted">
                    {convSearch ? 'Tidak ada percakapan yang cocok dengan pencarian.' : 'Mulai chat baru untuk mengirim pesan.'}
                  </p>
                </div>
              )}
              {filteredConversations.map((c) => {
                const isActive = activeChatId === c.chatId;
                const s = c.last ? statusTone(c.last.status) : null;
                const kind = chatKindLabel(c.chatId);
                return (
                  <button
                    key={c.chatId}
                    title={c.chatId}
                    onClick={() => openConversation(c.chatId)}
                    className={`w-full text-left px-4 py-3.5 transition flex gap-3 ${
                      isActive ? 'bg-brand-50' : 'hover:bg-brand-50/50'
                    }`}
                  >
                    <span
                      className={`w-10 h-10 shrink-0 rounded-2xl grid place-items-center text-xs font-extrabold ${
                        isActive ? 'bg-brand-500 text-white' : 'bg-brand-100 text-brand-700'
                      }`}
                    >
                      {initials(conversationTitle(c) || c.chatId)}
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-sm truncate flex items-center gap-1.5 min-w-0">
                          <span className="truncate">{conversationTitle(c)}</span>
                          {hasDisplayName(c) && (kind === 'Pribadi' || isResolvedLid(c)) && (
                            <span className="shrink-0 text-[10px] font-medium text-muted">
                              {conversationLabel(c)}
                            </span>
                          )}
                          {kind !== 'Pribadi' && !isResolvedLid(c) && (
                            <span
                              className={`shrink-0 text-[9px] font-bold px-1.5 py-0.5 rounded-full ${
                                kind === 'Grup'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : kind === 'LID'
                                    ? 'bg-violet-50 text-violet-700'
                                    : 'bg-sky-50 text-sky-700'
                              }`}
                            >
                              {kind}
                            </span>
                          )}
                        </span>
                        <span className="text-[11px] text-muted shrink-0">{fmtListTime(c.last?.created_at)}</span>
                      </span>
                      <span className="mt-1 flex items-center justify-between gap-2">
                        <span className="text-xs text-muted truncate">
                          {c.last ? (
                            <>
                              {c.last.direction === 'out'
                                ? 'Anda: '
                                : isGroupOrNewsletter(c.chatId)
                                  ? senderName(c.last) || senderNumber(c.last)
                                    ? `${senderName(c.last) || senderNumber(c.last)}: `
                                    : ''
                                  : ''}
                              {previewText(c.last)}
                            </>
                          ) : (
                            'Belum ada pesan'
                          )}
                        </span>
                        {c.count > 0 && (
                          <span className="shrink-0 min-w-[20px] text-center text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-brand-100 text-brand-700">
                            {c.count}
                          </span>
                        )}
                      </span>
                      {c.last && s && (
                        <span className="mt-1.5 flex items-center gap-1.5">
                          <span className={`w-1.5 h-1.5 rounded-full ${s.dot}`} />
                          <span className="text-[10px] text-muted">{s.label}</span>
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Panel chat */}
          <div
            className={`bg-white rounded-3xl border border-orange-100 shadow-card overflow-hidden h-[calc(100dvh-15rem)] min-h-[22rem] sm:h-[70vh] sm:min-h-[520px] flex-col ${
              hasActiveChat ? 'flex' : 'hidden xl:flex'
            }`}
          >
            {!activeChatId ? (
              <div className="flex-1 grid place-items-center p-8 text-center">
                <div className="max-w-xs space-y-3">
                  <div className="mx-auto w-20 h-20 rounded-3xl bg-brand-50 text-brand-400 grid place-items-center">
                    <IconChat />
                  </div>
                  <h3 className="text-lg font-bold">Pilih percakapan</h3>
                  <p className="text-sm text-muted">
                    Buka salah satu percakapan di sebelah kiri untuk melihat pesan dan membalas. Pesan tidak
                    ditampilkan sampai chat dibuka.
                  </p>
                  <button
                    onClick={() => setNewChatOpen(true)}
                    className="px-4 py-2.5 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold shadow-soft"
                  >
                    Mulai percakapan baru
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="px-5 py-4 border-b border-orange-100 bg-[#FFFCFA] flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <button
                      onClick={() => setActiveChatId(null)}
                      className="xl:hidden px-2.5 py-1.5 rounded-xl border border-orange-100 text-muted hover:bg-brand-50 text-sm"
                      title="Kembali ke daftar percakapan"
                    >
                      ←
                    </button>
                    <span className="w-10 h-10 shrink-0 rounded-2xl bg-brand-500 text-white grid place-items-center text-xs font-extrabold">
                      {initials(
                        (activeConversation ? conversationTitle(activeConversation) : '') || activeChatId
                      )}
                    </span>
                    <div className="min-w-0">
                      <h3
                        className="font-bold text-base md:text-lg truncate flex items-center gap-2"
                        title={activeChatId}
                      >
                        <span className="truncate">
                          {activeConversation
                            ? conversationTitle(activeConversation)
                            : chatDigits(activeChatId) || activeChatId}
                        </span>
                        {(chatKindLabel(activeChatId) === 'Grup' ||
                          chatKindLabel(activeChatId) === 'Newsletter' ||
                          (activeConversation && !isResolvedLid(activeConversation))) && (
                          <span className="shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full bg-brand-50 text-brand-700 border border-orange-100">
                            {chatKindLabel(activeChatId)}
                          </span>
                        )}
                      </h3>
                      <p className="text-[11px] text-muted truncate" title={activeChatId}>
                        {activeConversation && hasDisplayName(activeConversation)
                          ? `${conversationLabel(activeConversation)} · `
                          : ''}
                        {activeDeviceName} · {chat?.total ?? chatItems.length} pesan
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      loadChat(activeChatId);
                      loadConversations(deviceId, { silent: true });
                      loadSummary(deviceId, { silent: true });
                      loadWa(deviceId);
                    }}
                    className="shrink-0 text-xs font-semibold px-3 py-2 rounded-xl border border-orange-100 text-muted hover:bg-brand-50"
                  >
                    Segarkan
                  </button>
                </div>

                <div
                  ref={messagesBoxRef}
                  onScroll={handleChatScroll}
                  className="flex-1 overflow-y-auto px-4 md:px-6 py-5 space-y-4 bg-[#FFFDFB]"
                >
                  {chat?.loading && !chat?.loaded && (
                    <div className="space-y-3">
                      <div className="h-12 w-2/3 rounded-2xl bg-brand-50 animate-pulse" />
                      <div className="h-16 w-1/2 rounded-2xl bg-brand-50 animate-pulse ml-auto" />
                      <div className="h-12 w-3/5 rounded-2xl bg-brand-50 animate-pulse" />
                    </div>
                  )}

                  {chat?.loaded && visibleChatMessages.length === 0 && (
                    <div className="h-full grid place-items-center text-center">
                      <div className="space-y-1">
                        <p className="text-sm font-semibold text-ink">
                          {chatItems.length === 0 ? 'Belum ada pesan di chat ini' : 'Tidak ada pesan yang cocok'}
                        </p>
                        <p className="text-xs text-muted">
                          {chatItems.length === 0
                            ? 'Tulis pesan di bawah untuk memulai percakapan.'
                            : 'Coba ubah filter atau kata kunci pencarian.'}
                        </p>
                      </div>
                    </div>
                  )}

                  {dayGroups.map((group) => (
                    <div key={group.key} className="space-y-3">
                      <div className="flex justify-center">
                        <span className="px-3 py-1 rounded-full bg-white border border-orange-100 text-[11px] font-semibold text-muted shadow-card">
                          {group.label}
                        </span>
                      </div>
                      {group.items.map((m) => {
                        const isOut = m.direction === 'out';
                        const st = statusTone(m.status);
                        return (
                          <div key={m.id} className={`flex ${isOut ? 'justify-end' : 'justify-start'}`}>
                            <div
                              data-wa-id={m.wa_message_id || undefined}
                              className={`max-w-[85%] md:max-w-[70%] rounded-2xl px-3.5 py-2.5 shadow-card border transition-shadow ${
                                isOut
                                  ? 'bg-brand-500 border-brand-500 text-white rounded-br-md'
                                  : 'bg-white border-orange-100 rounded-bl-md'
                              } ${
                                m.wa_message_id && highlightId === m.wa_message_id
                                  ? 'ring-4 ring-amber-300/70'
                                  : ''
                              }`}
                            >
                              {isGroupOrNewsletter(activeChatId || m.chat_id || '') && (
                                <div
                                  className={`mb-1 text-[11px] font-bold leading-tight break-words ${
                                    isOut ? 'text-white/90' : 'text-brand-700'
                                  }`}
                                >
                                  {isOut ? 'Anda' : senderLabel(m) || 'Pengirim tidak diketahui'}
                                </div>
                              )}

                              {m.quoted_wa_message_id && (
                                <button
                                  type="button"
                                  onClick={() => scrollToMessage(m.quoted_wa_message_id)}
                                  title="Lihat pesan yang dikutip"
                                  className={`mb-1.5 w-full text-left rounded-xl px-2.5 py-1.5 border-l-4 transition ${
                                    isOut
                                      ? 'bg-white/15 border-white/70 text-white hover:bg-white/20'
                                      : 'bg-brand-50/80 border-brand-400 text-ink hover:bg-brand-100/70'
                                  }`}
                                >
                                  <span
                                    className={`block text-[11px] font-bold leading-tight ${
                                      isOut ? 'text-white/90' : 'text-brand-700'
                                    }`}
                                  >
                                    {quotedSender(m)}
                                  </span>
                                  <span
                                    className={`block text-xs whitespace-pre-wrap break-words max-h-10 overflow-hidden leading-snug ${
                                      isOut ? 'text-white/80' : 'text-muted'
                                    }`}
                                  >
                                    {quotedSnippet(m)}
                                  </span>
                                </button>
                              )}

                              {m.body || m.caption ? (
                                <p className="text-sm whitespace-pre-wrap break-words leading-relaxed">
                                  {m.body || m.caption}
                                </p>
                              ) : null}

                              {m.media_path && (
                                <div className={`${m.body || m.caption ? 'mt-2' : ''} space-y-2`}>
                                  {m.type === 'image' && (
                                    <img
                                      src={mediaUrl(m)}
                                      alt={m.caption || 'Media'}
                                      className="rounded-xl max-h-52 w-full object-cover border border-orange-100 cursor-pointer"
                                      onClick={() => setPreview(m)}
                                    />
                                  )}

                                  {m.type === 'video' && (
                                    <video
                                      controls
                                      src={mediaUrl(m)}
                                      className="rounded-xl w-full max-h-64 border border-orange-100"
                                    />
                                  )}

                                  {m.type === 'audio' && (
                                    <audio controls className="w-full max-w-[260px]">
                                      <source src={mediaUrl(m)} type={m.media_mime || 'audio/mpeg'} />
                                    </audio>
                                  )}

                                  {m.type === 'document' && (
                                    <button
                                      onClick={() => setPreview(m)}
                                      className={`w-full text-left p-3 rounded-xl border ${
                                        isOut
                                          ? 'bg-white/15 border-white/30 hover:bg-white/20'
                                          : 'bg-brand-50 border-orange-100 hover:bg-brand-100'
                                      }`}
                                    >
                                      <p className={`text-xs font-semibold ${isOut ? 'text-white' : 'text-brand-700'}`}>
                                        Dokumen
                                      </p>
                                      <p
                                        className={`text-xs mt-1 truncate ${
                                          isOut ? 'text-white/80' : 'text-muted'
                                        }`}
                                      >
                                        {m.media_path?.split('/').pop()}
                                      </p>
                                    </button>
                                  )}
                                </div>
                              )}

                              <div
                                className={`mt-1.5 flex items-center justify-end gap-1.5 flex-wrap text-[10px] ${
                                  isOut ? 'text-white/80' : 'text-muted'
                                }`}
                              >
                                {!!m.wa_message_id && (
                                  <button
                                    type="button"
                                    onClick={() => startReply(m)}
                                    title="Balas pesan ini"
                                    className={`mr-auto inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full font-semibold transition ${
                                      isOut
                                        ? 'bg-white/15 text-white hover:bg-white/25'
                                        : 'bg-brand-50 text-brand-700 hover:bg-brand-100'
                                    }`}
                                  >
                                    <IconReply />
                                    <span>Balas</span>
                                  </button>
                                )}
                                <span
                                  className={`px-1.5 py-0.5 rounded-full font-semibold ${
                                    isOut ? 'bg-white/15 text-white' : sourceTone(m.source).className
                                  }`}
                                >
                                  {sourceTone(m.source).label}
                                </span>
                                {!isOut && (
                                  <span className={`px-1.5 py-0.5 rounded-full font-semibold ${st.className}`}>
                                    {st.label}
                                  </span>
                                )}
                                <span>{fmtClock(m.created_at)}</span>
                                {isOut && (
                                  <>
                                    <span className="font-semibold">{m.status === 'failed' ? 'Gagal' : statusTone(m.status).label}</span>
                                    <span className="font-bold tracking-tight">{statusTicks(m.status)}</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>

                <form onSubmit={sendMessage} className="p-3 md:p-4 border-t border-orange-100 bg-white space-y-2">
                  {replyTo && (
                    <div className="flex items-start gap-2 rounded-xl border-l-4 border-brand-500 bg-brand-50/70 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] font-bold text-brand-700">
                          Membalas {replyTo.direction === 'out' ? 'Anda' : senderLabel(replyTo) || 'pesan ini'}
                        </p>
                        <p className="text-xs text-muted truncate">{previewText(replyTo)}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setReplyTo(null)}
                        title="Batalkan balasan"
                        aria-label="Batalkan balasan"
                        className="shrink-0 w-6 h-6 grid place-items-center rounded-full text-muted hover:bg-white hover:text-rose-600"
                      >
                        ×
                      </button>
                    </div>
                  )}
                  <div className="flex items-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowAttach(true)}
                      title="Lampirkan media"
                      className="shrink-0 w-11 h-11 rounded-2xl border border-orange-100 bg-white hover:bg-brand-50 text-brand-700 grid place-items-center shadow-soft"
                    >
                      <IconClip />
                    </button>
                    <textarea
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                      onKeyDown={handleChatKeyDown}
                      placeholder={replyTo ? 'Tulis balasan…' : 'Tulis pesan…'}
                      rows={1}
                      className="flex-1 resize-none rounded-2xl border border-orange-100 bg-brand-50/40 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200 max-h-32"
                    />
                    <button
                      disabled={!canSend}
                      className="shrink-0 h-11 rounded-2xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold px-4 shadow-soft disabled:opacity-60 inline-flex items-center gap-2"
                    >
                      <IconSend />
                      <span className="hidden sm:inline">{sending ? 'Mengirim…' : 'Kirim'}</span>
                    </button>
                  </div>
                  <p className="text-[11px] text-muted px-1">Enter untuk kirim · Shift+Enter untuk baris baru</p>
                </form>
              </>
            )}
          </div>
        </section>
      ) : (
        <section className="bg-white rounded-3xl border border-orange-100 shadow-card overflow-hidden">
          <div className="px-6 py-5 border-b border-orange-100 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-lg">Log Pesan (Tabel)</h3>
              <p className="text-sm text-muted">Data pesan dari database, terbaru di atas.</p>
            </div>
            <button
              onClick={() => loadTable(deviceId)}
              className="text-xs font-semibold px-3 py-2 rounded-xl border border-orange-100 text-muted hover:bg-brand-50"
            >
              Segarkan
            </button>
          </div>

          <div className="flex flex-wrap gap-3 px-6 pt-5 pb-4">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari nomor / isi pesan…"
              className="flex-1 min-w-[200px] rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-brand-200"
            />
            <select
              value={dirFilter}
              onChange={(e) => setDirFilter(e.target.value as any)}
              className="rounded-xl border border-orange-100 bg-brand-50/30 px-3 py-2.5 text-sm"
            >
              <option value="all">Semua arah</option>
              <option value="in">Masuk</option>
              <option value="out">Keluar</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-xl border border-orange-100 bg-brand-50/30 px-3 py-2.5 text-sm"
            >
              <option value="all">Semua status</option>
              <option value="pending">Pending</option>
              <option value="sent">Terkirim</option>
              <option value="delivered">Diterima</option>
              <option value="read">Terbaca</option>
              <option value="failed">Gagal</option>
            </select>
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="rounded-xl border border-orange-100 bg-brand-50/30 px-3 py-2.5 text-sm"
            >
              <option value="all">Semua sumber</option>
              <option value="rest_api">REST API</option>
              <option value="pesan_murni">Pesan Murni</option>
            </select>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-[#FFFBF8] text-left text-xs uppercase text-muted">
                <tr>
                  <th className="px-5 py-4">Waktu</th>
                  <th className="px-4 py-4">Nomor</th>
                  <th className="px-4 py-4">Arah</th>
                  <th className="px-4 py-4">Sumber</th>
                  <th className="px-4 py-4">Tipe</th>
                  <th className="px-4 py-4">Status</th>
                  <th className="px-4 py-4">Isi</th>
                  <th className="px-4 py-4">Media</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-orange-50">
                {tableLoading && (
                  <tr>
                    <td colSpan={8} className="px-5 py-8 text-center text-muted">
                      Memuat...
                    </td>
                  </tr>
                )}

                {!tableLoading && filteredTable.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-5 py-8 text-center text-muted">
                      Tidak ada pesan yang cocok.
                    </td>
                  </tr>
                )}

                {!tableLoading &&
                  filteredTable.map((m) => (
                    <tr key={m.id} className="hover:bg-brand-50/30">
                      <td className="px-5 py-4 text-xs text-muted whitespace-nowrap">{fmtTime(m.created_at)}</td>
                      <td className="px-4 py-4 whitespace-nowrap">
                        <div title={m.chat_id || undefined}>{m.display_name || messageLabel(m)}</div>
                        {m.display_name && (
                          <div className="text-[10px] text-muted mt-0.5">{messageLabel(m)}</div>
                        )}
                        {isGroupOrNewsletter(m.chat_id || '') && (
                          <div className="text-[10px] text-muted mt-0.5" title={m.sender_jid || undefined}>
                            Pengirim: {m.direction === 'out' ? 'Anda' : senderLabel(m) || '-'}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-4">
                        <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-xs font-semibold">
                          {m.direction === 'in' ? 'Masuk' : 'Keluar'}
                        </span>
                      </td>
                      <td className="px-4 py-4">
                        <span
                          className={`px-2.5 py-1 rounded-full text-xs font-semibold ${sourceTone(m.source).className}`}
                        >
                          {sourceTone(m.source).label}
                        </span>
                      </td>
                      <td className="px-4 py-4 text-xs text-muted">{m.type}</td>
                      <td className="px-4 py-4">
                        <span
                          className={`px-2.5 py-1 rounded-full text-xs font-semibold ${statusTone(m.status).className}`}
                        >
                          {statusTone(m.status).label}
                        </span>
                      </td>
                      <td className="px-4 py-4 max-w-[280px]">
                        <div className="truncate">{m.body || m.caption || '-'}</div>
                        {m.quoted_wa_message_id && (
                          <div className="text-[10px] text-muted truncate mt-0.5">
                            ↩ {quotedSender(m)}: {quotedSnippet(m)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-4">
                        {m.media_path && (
                          <button
                            onClick={() => setPreview(m)}
                            className="px-2.5 py-1.5 rounded-lg bg-orange-50 text-brand-700 text-xs font-semibold hover:bg-brand-100"
                          >
                            Lihat
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Modal mulai percakapan baru */}
      {newChatOpen && (
        <div className="fixed inset-0 z-50 grid place-items-center p-4 bg-black/35" onClick={() => setNewChatOpen(false)}>
          <form
            onSubmit={startNewChat}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-white rounded-3xl border border-orange-100 shadow-2xl overflow-hidden"
          >
            <div className="px-6 py-5 border-b border-orange-100 bg-[#FFFCFA] flex items-center justify-between">
              <h3 className="text-lg font-extrabold">Percakapan baru</h3>
              <button
                type="button"
                onClick={() => setNewChatOpen(false)}
                className="px-3 py-1.5 rounded-xl border border-orange-100 hover:bg-brand-50 text-sm"
              >
                Tutup
              </button>
            </div>
            <div className="p-6 space-y-4">
              <label className="block">
                <span className="text-sm font-semibold">Nomor WhatsApp / Chat ID tujuan</span>
                <input
                  value={newNumber}
                  onChange={(e) => setNewNumber(e.target.value)}
                  placeholder="6281234567890 atau 120363...@g.us"
                  autoFocus
                  className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                />
                <span className="text-xs text-muted mt-1 block">
                  Nomor format internasional tanpa +, atau JID penuh: grup (...@g.us), LID (...@lid), newsletter
                  (...@newsletter).
                </span>
              </label>
              <button className="w-full rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold py-3 shadow-soft">
                Buka percakapan
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Media preview */}
      {preview && (
        <div className="fixed inset-0 z-50 grid place-items-center p-4 bg-black/40" onClick={() => setPreview(null)}>
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-3xl bg-white rounded-3xl border border-orange-100 shadow-2xl overflow-hidden"
          >
            <div className="px-6 py-5 border-b border-orange-100 bg-[#FFFCFA] flex items-center justify-between">
              <div>
                <h3 className="text-xl font-extrabold">Preview Media</h3>
                <p className="text-sm text-muted mt-0.5">
                  {preview.display_name ? `${preview.display_name} · ` : ''}
                  {messageLabel(preview)}
                </p>
              </div>
              <button
                onClick={() => setPreview(null)}
                className="px-3 py-1.5 rounded-xl border border-orange-100 hover:bg-brand-50 text-sm"
              >
                Tutup
              </button>
            </div>

            <div className="p-6 grid place-items-center">
              {preview.media_mime?.startsWith('image/') && (
                <img
                  src={apiUrl(`/api/v1/media/${preview.id}?token=${getToken()}`)}
                  alt={preview.caption || 'Media'}
                  className="max-h-[60vh] rounded-xl border border-orange-100"
                />
              )}
              {preview.media_mime?.startsWith('video/') && (
                <video
                  controls
                  className="max-h-[60vh] rounded-xl border border-orange-100"
                  src={apiUrl(`/api/v1/media/${preview.id}?token=${getToken()}`)}
                />
              )}
              {preview.media_mime?.startsWith('audio/') && (
                <audio controls className="w-full">
                  <source
                    src={apiUrl(`/api/v1/media/${preview.id}?token=${getToken()}`)}
                    type={preview.media_mime || 'audio/mpeg'}
                  />
                </audio>
              )}
              {preview.media_mime?.startsWith('application/') && (
                <div className="text-center">
                  <p className="text-sm font-semibold">Dokumen</p>
                  <p className="text-xs text-muted mt-1">{preview.media_path?.split('/').pop()}</p>
                  <a
                    href={apiUrl(`/api/v1/media/${preview.id}?token=${getToken()}`)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-block mt-3 px-4 py-2.5 rounded-xl bg-brand-500 text-white text-sm font-semibold shadow-soft"
                  >
                    Buka / Unduh
                  </a>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showAttach && activeChatId && (
        <div className="fixed inset-0 z-50 grid place-items-center p-4 bg-black/30" onClick={() => setShowAttach(false)}>
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white rounded-3xl border border-orange-100 shadow-2xl"
          >
            <div className="px-6 py-5 border-b border-orange-100 bg-[#FFFCFA] flex items-center justify-between">
              <div>
                <h3 className="text-lg font-extrabold">Lampirkan media</h3>
                <p className="text-xs text-muted mt-0.5">Dikirim ke percakapan yang sedang dibuka.</p>
              </div>
              <button
                onClick={() => setShowAttach(false)}
                className="px-3 py-1.5 rounded-xl border border-orange-100 hover:bg-brand-50 text-sm"
              >
                Tutup
              </button>
            </div>
            <form onSubmit={sendMedia} className="p-6 space-y-4">
              <div>
                <span className="text-sm font-semibold">Tipe media</span>
                <div className="mt-2 grid grid-cols-4 gap-2">
                  {(['image', 'video', 'audio', 'document'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setMediaType(t)}
                      className={`py-2.5 rounded-xl text-sm font-semibold border transition ${
                        mediaType === t
                          ? 'bg-brand-500 text-white border-brand-500'
                          : 'border-orange-100 text-muted hover:bg-brand-50'
                      }`}
                    >
                      {t === 'image' ? 'Gambar' : t === 'video' ? 'Video' : t === 'audio' ? 'Audio' : 'Dokumen'}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block">
                <span className="text-sm font-semibold">File</span>
                <input
                  ref={mediaFileRef}
                  type="file"
                  className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm"
                  required
                />
              </label>

              <label className="block">
                <span className="text-sm font-semibold">Caption (opsional)</span>
                <input
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="Keterangan"
                  className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm"
                />
              </label>

              <button
                disabled={sending}
                className="w-full rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold py-3 shadow-soft disabled:opacity-60"
              >
                {sending ? 'Mengirim…' : 'Kirim Media'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
