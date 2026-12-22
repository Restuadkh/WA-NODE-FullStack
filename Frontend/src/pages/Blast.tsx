import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { normalizePhoneNumber } from '../lib/phone';
import { fmtDateTime } from '../lib/time';

type Device = { id: string; name: string; number: string };

type Campaign = {
  id: string;
  device_id: string;
  device_name?: string | null;
  name: string;
  message_type: string;
  body: string | null;
  media_path: string | null;
  media_mime: string | null;
  file_name: string | null;
  delay_min: number;
  delay_max: number;
  daily_limit: number;
  scheduled_at: string | null;
  next_send_at: string | null;
  status: 'draft' | 'running' | 'paused' | 'completed' | 'canceled';
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  total: number;
  pending: number;
  sent: number;
  sent_count?: number;
  delivered?: number;
  read?: number;
  failed: number;
};

type Recipient = {
  id: string;
  chat_id: string;
  number: string;
  name: string | null;
  status: string;
  message_id: string | null;
  wa_message_id: string | null;
  error: string | null;
  sent_at: string | null;
  created_at: string;
};

type Contact = {
  chatId: string;
  number: string | null;
  name: string | null;
  kind: string;
};

type DraftRecipient = { chatId: string; number: string; name: string };

const CAMPAIGN_STATUS: Record<string, { label: string; className: string; dot: string }> = {
  draft: { label: 'Draft', className: 'bg-slate-100 text-slate-600', dot: 'bg-slate-400' },
  running: { label: 'Berjalan', className: 'bg-emerald-50 text-emerald-700', dot: 'bg-emerald-500' },
  paused: { label: 'Dijeda', className: 'bg-amber-50 text-amber-700', dot: 'bg-amber-400' },
  completed: { label: 'Selesai', className: 'bg-sky-50 text-sky-700', dot: 'bg-sky-500' },
  canceled: { label: 'Dibatalkan', className: 'bg-rose-50 text-rose-700', dot: 'bg-rose-500' }
};

const RECIPIENT_STATUS: Record<string, { label: string; className: string }> = {
  pending: { label: 'Menunggu', className: 'bg-amber-50 text-amber-700' },
  sent: { label: 'Terkirim', className: 'bg-emerald-50 text-emerald-700' },
  delivered: { label: 'Sampai', className: 'bg-emerald-50 text-emerald-700' },
  read: { label: 'Dibaca', className: 'bg-sky-50 text-sky-700' },
  failed: { label: 'Gagal', className: 'bg-rose-50 text-rose-700' },
  skipped: { label: 'Dilewati', className: 'bg-slate-100 text-slate-600' }
};

const INVALID_NUMBER_RE =
  /(tidak terdaftar|tidak valid|not on whatsapp|invalid number|NUMBER_NOT_ON_WHATSAPP|INVALID_NUMBER)/i;

const TYPE_LABEL: Record<string, string> = {
  text: 'Teks',
  image: 'Gambar',
  video: 'Video',
  audio: 'Audio',
  document: 'Dokumen'
};

function statusTone(status: string) {
  return CAMPAIGN_STATUS[status] || CAMPAIGN_STATUS.draft;
}

function recipientTone(recipient: { status: string; error?: string | null }) {
  if (recipient.status === 'failed' && INVALID_NUMBER_RE.test(recipient.error || '')) {
    return { label: 'Nomor tidak valid', className: 'bg-rose-50 text-rose-700' };
  }
  return RECIPIENT_STATUS[recipient.status] || RECIPIENT_STATUS.pending;
}

function normalizeNumber(raw: string) {
  return String(raw || '').replace(/[^0-9]/g, '');
}

/** Normalisasi nomor / JID menjadi JID kanonik (format lokal ID -> 62...). */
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
  const normalized = normalizePhoneNumber(value);
  return normalized ? `${normalized}@s.whatsapp.net` : '';
}

function validTarget(raw: string) {
  const value = String(raw || '').trim();
  if (!value) return false;
  if (value.includes('@')) return /^[^@\s]+@[a-z0-9.-]+$/i.test(value);
  const digits = normalizePhoneNumber(value);
  return digits.length >= 8 && digits.length <= 18;
}

function renderPreview(template: string, name: string, number: string) {
  return String(template || '')
    .replace(/\{\{\s*(nama|name)\s*\}\}/gi, name || number)
    .replace(/\{\{\s*(nomor|number)\s*\}\}/gi, number);
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if ((ch === ',' || ch === ';' || ch === '\t') && !quoted) {
      out.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  out.push(current.trim());
  return out;
}

function toDraftRecipient(target: string, name?: string): DraftRecipient | null {
  if (!validTarget(target)) return null;
  const chatId = toChatId(target);
  const jidUser = String(target).split('@')[0].split(':')[0];
  const isPhoneJid = !target.includes('@') || /@(s\.whatsapp\.net|c\.us)$/i.test(chatId);
  const number = isPhoneJid ? normalizePhoneNumber(jidUser) : normalizeNumber(jidUser);
  if (!chatId || !number) return null;
  return { chatId, number, name: String(name || '').trim() };
}

function campaignProgress(c: Campaign) {
  const done = Number(c.sent || 0) + Number(c.failed || 0);
  const total = Number(c.total || 0);
  return total ? Math.min(100, Math.round((done / total) * 100)) : 0;
}

function IconMegaphone() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4">
      <path d="m3 11 18-5v12L3 13v-2Z" strokeLinejoin="round" />
      <path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" strokeLinecap="round" />
    </svg>
  );
}

