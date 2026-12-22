import { useEffect, useRef, useState } from 'react';
import { api, API_BASE_URL } from '../lib/api';

type Summary = {
  balance: number;
  daily: number;
  usedToday: number;
  grantedToday: number;
  day: string;
};

type LedgerItem = {
  id: string;
  day: string;
  delta: number;
  balance_after: number;
  reason: string;
  note: string | null;
  created_at: string;
};

type Pkg = { quota: number; price: number; label: string };

type TopupItem = {
  id: string;
  package_quota: number;
  price: number;
  status: 'pending' | 'waiting_confirmation' | 'approved' | 'rejected';
  note_admin: string | null;
  created_at: string;
};

const REASON_LABEL: Record<string, string> = {
  bootstrap: 'Kuota awal',
  daily_grant: 'Kuota harian',
  admin_grant: 'Top-up admin',
  topup: 'Top-up QRIS',
  admin_deduct: 'Koreksi admin',
  blast_send: 'Kirim blast',
  blast_refund: 'Refund blast',
  api_send: 'Kirim API',
  auto_reply: 'Balasan auto-reply',
  ai_reply: 'Balasan AI',
};

/** Pisahkan note "label — nomor: text" agar nomor & cuplikan tampil rapi. */
function splitNote(note: string): { label: string; rest: string } {
  const idx = note.indexOf(' — ');
  if (idx === -1) return { label: note, rest: '' };
  return { label: note.slice(0, idx), rest: note.slice(idx + 3) };
}

const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  pending: { text: 'Menunggu Pembayaran', cls: 'bg-amber-50 text-amber-700' },
  waiting_confirmation: { text: 'Menunggu Konfirmasi', cls: 'bg-sky-50 text-sky-700' },
  approved: { text: 'Disetujui', cls: 'bg-emerald-50 text-emerald-600' },
  rejected: { text: 'Ditolak', cls: 'bg-rose-50 text-rose-600' },
};

function rupiah(n: number) {
  return n > 0 ? `Rp ${n.toLocaleString('id-ID')}` : 'Gratis';
}

