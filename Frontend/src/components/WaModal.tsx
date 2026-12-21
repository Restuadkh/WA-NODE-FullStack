import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';

type Props = {
  open: boolean;
  deviceId?: string | null;
  deviceName?: string | null;
  deviceNumber?: string | null;
  onClose: () => void;
};

type WaState = {
  status: string;
  qr: string | null;
  pairingCode: string | null;
  number: string | null;
  note?: string | null;
  updatedAt: string | null;
};

const STATUS_LABEL: Record<string, string> = {
  disconnected: 'Belum terhubung',
  connecting: 'Menghubungkan...',
  waiting_qr: 'Menunggu scan QR',
  pairing: 'Menunggu pairing code',
  connected: 'Terhubung',
  logged_out: 'Sudah logout'
};

export default function WaModal({ open, deviceId, deviceName, deviceNumber, onClose }: Props) {
  const [wa, setWa] = useState<WaState | null>(null);
  const [mode, setMode] = useState<'qr' | 'pairing'>('qr');
  const [pairNumber, setPairNumber] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pollRef = useRef<number | null>(null);

  const fetchStatus = useCallback(async () => {
    if (!deviceId) return;
    try {
      const res = await api<{ wa: WaState }>(`/api/v1/devices/${deviceId}/wa/status`);
      setWa(res.wa);
    } catch {
      // diamkan saat polling; error muncul lewat aksi eksplisit
    }
  }, [deviceId]);

  const requestQr = useCallback(async () => {
    if (!deviceId) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const res = await api<{ wa: WaState; note?: string }>(
        `/api/v1/devices/${deviceId}/wa/qr`,
        { method: 'POST' }
      );
      setWa(res.wa);
      setNote(res.note || null);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }, [deviceId]);

  const requestPairing = useCallback(async () => {
    if (!deviceId || !pairNumber) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const res = await api<{ wa: WaState; note?: string }>(
        `/api/v1/devices/${deviceId}/wa/pairing`,
        { method: 'POST', body: JSON.stringify({ number: pairNumber }) }
      );
      setWa(res.wa);
      setNote(res.note || null);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }, [deviceId, pairNumber]);

  const logout = useCallback(async () => {
    if (!deviceId) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const res = await api<{ wa: WaState; note?: string }>(
        `/api/v1/devices/${deviceId}/wa/logout`,
        { method: 'POST' }
      );
      setWa(res.wa);
      setNote(res.note || null);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }, [deviceId]);

  // Saat modal dibuka: reset, muat status, mulai socket, dan polling status.
  useEffect(() => {
    if (!open || !deviceId) return;

    setWa(null);
    setError(null);
    setNote(null);
    setMode('qr');
    // Isi otomatis dari nomor device yang diinput saat pembuatan device.
    setPairNumber(String(deviceNumber || '').replace(/[^0-9]/g, ''));

    fetchStatus();
    // Buat socket WA + minta QR pertama.
    requestQr();

    pollRef.current = window.setInterval(fetchStatus, 2000);
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
      pollRef.current = null;
    };
  }, [open, deviceId, fetchStatus, requestQr]);

  if (!open) return null;

  const status = wa?.status || 'disconnected';

  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4 bg-black/30 backdrop-blur-[2px]">
      <div className="w-full max-h-[92dvh] max-w-2xl bg-white rounded-3xl border border-orange-100 shadow-2xl overflow-hidden flex flex-col">
        <div className="px-4 sm:px-6 py-4 border-b border-orange-100 bg-[#FFFCFA] flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-lg sm:text-xl font-extrabold">Hubungkan WhatsApp</h2>
            <p className="text-sm text-muted mt-0.5">{deviceName || 'Device'}</p>
          </div>
          <button onClick={onClose} className="px-3 py-1.5 rounded-xl border border-orange-100 hover:bg-brand-50 text-sm">
            Tutup
          </button>
        </div>

        <div className="p-4 sm:p-6 space-y-5 overflow-y-auto">
          <div className="flex items-center gap-3">
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                status === 'connected'
                  ? 'bg-emerald-500'
                  : status === 'waiting_qr' || status === 'pairing'
                    ? 'bg-amber-400'
                    : 'bg-slate-300'
              }`}
            />
            <p className="text-sm font-semibold">{STATUS_LABEL[status] || status}</p>
          </div>

          {wa?.note && (
            <p className="text-sm text-amber-700 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2">{wa.note}</p>
          )}

          <div className="flex gap-2 bg-brand-50/70 p-1.5 rounded-2xl w-fit">
            <button
              onClick={() => setMode('qr')}
              className={`px-4 py-2.5 rounded-xl text-sm font-semibold transition ${
                mode === 'qr' ? 'bg-brand-500 text-white shadow-soft' : 'text-muted hover:bg-brand-50'
              }`}
            >
              QR Code
            </button>
            <button
              onClick={() => setMode('pairing')}
              className={`px-4 py-2.5 rounded-xl text-sm font-semibold transition ${
                mode === 'pairing' ? 'bg-brand-500 text-white shadow-soft' : 'text-muted hover:bg-brand-50'
              }`}
            >
              Pairing Code
            </button>
          </div>

          {mode === 'qr' && (
            <div className="grid place-items-center">
              <div className="p-4 rounded-3xl bg-white border border-orange-100 shadow-soft">
                {wa?.qr ? (
                  <img src={wa.qr} alt="QR Code" className="w-64 h-64" />
                ) : (
                  <div className="w-64 h-64 grid place-items-center text-sm text-muted text-center px-6">
                    {status === 'connected'
                      ? 'Device sudah terhubung.'
                      : 'Menyiapkan QR... QR akan muncul otomatis.'}
                  </div>
                )}
              </div>
              <p className="text-sm text-muted mt-3 text-center">
                Buka WhatsApp → Perangkat Tertaut → Tautkan Perangkat, lalu scan QR ini.
              </p>
              <button
                onClick={requestQr}
                disabled={busy}
                className="mt-4 px-5 py-2.5 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold shadow-soft disabled:opacity-60"
              >
                {busy ? 'Memproses...' : 'Refresh QR'}
              </button>
            </div>
          )}

          {mode === 'pairing' && (
            <div className="space-y-4">
              <label className="block">
                <span className="text-sm font-semibold">Nomor WhatsApp</span>
                <input
                  value={pairNumber}
                  onChange={(e) => setPairNumber(e.target.value)}
                  placeholder="62812xxxxxxx"
                  className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                />
                <span className="text-xs text-muted">
                  Format internasional tanpa tanda +, contoh 6281234567890.
                </span>
              </label>
              <button
                onClick={requestPairing}
                disabled={busy || !pairNumber}
                className="w-full rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold py-3 shadow-soft disabled:opacity-60"
              >
                {busy ? 'Memproses...' : 'Minta Pairing Code'}
              </button>
              {wa?.pairingCode ? (
                <div className="p-5 rounded-2xl bg-brand-50/60 border border-orange-100 text-center">
                  <p className="text-xs text-muted">Pairing code</p>
                  <p className="text-3xl font-extrabold tracking-[0.2em] text-brand-700 mt-2">
                    {wa.pairingCode}
                  </p>
                  <p className="text-xs text-muted mt-2">
                    Masukkan kode ini di WhatsApp → Perangkat Tertaut → Tautkan dengan nomor telepon.
                  </p>
                </div>
              ) : (
                <p className="text-sm text-muted text-center">
                  Minta kode dulu, lalu masukkan ke WhatsApp di HP.
                </p>
              )}
            </div>
          )}

          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold">Status</p>
              <p className="text-sm text-muted">{STATUS_LABEL[status] || status}</p>
            </div>
            <button
              onClick={logout}
              disabled={busy}
              className="px-4 py-2.5 rounded-xl border border-rose-200 bg-white text-rose-700 text-sm font-semibold hover:bg-rose-50 disabled:opacity-60"
            >
              Logout
            </button>
          </div>

          {note && <p className="text-sm text-emerald-600">{note}</p>}
          {error && <p className="text-sm text-rose-600">{error}</p>}
        </div>
      </div>
    </div>
  );
}