function IconPlus() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4">
      <path d="M12 5v14M5 12h14" strokeLinecap="round" />
    </svg>
  );
}

function IconClose() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4">
      <path d="M6 6l12 12M18 6 6 18" strokeLinecap="round" />
    </svg>
  );
}

export default function Blast() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [deviceFilter, setDeviceFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [detail, setDetail] = useState<Campaign | null>(null);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [testNumber, setTestNumber] = useState('');
  const [testSending, setTestSending] = useState(false);

  const [wizardOpen, setWizardOpen] = useState(false);
  const [step, setStep] = useState(1);
  const [creating, setCreating] = useState(false);
  const [draftDeviceId, setDraftDeviceId] = useState('');
  const [campaignName, setCampaignName] = useState('');
  const [messageType, setMessageType] = useState('text');
  const [message, setMessage] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [delayMin, setDelayMin] = useState('15');
  const [delayMax, setDelayMax] = useState('45');
  const [dailyLimit, setDailyLimit] = useState('0');
  const [runMode, setRunMode] = useState<'now' | 'schedule' | 'draft'>('now');
  const [scheduledAt, setScheduledAt] = useState('');
  const [recipientsDraft, setRecipientsDraft] = useState<DraftRecipient[]>([]);
  const [pasteText, setPasteText] = useState('');
  const [sourceTab, setSourceTab] = useState<'paste' | 'csv' | 'contacts'>('paste');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [contactSearch, setContactSearch] = useState('');
  const [contactsLoading, setContactsLoading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const csvRef = useRef<HTMLInputElement | null>(null);

  async function loadDevices() {
    const data = await api<{ items: Device[] }>('/api/v1/devices?limit=100');
    setDevices(data.items || []);
  }

  async function loadCampaigns({ silent = false } = {}) {
    if (!silent) setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '100' });
      if (deviceFilter) params.set('deviceId', deviceFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      const data = await api<{ items: Campaign[] }>(`/api/v1/blast/campaigns?${params.toString()}`);
      setCampaigns(data.items || []);
    } catch (err: any) {
      if (!silent) setError(err.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    loadDevices().catch((err: any) => setError(err.message));
  }, []);

  useEffect(() => {
    loadCampaigns();
    const t = window.setInterval(() => loadCampaigns({ silent: true }), 5000);
    return () => window.clearInterval(t);
  }, [deviceFilter, statusFilter]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 4500);
    return () => window.clearTimeout(t);
  }, [notice]);

  async function openDetail(campaign: Campaign) {
    setDetail(campaign);
    setDetailLoading(true);
    setError(null);
    setTestNumber('');
    try {
      const data = await api<{ item: Campaign; recipients: { items: Recipient[] } }>(
        `/api/v1/blast/campaigns/${campaign.id}?limit=1000`
      );
      setDetail(data.item);
      setRecipients(data.recipients.items || []);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setDetailLoading(false);
    }
  }

  async function refreshDetail(id: string, silent = false) {
    if (!silent) setDetailLoading(true);
    try {
      const data = await api<{ item: Campaign; recipients: { items: Recipient[] } }>(
        `/api/v1/blast/campaigns/${id}?limit=1000`
      );
      setDetail(data.item);
      setRecipients(data.recipients.items || []);
    } catch (err: any) {
      if (!silent) setError(err.message);
    } finally {
      if (!silent) setDetailLoading(false);
    }
  }

  useEffect(() => {
    if (!detail) return;
    const t = window.setInterval(() => refreshDetail(detail.id, true), 4000);
    return () => window.clearInterval(t);
  }, [detail?.id]);

  async function campaignAction(action: string, success: string) {
    if (!detail) return;
    setError(null);
    try {
      await api(`/api/v1/blast/campaigns/${detail.id}/${action}`, { method: 'POST', body: '{}' });
      setNotice(success);
      await Promise.all([refreshDetail(detail.id, true), loadCampaigns({ silent: true })]);
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function deleteCampaign() {
    if (!detail) return;
    if (!window.confirm(`Hapus campaign "${detail.name}"? Riwayat pesan yang sudah terkirim tetap ada.`)) return;
    setError(null);
    try {
      await api(`/api/v1/blast/campaigns/${detail.id}`, { method: 'DELETE' });
      setDetail(null);
      setRecipients([]);
      setNotice('Campaign dihapus.');
      await loadCampaigns({ silent: true });
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function sendTest() {
    if (!detail || !testNumber.trim()) return;
    setError(null);
    setTestSending(true);
    try {
      await api(`/api/v1/blast/campaigns/${detail.id}/test`, {
        method: 'POST',
        body: JSON.stringify({ number: testNumber.trim() })
      });
      setNotice('Pesan uji masuk antrean pengiriman.');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setTestSending(false);
    }
  }

  const filteredDevices = devices;

  function resetWizard() {
    setStep(1);
    setDraftDeviceId(devices[0]?.id || '');
    setCampaignName('');
    setMessageType('text');
    setMessage('');
    setFile(null);
    setDelayMin('15');
    setDelayMax('45');
    setDailyLimit('0');
    setRunMode('now');
    setScheduledAt('');
    setRecipientsDraft([]);
    setPasteText('');
    setSourceTab('paste');
    setContacts([]);
    setContactSearch('');
    if (fileRef.current) fileRef.current.value = '';
    if (csvRef.current) csvRef.current.value = '';
  }

  function openWizard() {
    resetWizard();
    setWizardOpen(true);
    setError(null);
  }

  function switchDraftDevice(id: string) {
    setDraftDeviceId(id);
    setRecipientsDraft([]);
    setContacts([]);
  }

  async function loadContacts(deviceId = draftDeviceId) {
    if (!deviceId) return;
    setContactsLoading(true);
    try {
      const data = await api<{ items: Contact[] }>(
        `/api/v1/blast/contacts?deviceId=${encodeURIComponent(deviceId)}`
      );
      setContacts(data.items || []);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setContactsLoading(false);
    }
  }

  useEffect(() => {
    if (wizardOpen && sourceTab === 'contacts' && draftDeviceId) {
      loadContacts(draftDeviceId);
    }
  }, [wizardOpen, sourceTab, draftDeviceId]);

  function addRecipients(list: DraftRecipient[]) {
    if (!list.length) return;
    setRecipientsDraft((prev) => {
      const map = new Map(prev.map((r) => [r.chatId, r]));
      for (const r of list) {
        if (!map.has(r.chatId)) map.set(r.chatId, r);
      }
      return Array.from(map.values());
    });
  }

  function addPasted() {
    const lines = pasteText.split(/\r?\n/);
    const parsed: DraftRecipient[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const [target, ...rest] = trimmed.split(/[,;\t]/);
      const recipient = toDraftRecipient(target, rest.join(' ').trim());
      if (recipient) parsed.push(recipient);
    }
    if (!parsed.length) {
      setError('Tidak ada nomor valid. Format: 6281234567890 atau 6281234567890,Nama.');
      return;
    }
    addRecipients(parsed);
    setPasteText('');
    setError(null);
    setNotice(`${parsed.length} penerima ditambahkan.`);
  }

  async function addCsv(fileValue: File | null) {
    if (!fileValue) return;
    try {
      const text = await fileValue.text();
      const parsed: DraftRecipient[] = [];
      const rows = text.split(/\r?\n/).filter((l) => l.trim());
      rows.forEach((line, index) => {
        const cols = parseCsvLine(line);
        const first = cols[0] || '';
        if (index === 0 && !validTarget(first)) return;
        const target = first.replace(/^\+/, '');
        const recipient = toDraftRecipient(target, cols[1] || '');
        if (recipient) parsed.push(recipient);
      });
      if (!parsed.length) {
        setError('CSV tidak berisi nomor valid. Gunakan kolom pertama nomor, kolom kedua nama.');
        return;
      }
      addRecipients(parsed);
      setError(null);
      setNotice(`${parsed.length} penerima dari CSV ditambahkan.`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      if (csvRef.current) csvRef.current.value = '';
    }
  }

  function toggleContact(contact: Contact) {
    const target = contact.number || contact.chatId;
    const recipient = toDraftRecipient(target, contact.name || '');
    if (!recipient) {
      setError('Kontak ini tidak punya nomor valid, gunakan JID dari percakapan.');
      return;
    }
    const exists = recipientsDraft.some((r) => r.chatId === recipient.chatId);
    if (exists) {
      setRecipientsDraft((prev) => prev.filter((r) => r.chatId !== recipient.chatId));
    } else {
      setRecipientsDraft((prev) => [...prev, recipient]);
    }
  }

  const filteredContacts = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) =>
        c.chatId.toLowerCase().includes(q) ||
        String(c.number || '').toLowerCase().includes(q) ||
        String(c.name || '').toLowerCase().includes(q)
    );
  }, [contacts, contactSearch]);

  function validateStep(targetStep: number) {
    if (targetStep >= 2) {
      if (!draftDeviceId) return 'Pilih device pengirim dulu.';
      if (!campaignName.trim()) return 'Nama campaign wajib diisi.';
    }
    if (targetStep >= 3) {
      if (!recipientsDraft.length) return 'Tambahkan minimal satu penerima.';
    }
    if (targetStep >= 4) {
      if (!message.trim()) return 'Isi pesan blast wajib diisi.';
      if (messageType !== 'text' && !file) return 'File media wajib dipilih.';
      if (runMode === 'schedule' && !scheduledAt) return 'Tanggal/jadwal wajib diisi.';
    }
    return null;
  }

  function goStep(next: number) {
    if (next > step) {
      const err = validateStep(next);
      if (err) {
        setError(err);
        return;
      }
    }
    setError(null);
    setStep(next);
  }

  async function submitCampaign() {
    const err = validateStep(4);
    if (err) {
      setError(err);
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const form = new FormData();
      form.set('deviceId', draftDeviceId);
      form.set('name', campaignName.trim());
      form.set('type', messageType);
      form.set('message', message);
      form.set('delayMin', delayMin);
      form.set('delayMax', delayMax);
      form.set('dailyLimit', dailyLimit);
      form.set('recipients', JSON.stringify(recipientsDraft));
      form.set('startNow', runMode === 'draft' ? '0' : '1');
      if (runMode === 'schedule' && scheduledAt) {
        form.set('scheduledAt', new Date(scheduledAt).toISOString());
      }
      if (file) form.set('file', file);

      const res = await api<{ item: Campaign }>('/api/v1/blast/campaigns', {
        method: 'POST',
        body: form as any
      });
      setWizardOpen(false);
      setNotice(
        runMode === 'draft'
          ? 'Campaign disimpan sebagai draft.'
          : runMode === 'schedule'
            ? 'Campaign dijadwalkan.'
            : 'Campaign mulai berjalan bertahap.'
      );
      await loadCampaigns({ silent: true });
      await openDetail(res.item);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setCreating(false);
    }
  }

  const previewRecipient = recipientsDraft[0];
  const previewName = previewRecipient?.name || 'Budi';
  const previewNumber = previewRecipient?.number || '6281234567890';

  const summary = useMemo(() => {
    return {
      total: campaigns.length,
      running: campaigns.filter((c) => c.status === 'running').length,
      completed: campaigns.filter((c) => c.status === 'completed').length,
      failed: campaigns.reduce((sum, c) => sum + Number(c.failed || 0), 0)
    };
  }, [campaigns]);

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-5 sm:space-y-6">
      <header className="flex flex-col md:flex-row md:items-end md:justify-between gap-3 sm:gap-4">
        <div>
          <p className="text-sm text-muted">Kirim pesan bertahap ke banyak nomor</p>
          <h1 className="text-2xl sm:text-3xl font-extrabold mt-1">Blast</h1>
          <p className="text-sm text-muted mt-2 max-w-2xl">
            Pengiriman masuk antrean satu per satu dengan jeda acak, bisa dijeda, dilanjutkan, dan
            status tiap nomor terlacak. Gunakan secara bertanggung jawab.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-xl border border-orange-100 overflow-hidden text-sm font-semibold">
            <span className="px-4 py-2.5 bg-brand-500 text-white">Blast</span>
            <Link to="/app/auto-reply" className="px-4 py-2.5 bg-white text-muted hover:bg-brand-50 hover:text-brand-700">
              Auto-Reply
            </Link>
          </div>
          <button
            onClick={openWizard}
            className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-brand-500 text-white text-sm font-semibold shadow-soft hover:bg-brand-600 transition"
          >
            <IconPlus />
            Buat Blast
          </button>
        </div>
      </header>

      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
          {notice}
        </div>
      )}

      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
        {[
          { label: 'Total campaign', value: summary.total, tone: 'bg-brand-50 text-brand-700' },
          { label: 'Sedang berjalan', value: summary.running, tone: 'bg-emerald-50 text-emerald-700' },
          { label: 'Selesai', value: summary.completed, tone: 'bg-sky-50 text-sky-700' },
          { label: 'Penerima gagal', value: summary.failed, tone: 'bg-rose-50 text-rose-700' }
        ].map((card) => (
          <div key={card.label} className="bg-white rounded-3xl border border-orange-100 shadow-card p-5">
            <p className="text-xs font-bold uppercase tracking-wider text-muted">{card.label}</p>
            <p className={`mt-3 inline-flex min-w-12 justify-center px-3 py-1.5 rounded-2xl text-2xl font-extrabold ${card.tone}`}>
              {card.value}
            </p>
          </div>
        ))}
      </div>

      <section className="bg-white rounded-3xl border border-orange-100 shadow-card overflow-hidden">
        <div className="px-5 py-4 border-b border-orange-100 flex flex-col lg:flex-row lg:items-center gap-3 justify-between">
          <div className="flex items-center gap-2 flex-wrap">
            {['all', 'draft', 'running', 'paused', 'completed', 'canceled'].map((status) => (
              <button
                key={status}
                onClick={() => setStatusFilter(status)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition ${
                  statusFilter === status
                    ? 'bg-brand-500 text-white shadow-soft'
                    : 'bg-brand-50/70 text-muted hover:text-brand-700'
                }`}
              >
                {status === 'all' ? 'Semua' : statusTone(status).label}
              </button>
            ))}
          </div>
          <select
            value={deviceFilter}
            onChange={(e) => setDeviceFilter(e.target.value)}
            className="rounded-xl border border-orange-100 bg-brand-50/30 px-3 py-2.5 text-sm min-w-[180px]"
          >
            <option value="">Semua device</option>
            {filteredDevices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </div>

        {loading ? (
          <p className="p-6 text-sm text-muted">Memuat campaign...</p>
        ) : campaigns.length === 0 ? (
          <div className="p-10 text-center">
            <div className="w-14 h-14 mx-auto rounded-3xl bg-brand-50 text-brand-500 grid place-items-center">
              <IconMegaphone />
            </div>
            <p className="mt-4 font-bold">Belum ada campaign</p>
            <p className="text-sm text-muted mt-1">Buat blast pertama untuk mengirim pesan bertahap.</p>
            <button
              onClick={openWizard}
              className="mt-5 inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-brand-500 text-white text-sm font-semibold"
            >
              <IconPlus />
              Buat Blast
            </button>
          </div>
        ) : (
          <div className="divide-y divide-orange-100/70">
            {campaigns.map((c) => {
              const tone = statusTone(c.status);
              const pct = campaignProgress(c);
              return (
                <button
                  key={c.id}
                  onClick={() => openDetail(c)}
                  className="w-full text-left px-5 py-4 hover:bg-brand-50/40 transition flex flex-col lg:flex-row lg:items-center gap-4"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold truncate">{c.name}</span>
                      <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold ${tone.className}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${tone.dot}`} />
                        {tone.label}
                      </span>
                      <span className="px-2 py-1 rounded-full bg-slate-100 text-slate-600 text-[11px] font-semibold">
                        {TYPE_LABEL[c.message_type] || c.message_type}
                      </span>
                    </div>
                    <p className="text-xs text-muted mt-1">
                      {c.device_name || c.device_id} · {fmtDateTime(c.created_at)}
                      {c.scheduled_at ? ` · jadwal ${fmtDateTime(c.scheduled_at)}` : ''}
                    </p>
                  </div>
                  <div className="w-full lg:w-64 shrink-0">
                    <div className="flex items-center justify-between text-[11px] text-muted mb-1.5">
                      <span>{pct}%</span>
                      <span>
                        {Number(c.sent || 0) + Number(c.failed || 0)}/{c.total || 0}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-brand-50 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-brand-400 to-brand-600"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="flex items-center gap-3 text-[11px] text-muted mt-1.5">
                      <span>{c.pending || 0} menunggu</span>
                      <span className="text-rose-600">{c.failed || 0} gagal</span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* ================= DETAIL MODAL ================= */}
      {detail && (
        <div className="fixed inset-0 z-50 bg-black/40 p-3 md:p-6 overflow-y-auto">
          <div className="mx-auto max-w-5xl bg-[#FFFCFA] rounded-3xl border border-orange-100 shadow-soft my-4">
            <div className="p-5 md:p-6 border-b border-orange-100 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-xl font-extrabold truncate">{detail.name}</h2>
                  <span className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${statusTone(detail.status).className}`}>
                    {statusTone(detail.status).label}
                  </span>
                </div>
                <p className="text-sm text-muted mt-1">
                  {detail.device_name || detail.device_id} · {TYPE_LABEL[detail.message_type] || detail.message_type} · jeda{' '}
                  {detail.delay_min}–{detail.delay_max} detik
                  {detail.daily_limit > 0 ? ` · maks ${detail.daily_limit}/hari` : ''}
                </p>
              </div>
              <button
                onClick={() => {
                  setDetail(null);
                  setRecipients([]);
                }}
                className="w-9 h-9 rounded-xl bg-white border border-orange-100 grid place-items-center text-muted hover:text-brand-700"
                aria-label="Tutup"
              >
                <IconClose />
              </button>
            </div>

            <div className="p-5 md:p-6 space-y-5">
              <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
                {[
                  ['Total', detail.total || 0, 'bg-brand-50 text-brand-700'],
                  ['Terkirim total', detail.sent || 0, 'bg-emerald-50 text-emerald-700'],
                  ['Sampai', detail.delivered || 0, 'bg-emerald-50 text-emerald-700'],
                  ['Dibaca', detail.read || 0, 'bg-sky-50 text-sky-700'],
                  ['Menunggu', detail.pending || 0, 'bg-amber-50 text-amber-700'],
                  ['Gagal', detail.failed || 0, 'bg-rose-50 text-rose-700']
                ].map(([label, value, tone]) => (
                  <div key={String(label)} className="bg-white rounded-2xl border border-orange-100 p-3.5">
                    <p className="text-[11px] uppercase tracking-wider text-muted font-bold">{label}</p>
                    <p className={`mt-2 inline-block px-2.5 py-1 rounded-xl text-lg font-extrabold ${tone}`}>{value}</p>
                  </div>
                ))}
              </div>

              <div className="bg-white rounded-2xl border border-orange-100 p-4">
                <p className="text-[11px] uppercase tracking-wider text-muted font-bold mb-2">Isi pesan</p>
                <p className="text-sm whitespace-pre-wrap break-words">{detail.body || '(kosong)'}</p>
                {detail.message_type !== 'text' && (
                  <p className="text-xs text-muted mt-2">
                    Media: {detail.file_name || detail.media_path?.split(/[\\/]/).pop() || '-'}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
                  <span>Dibuat {fmtDateTime(detail.created_at)}</span>
                  {detail.started_at && <span>Mulai {fmtDateTime(detail.started_at)}</span>}
                  {detail.scheduled_at && <span>Jadwal {fmtDateTime(detail.scheduled_at)}</span>}
                  {detail.next_send_at && detail.status === 'running' && (
                    <span>Kirim berikutnya {fmtDateTime(detail.next_send_at)}</span>
                  )}
                  {detail.finished_at && <span>Selesai {fmtDateTime(detail.finished_at)}</span>}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {detail.status === 'draft' && (
                  <button onClick={() => campaignAction('start', 'Campaign mulai berjalan.')} className="px-4 py-2.5 rounded-xl bg-brand-500 text-white text-sm font-semibold">
                    Mulai
                  </button>
                )}
                {detail.status === 'running' && (
                  <button onClick={() => campaignAction('pause', 'Campaign dijeda.')} className="px-4 py-2.5 rounded-xl bg-amber-500 text-white text-sm font-semibold">
                    Jeda
                  </button>
                )}
                {detail.status === 'paused' && (
                  <button onClick={() => campaignAction('resume', 'Campaign dilanjutkan.')} className="px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold">
                    Lanjutkan
                  </button>
                )}
                {Number(detail.failed || 0) > 0 && detail.status !== 'running' && (
                  <button onClick={() => campaignAction('retry-failed', 'Penerima gagal dikembalikan ke antrean.')} className="px-4 py-2.5 rounded-xl bg-white border border-orange-200 text-brand-700 text-sm font-semibold">
                    Retry gagal
                  </button>
                )}
                {['draft', 'running', 'paused'].includes(detail.status) && (
                  <button onClick={() => campaignAction('cancel', 'Campaign dihentikan.')} className="px-4 py-2.5 rounded-xl bg-white border border-rose-200 text-rose-600 text-sm font-semibold">
                    Hentikan
                  </button>
                )}
                {['draft', 'canceled', 'completed'].includes(detail.status) && (
                  <button onClick={deleteCampaign} className="px-4 py-2.5 rounded-xl bg-white border border-orange-100 text-muted text-sm font-semibold hover:text-rose-600">
                    Hapus
                  </button>
                )}

                <div className="flex items-center gap-2 ml-auto">
                  <input
                    value={testNumber}
                    onChange={(e) => setTestNumber(e.target.value)}
                    placeholder="Nomor uji, mis. 62812..."
                    className="w-48 rounded-xl border border-orange-100 bg-white px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                  />
                  <button
                    onClick={sendTest}
                    disabled={testSending || !testNumber.trim()}
                    className="px-4 py-2.5 rounded-xl bg-brand-50 text-brand-700 text-sm font-semibold disabled:opacity-50"
                  >
                    {testSending ? 'Mengirim...' : 'Test kirim'}
                  </button>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="font-bold">Penerima</h3>
                  <span className="text-xs text-muted">{recipients.length} baris</span>
                </div>
                {detailLoading && !recipients.length ? (
                  <p className="text-sm text-muted">Memuat penerima...</p>
                ) : (
                  <div className="bg-white rounded-2xl border border-orange-100 overflow-hidden">
                    <div className="max-h-[420px] overflow-y-auto">
                      <table className="w-full text-sm">
                        <thead className="bg-brand-50/60 text-left text-[11px] uppercase tracking-wider text-muted sticky top-0">
                          <tr>
                            <th className="px-4 py-3">Penerima</th>
                            <th className="px-4 py-3">Status</th>
                            <th className="px-4 py-3">Waktu</th>
                            <th className="px-4 py-3">Keterangan</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-orange-100/70">
                          {recipients.map((r) => (
                            <tr key={r.id}>
                              <td className="px-4 py-2.5">
                                <p className="font-semibold">{r.name || r.number || r.chat_id}</p>
                                <p className="text-[11px] text-muted break-all">{r.chat_id}</p>
                              </td>
                              <td className="px-4 py-2.5">
                                <span className={`px-2 py-1 rounded-full text-[11px] font-semibold ${recipientTone(r).className}`}>
                                  {recipientTone(r).label}
                                </span>
                              </td>
                              <td className="px-4 py-2.5 text-xs text-muted">
                                {r.sent_at ? fmtDateTime(r.sent_at) : '-'}
                              </td>
                              <td className="px-4 py-2.5 text-xs text-rose-600 max-w-[220px] truncate" title={r.error || ''}>
                                {r.error || '-'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= WIZARD ================= */}
      {wizardOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 p-3 md:p-6 overflow-y-auto">
          <div className="mx-auto max-w-4xl bg-[#FFFCFA] rounded-3xl border border-orange-100 shadow-soft my-4">
            <div className="p-5 md:p-6 border-b border-orange-100 flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-brand-500">Campaign baru</p>
                <h2 className="text-xl font-extrabold mt-1">Buat Blast</h2>
              </div>
              <button
                onClick={() => setWizardOpen(false)}
                className="w-9 h-9 rounded-xl bg-white border border-orange-100 grid place-items-center text-muted hover:text-brand-700"
                aria-label="Tutup"
              >
                <IconClose />
              </button>
            </div>

            <div className="px-5 md:px-6 pt-5">
              <div className="grid grid-cols-4 gap-2">
                {['Pengirim', 'Penerima', 'Isi pesan', 'Jadwal'].map((label, index) => {
                  const n = index + 1;
                  const active = step === n;
                  const done = step > n;
                  return (
                    <button
                      key={label}
                      onClick={() => goStep(n)}
                      className={`rounded-2xl px-2 py-2.5 text-xs font-semibold border transition ${
                        active
                          ? 'bg-brand-500 border-brand-500 text-white'
                          : done
                            ? 'bg-brand-50 border-brand-100 text-brand-700'
                            : 'bg-white border-orange-100 text-muted'
                      }`}
                    >
                      {n}. {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="p-5 md:p-6 space-y-5">
              {step === 1 && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <label className="block md:col-span-2">
                    <span className="text-sm font-semibold">Device pengirim</span>
                    <select
                      value={draftDeviceId}
                      onChange={(e) => switchDraftDevice(e.target.value)}
                      className="mt-2 w-full rounded-xl border border-orange-100 bg-white px-4 py-3 text-sm"
                    >
                      <option value="">Pilih device</option>
                      {devices.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} · {d.number}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block md:col-span-2">
                    <span className="text-sm font-semibold">Nama campaign</span>
                    <input
                      value={campaignName}
                      onChange={(e) => setCampaignName(e.target.value)}
                      placeholder="Mis. Promo Desember"
                      className="mt-2 w-full rounded-xl border border-orange-100 bg-white px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                    />
                  </label>
                  <label className="block md:col-span-2">
                    <span className="text-sm font-semibold">Jenis pesan</span>
                    <div className="mt-2 grid grid-cols-2 sm:grid-cols-5 gap-2">
                      {Object.entries(TYPE_LABEL).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => {
                            setMessageType(value);
                            if (value === 'text') setFile(null);
                          }}
                          className={`rounded-xl px-3 py-2.5 text-sm font-semibold border ${
                            messageType === value
                              ? 'bg-brand-500 border-brand-500 text-white'
                              : 'bg-white border-orange-100 text-muted'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </label>
                </div>
              )}

              {step === 2 && (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 flex-wrap">
                    {[
                      ['paste', 'Paste nomor'],
                      ['csv', 'Upload CSV'],
                      ['contacts', 'Kontak & Grup']
                    ].map(([value, label]) => (
                      <button
                        key={value}
                        onClick={() => setSourceTab(value as any)}
                        className={`px-4 py-2.5 rounded-xl text-sm font-semibold ${
                          sourceTab === value ? 'bg-brand-500 text-white' : 'bg-white border border-orange-100 text-muted'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                    <span className="ml-auto px-3 py-1.5 rounded-full bg-brand-50 text-brand-700 text-xs font-bold">
                      {recipientsDraft.length} penerima
                    </span>
                  </div>

                  {sourceTab === 'paste' && (
                    <div className="space-y-3">
                      <textarea
                        value={pasteText}
                        onChange={(e) => setPasteText(e.target.value)}
                        rows={7}
                        placeholder={'6281234567890\n6289876543210,Budi\n120363...@g.us,Grup Promo'}
                        className="w-full rounded-2xl border border-orange-100 bg-white px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200 font-mono"
                      />
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-xs text-muted">
                          Satu penerima per baris. Format <code>nomor,Nama</code> opsional; JID grup juga didukung.
                        </p>
                        <button
                          onClick={addPasted}
                          disabled={!pasteText.trim()}
                          className="px-4 py-2.5 rounded-xl bg-brand-500 text-white text-sm font-semibold disabled:opacity-50"
                        >
                          Tambahkan
                        </button>
                      </div>
                    </div>
                  )}

                  {sourceTab === 'csv' && (
                    <div className="rounded-2xl border border-dashed border-brand-200 bg-white p-6 text-center">
                      <p className="text-sm font-semibold">Upload file CSV</p>
                      <p className="text-xs text-muted mt-1">
                        Kolom pertama nomor/JID, kolom kedua nama (opsional). Baris header otomatis dilewati.
                      </p>
                      <input
                        ref={csvRef}
                        type="file"
                        accept=".csv,text/csv"
                        onChange={(e) => addCsv(e.target.files?.[0] || null)}
                        className="mt-4 block mx-auto text-sm"
                      />
                    </div>
                  )}

                  {sourceTab === 'contacts' && (
                    <div className="space-y-3">
                      <input
                        value={contactSearch}
                        onChange={(e) => setContactSearch(e.target.value)}
                        placeholder="Cari nama atau nomor..."
                        className="w-full rounded-xl border border-orange-100 bg-white px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                      />
                      {contactsLoading ? (
                        <p className="text-sm text-muted">Memuat kontak...</p>
                      ) : (
                        <div className="max-h-72 overflow-y-auto rounded-2xl border border-orange-100 bg-white divide-y divide-orange-100/70">
                          {filteredContacts.length === 0 && (
                            <p className="p-4 text-sm text-muted">Belum ada kontak/percakapan tersimpan.</p>
                          )}
                          {filteredContacts.map((c) => {
                            const target = c.number || c.chatId;
                            const recipient = toDraftRecipient(target, c.name || '');
                            const checked = recipient
                              ? recipientsDraft.some((r) => r.chatId === recipient.chatId)
                              : false;
                            return (
                              <button
                                key={c.chatId}
                                onClick={() => toggleContact(c)}
                                className="w-full text-left px-4 py-2.5 hover:bg-brand-50/50 flex items-center gap-3"
                              >
                                <span
                                  className={`w-5 h-5 rounded-md border grid place-items-center text-[11px] ${
                                    checked ? 'bg-brand-500 border-brand-500 text-white' : 'border-orange-200'
                                  }`}
                                >
                                  {checked ? '✓' : ''}
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="block text-sm font-semibold truncate">
                                    {c.name || c.number || c.chatId}
                                  </span>
                                  <span className="block text-[11px] text-muted truncate">
                                    {c.number || c.chatId} · {c.kind === 'group' ? 'Grup' : c.kind === 'contact' ? 'Kontak' : 'Percakapan'}
                                  </span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <h3 className="text-sm font-bold">Penerima terpilih</h3>
                      {recipientsDraft.length > 0 && (
                        <button
                          onClick={() => setRecipientsDraft([])}
                          className="text-xs text-rose-600 font-semibold"
                        >
                          Kosongkan
                        </button>
                      )}
                    </div>
                    {recipientsDraft.length === 0 ? (
                      <p className="text-sm text-muted">Belum ada penerima.</p>
                    ) : (
                      <div className="max-h-48 overflow-y-auto rounded-2xl border border-orange-100 bg-white divide-y divide-orange-100/70">
                        {recipientsDraft.map((r) => (
                          <div key={r.chatId} className="px-3.5 py-2 flex items-center gap-3">
                            <span className="min-w-0 flex-1">
                              <span className="block text-sm font-semibold truncate">
                                {r.name || r.number}
                              </span>
                              <span className="block text-[11px] text-muted truncate">{r.chatId}</span>
                            </span>
                            <button
                              onClick={() =>
                                setRecipientsDraft((prev) => prev.filter((x) => x.chatId !== r.chatId))
                              }
                              className="text-xs text-rose-600 font-semibold"
                            >
                              Hapus
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {step === 3 && (
                <div className="space-y-4">
                  <label className="block">
                    <span className="text-sm font-semibold">
                      {messageType === 'text' ? 'Isi pesan' : 'Caption media (opsional)'}
                    </span>
                    <textarea
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                      rows={7}
                      placeholder="Halo {{nama}}, ada promo spesial untuk Anda..."
                      className="mt-2 w-full rounded-2xl border border-orange-100 bg-white px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-muted">Sisipkan variabel:</span>
                    <button
                      onClick={() => setMessage((v) => `${v}{{nama}}`)}
                      className="px-2.5 py-1.5 rounded-lg bg-brand-50 text-brand-700 font-semibold"
                    >
                      {'{{nama}}'}
                    </button>
                    <button
                      onClick={() => setMessage((v) => `${v}{{nomor}}`)}
                      className="px-2.5 py-1.5 rounded-lg bg-brand-50 text-brand-700 font-semibold"
                    >
                      {'{{nomor}}'}
                    </button>
                  </div>

                  {messageType !== 'text' && (
                    <label className="block">
                      <span className="text-sm font-semibold">File media</span>
                      <input
                        ref={fileRef}
                        type="file"
                        onChange={(e) => setFile(e.target.files?.[0] || null)}
                        className="mt-2 block w-full text-sm"
                      />
                      <p className="text-xs text-muted mt-1">Maksimal 25 MB.</p>
                    </label>
                  )}

                  <div className="rounded-2xl bg-[#E7F6EF] border border-emerald-100 p-4">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">Preview</p>
                    <div className="mt-3 max-w-[85%] rounded-2xl rounded-br-md bg-white px-3.5 py-2.5 shadow-sm border border-emerald-100">
                      <p className="text-sm whitespace-pre-wrap break-words">
                        {renderPreview(message || '(pesan kosong)', previewName, previewNumber)}
                      </p>
                      <p className="text-[10px] text-muted text-right mt-1">12:00 ✓✓</p>
                    </div>
                  </div>
                </div>
              )}

              {step === 4 && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <label className="block">
                      <span className="text-sm font-semibold">Jeda minimum (detik)</span>
                      <input
                        type="number"
                        min={1}
                        max={3600}
                        value={delayMin}
                        onChange={(e) => setDelayMin(e.target.value)}
                        className="mt-2 w-full rounded-xl border border-orange-100 bg-white px-4 py-3 text-sm"
                      />
                    </label>
                    <label className="block">
                      <span className="text-sm font-semibold">Jeda maksimum (detik)</span>
                      <input
                        type="number"
                        min={1}
                        max={3600}
                        value={delayMax}
                        onChange={(e) => setDelayMax(e.target.value)}
                        className="mt-2 w-full rounded-xl border border-orange-100 bg-white px-4 py-3 text-sm"
                      />
                    </label>
                    <label className="block">
                      <span className="text-sm font-semibold">Batas per hari</span>
                      <input
                        type="number"
                        min={0}
                        max={100000}
                        value={dailyLimit}
                        onChange={(e) => setDailyLimit(e.target.value)}
                        className="mt-2 w-full rounded-xl border border-orange-100 bg-white px-4 py-3 text-sm"
                      />
                      <span className="text-[11px] text-muted">0 = tanpa batas</span>
                    </label>
                  </div>

                  <div>
                    <span className="text-sm font-semibold">Waktu mulai</span>
                    <div className="mt-2 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {[
                        ['now', 'Mulai sekarang'],
                        ['schedule', 'Jadwalkan'],
                        ['draft', 'Simpan draft']
                      ].map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => setRunMode(value as any)}
                          className={`rounded-xl px-3 py-2.5 text-sm font-semibold border ${
                            runMode === value
                              ? 'bg-brand-500 border-brand-500 text-white'
                              : 'bg-white border-orange-100 text-muted'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {runMode === 'schedule' && (
                    <label className="block">
                      <span className="text-sm font-semibold">Tanggal & jam (waktu lokal)</span>
                      <input
                        type="datetime-local"
                        value={scheduledAt}
                        onChange={(e) => setScheduledAt(e.target.value)}
                        className="mt-2 w-full rounded-xl border border-orange-100 bg-white px-4 py-3 text-sm"
                      />
                    </label>
                  )}

                  <div className="rounded-2xl border border-orange-100 bg-white p-4 space-y-2 text-sm">
                    <div className="flex justify-between gap-4">
                      <span className="text-muted">Device</span>
                      <span className="font-semibold text-right">
                        {devices.find((d) => d.id === draftDeviceId)?.name || '-'}
                      </span>
                    </div>
                    <div className="flex justify-between gap-4">
                      <span className="text-muted">Penerima</span>
                      <span className="font-semibold">{recipientsDraft.length} nomor/JID</span>
                    </div>
                    <div className="flex justify-between gap-4">
                      <span className="text-muted">Jenis</span>
                      <span className="font-semibold">{TYPE_LABEL[messageType] || messageType}</span>
                    </div>
                    <div className="flex justify-between gap-4">
                      <span className="text-muted">Jeda</span>
                      <span className="font-semibold">
                        {delayMin}–{delayMax} detik (acak)
                      </span>
                    </div>
                    <div className="flex justify-between gap-4">
                      <span className="text-muted">Mulai</span>
                      <span className="font-semibold">
                        {runMode === 'now'
                          ? 'Sekarang'
                          : runMode === 'draft'
                            ? 'Simpan draft'
                            : scheduledAt
                              ? new Date(scheduledAt).toLocaleString('id-ID')
                              : '-'}
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="p-5 md:p-6 border-t border-orange-100 flex items-center justify-between gap-3">
              <button
                onClick={() => (step === 1 ? setWizardOpen(false) : goStep(step - 1))}
                className="px-4 py-2.5 rounded-xl bg-white border border-orange-100 text-sm font-semibold text-muted"
              >
                {step === 1 ? 'Batal' : 'Kembali'}
              </button>
              {step < 4 ? (
                <button
                  onClick={() => goStep(step + 1)}
                  className="px-5 py-2.5 rounded-xl bg-brand-500 text-white text-sm font-semibold"
                >
                  Lanjut
                </button>
              ) : (
                <button
                  onClick={submitCampaign}
                  disabled={creating}
                  className="px-5 py-2.5 rounded-xl bg-brand-500 text-white text-sm font-semibold disabled:opacity-60"
                >
                  {creating ? 'Menyimpan...' : runMode === 'draft' ? 'Simpan draft' : runMode === 'schedule' ? 'Jadwalkan blast' : 'Mulai blast'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