export default function Quota() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [history, setHistory] = useState<LedgerItem[]>([]);
  const [packages, setPackages] = useState<Pkg[]>([]);
  const [qrisAvailable, setQrisAvailable] = useState(false);
  const [topups, setTopups] = useState<TopupItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  // step: null = tutup, 'pick' pilih paket, 'pay' tampilkan QRIS + upload
  const [flow, setFlow] = useState<{ step: 'pick' | 'pay'; pkg?: Pkg; topupId?: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [s, h, cfg, t] = await Promise.all([
        api<{ item: Summary }>('/api/v1/quota/me'),
        api<{ items: LedgerItem[] }>('/api/v1/quota/me/history?limit=50'),
        api<{ item: { packages: Pkg[]; qrisAvailable: boolean } }>('/api/v1/topups/config'),
        api<{ items: TopupItem[] }>('/api/v1/topups/me'),
      ]);
      setSummary(s.item);
      setHistory(h.items || []);
      setPackages(cfg.item?.packages || []);
      setQrisAvailable(Boolean(cfg.item?.qrisAvailable));
      setTopups(t.items || []);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function createRequest(pkg: Pkg) {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ item: TopupItem }>('/api/v1/topups', {
        method: 'POST',
        body: JSON.stringify({ packageQuota: pkg.quota }),
      });
      setFlow({ step: 'pay', pkg, topupId: res.item.id });
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function uploadProof(file: File) {
    if (!flow?.topupId) return;
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('proof', file);
      const token = localStorage.getItem('wa-manager-token');
      const res = await fetch(`${API_BASE_URL}/api/v1/topups/${flow.topupId}/proof`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        body: fd,
      });
      if (!res.ok) {
        const j = await jsonOrNull(res);
        throw new Error(j?.error?.message || 'Gagal mengupload bukti.');
      }
      setFlow(null);
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  const qrUrl = flow?.topupId ? `${API_BASE_URL}/api/v1/topups/qris-image` : null;

  const pct = summary && summary.daily > 0 ? Math.min(100, Math.round((summary.usedToday / summary.daily) * 100)) : null;

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-4 sm:space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div>
          <p className="text-sm text-muted">Saldo & pemakaian</p>
          <h1 className="text-2xl sm:text-3xl font-extrabold mt-1">Kuota Saya</h1>
          <p className="text-sm text-muted mt-1 max-w-2xl">
            Kuota dipakai untuk kirim blast dan pesan via API. Pesan yang diketik manual di WhatsApp tidak terpotong.
          </p>
        </div>
        <button
          onClick={() => setFlow({ step: 'pick' })}
          disabled={!qrisAvailable || packages.length === 0}
          className="shrink-0 px-5 py-3 rounded-2xl bg-brand-500 hover:bg-brand-600 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-bold shadow-soft transition"
          title={!qrisAvailable ? 'Top-up belum tersedia' : ''}
        >
          + Top Up Kuota
        </button>
      </header>

      {error && <p className="text-sm text-rose-600">{error}</p>}
      {loading && <p className="text-sm text-muted">Memuat...</p>}

      {!loading && summary && (
        <>
          {/* ===== Panel alur top-up ===== */}
          {flow && (
            <section className="bg-white rounded-2xl sm:rounded-3xl border-2 border-brand-300 shadow-soft p-4 sm:p-6 space-y-4">
              {flow.step === 'pick' && (
                <>
                  <div className="flex items-center justify-between">
                    <h2 className="font-bold text-lg">Pilih Paket Top-Up</h2>
                    <button onClick={() => setFlow(null)} className="text-xs text-muted hover:text-ink">
                      Tutup ✕
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {packages.map((p) => (
                      <button
                        key={p.quota}
                        disabled={busy}
                        onClick={() => createRequest(p)}
                        className="text-left rounded-2xl border border-orange-100 bg-[#FFFBF8] hover:border-brand-400 hover:bg-brand-50/50 transition p-4 disabled:opacity-60"
                      >
                        <p className="text-xl font-extrabold text-brand-600">+{p.quota}</p>
                        <p className="text-xs text-muted">kuota</p>
                        <p className="mt-2 font-bold text-sm">{rupiah(p.price)}</p>
                        <p className="mt-2 text-[11px] text-muted">
                          Bayar via QRIS → upload bukti → admin konfirmasi
                        </p>
                      </button>
                    ))}
                  </div>
                </>
              )}

              {flow.step === 'pay' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="font-bold text-lg">Bayar & Kirim Bukti</h2>
                    <button onClick={() => setFlow(null)} className="text-xs text-muted hover:text-ink">
                      Tutup ✕
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 items-start">
                    <div className="text-center space-y-3">
                      <div className="inline-block rounded-2xl border-2 border-brand-200 bg-white p-3">
                        {qrUrl ? (
                          <img src={qrUrl} alt="QRIS" className="w-52 h-52 sm:w-60 sm:h-60 object-contain" />
                        ) : (
                          <p className="text-xs text-muted p-4">QRIS belum tersedia</p>
                        )}
                      </div>
                      <div>
                        <p className="font-bold text-lg">{rupiah(flow.pkg?.price ?? 0)}</p>
                        <p className="text-xs text-muted">Paket {flow.pkg?.quota} kuota</p>
                      </div>
                      <p className="text-[11px] text-muted leading-relaxed">
                        Scan QRIS di atas dengan aplikasi bank/e-wallet apa pun. Satu QRIS berlaku untuk semua
                        pembayaran — gunakan nominal yang sesuai.
                      </p>
                    </div>
                    <div className="space-y-3">
                      <div className="rounded-2xl bg-[#FFFBF8] border border-orange-100 p-4 text-sm text-muted leading-relaxed">
                        <ol className="list-decimal ml-4 space-y-1.5">
                          <li>Bayar sesuai nominal paket via QRIS.</li>
                          <li>Screenshot bukti pembayaran.</li>
                          <li>Upload screenshot di bawah.</li>
                          <li>Tunggu konfirmasi admin (kuota otomatis masuk).</li>
                        </ol>
                      </div>
                      <input
                        ref={fileRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        disabled={busy}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) uploadProof(f);
                        }}
                        className="block w-full text-sm text-muted file:mr-3 file:py-3 file:px-5 file:rounded-xl file:border-0 file:bg-brand-500 file:text-white file:font-semibold file:cursor-pointer hover:file:bg-brand-600"
                      />
                      {busy && <p className="text-xs text-muted">Mengupload...</p>}
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* ===== Ringkasan kuota ===== */}
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <div className="bg-white rounded-2xl sm:rounded-3xl p-4 sm:p-5 border border-orange-100 shadow-card">
              <p className="text-xs sm:text-sm text-muted">Saldo Kuota</p>
              <p className="text-2xl sm:text-3xl font-extrabold mt-1.5 text-brand-600">{summary.balance}</p>
              <p className="text-[11px] sm:text-xs text-muted mt-1.5">pesan tersisa</p>
            </div>
            <div className="bg-white rounded-2xl sm:rounded-3xl p-4 sm:p-5 border border-orange-100 shadow-card">
              <p className="text-xs sm:text-sm text-muted">Terpakai Hari Ini</p>
              <p className="text-2xl sm:text-3xl font-extrabold mt-1.5">{summary.usedToday}</p>
              <p className="text-[11px] sm:text-xs text-muted mt-1.5">
                {summary.daily > 0 ? `dari kuota harian ${summary.daily}` : 'tanpa kuota harian'}
              </p>
            </div>
            <div className="bg-white rounded-2xl sm:rounded-3xl p-4 sm:p-5 border border-orange-100 shadow-card">
              <p className="text-xs sm:text-sm text-muted">Kuota Harian</p>
              <p className="text-2xl sm:text-3xl font-extrabold mt-1.5">{summary.daily > 0 ? `+${summary.daily}` : '—'}</p>
              <p className="text-[11px] sm:text-xs text-muted mt-1.5">
                {summary.daily > 0 ? 'otomatis tiap hari' : 'model top-up'}
              </p>
            </div>
            <div className="bg-white rounded-2xl sm:rounded-3xl p-4 sm:p-5 border border-orange-100 shadow-card">
              <p className="text-xs sm:text-sm text-muted">Ditambahkan Hari Ini</p>
              <p className="text-2xl sm:text-3xl font-extrabold mt-1.5 text-emerald-600">+{summary.grantedToday}</p>
              <p className="text-[11px] sm:text-xs mt-1.5 text-muted">top-up & reset</p>
            </div>
          </section>

          {/* ===== Riwayat top-up ===== */}
          {topups.length > 0 && (
            <section className="bg-white rounded-2xl sm:rounded-3xl border border-orange-100 shadow-card overflow-hidden">
              <div className="px-4 sm:px-5 py-4 border-b border-orange-100 bg-[#FFFCFA]">
                <h2 className="font-bold">Top-Up Saya</h2>
                <p className="text-xs text-muted mt-0.5">Status permintaan top-up Anda.</p>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm">
                  <thead className="bg-[#FFFBF8] text-left text-xs uppercase text-muted">
                    <tr>
                      <th className="px-4 sm:px-5 py-3">Waktu</th>
                      <th className="px-4 py-3">Paket</th>
                      <th className="px-4 py-3">Harga</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Catatan Admin</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-orange-50">
                    {topups.map((t) => {
                      const st = STATUS_LABEL[t.status] || { text: t.status, cls: 'bg-gray-100 text-gray-600' };
                      return (
                        <tr key={t.id} className="hover:bg-brand-50/30">
                          <td className="px-4 sm:px-5 py-3 text-xs text-muted whitespace-nowrap">{t.created_at}</td>
                          <td className="px-4 py-3 font-semibold">+{t.package_quota} kuota</td>
                          <td className="px-4 py-3">{rupiah(t.price)}</td>
                          <td className="px-4 py-3">
                            <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${st.cls}`}>
                              {st.text}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-xs text-muted">{t.note_admin || '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Progress pemakaian harian */}
          {pct !== null && (
            <section className="bg-white rounded-2xl sm:rounded-3xl border border-orange-100 shadow-card p-4 sm:p-5">
              <div className="flex items-center justify-between text-xs sm:text-sm mb-2">
                <span className="font-semibold">Pemakaian hari ini</span>
                <span className="text-muted">{pct}%</span>
              </div>
              <div className="h-2.5 rounded-full bg-brand-50 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${pct >= 90 ? 'bg-rose-500' : pct >= 70 ? 'bg-amber-400' : 'bg-brand-500'}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </section>
          )}

          {/* Riwayat kuota */}
          <section className="bg-white rounded-2xl sm:rounded-3xl border border-orange-100 shadow-card overflow-hidden">
            <div className="px-4 sm:px-5 py-4 border-b border-orange-100 bg-[#FFFCFA]">
              <h2 className="font-bold">Riwayat Kuota</h2>
              <p className="text-xs text-muted mt-0.5">50 aktivitas terakhir.</p>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-[#FFFBF8] text-left text-xs uppercase text-muted">
                  <tr>
                    <th className="px-4 sm:px-5 py-3">Waktu</th>
                    <th className="px-4 py-3">Keterangan</th>
                    <th className="px-4 py-3 text-right">Perubahan</th>
                    <th className="px-4 py-3 text-right">Saldo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-orange-50">
                  {history.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-5 py-6 text-center text-muted">Belum ada aktivitas.</td>
                    </tr>
                  )}
                  {history.map((h) => (
                    <tr key={h.id} className="hover:bg-brand-50/30">
                      <td className="px-4 sm:px-5 py-3 text-xs text-muted whitespace-nowrap">{h.created_at}</td>
                      <td className="px-4 py-3">
                        <span className="font-medium">{REASON_LABEL[h.reason] || h.reason}</span>
                        {h.note && (
                          <span className="block text-xs text-muted">
                            {(() => {
                              const { label, rest } = splitNote(h.note);
                              // Note format baru: "label — nomor — text"; tampilkan
                              // nomor & cuplikan pesan pada baris kedua.
                              const parts = rest.split(' — ');
                              if (parts.length >= 2) {
                                return (
                                  <>
                                    <span className="font-medium text-gray-600">{parts[0]}</span>
                                    {parts[1] ? <span className="italic"> — {parts.slice(1).join(' — ')}</span> : null}
                                  </>
                                );
                              }
                              return label !== h.note ? rest : h.note;
                            })()}
                          </span>
                        )}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-semibold ${
                          h.delta > 0 ? 'text-emerald-600' : 'text-rose-600'
                        }`}
                      >
                        {h.delta > 0 ? '+' : ''}
                        {h.delta}
                      </td>
                      <td className="px-4 py-3 text-right">{h.balance_after}</td>
                    </tr>
                  ))}
                  {history.length === 0 && <td colSpan={4} className="hidden" />}
                </tbody>
              </table>
            </div>
            {topups.length === 0 && history.length === 0 && (
              <p className="hidden">placeholder</p>
            )}
          </section>

          {topups.length > 0 && flow === null && (
            <p className="text-xs text-muted">Butuh kuota lebih? Klik tombol <b>+ Top Up Kuota</b> di atas.</p>
          )}
        </>
      )}
    </div>
  );
}

async function jsonOrNull(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}
