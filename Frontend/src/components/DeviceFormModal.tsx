import { useEffect, useState } from 'react';
import { api } from '../lib/api';

export type DeviceFormValue = {
  name: string;
  number: string;
  token: string;
  port: number;
  autoStart: boolean;
  webhook1: string;
  wbtoken1: string;
  webhook2: string;
  wbtoken2: string;
};

type Props = {
  open: boolean;
  mode: 'create' | 'edit';
  deviceId?: string | null;
  initial?: Partial<DeviceFormValue>;
  onClose: () => void;
  onSaved: () => void;
};

/** Token acak 48 karakter: huruf besar, huruf kecil, dan angka. */
function generateToken48(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const out: string[] = [];
  const limit = 256 - (256 % chars.length);
  while (out.length < 48) {
    const buf = new Uint8Array(64);
    crypto.getRandomValues(buf);
    for (const b of buf) {
      if (b < limit) out.push(chars[b % chars.length]);
      if (out.length === 48) break;
    }
  }
  return out.join('');
}

type TokenInputProps = {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
};

/** Input token dengan tombol generate (48 karakter acak) + ikon mata. */
function TokenInput({ value, onChange, placeholder }: TokenInputProps) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative mt-2">
      <input
        type={visible ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        className="w-full rounded-xl border border-orange-100 bg-brand-50/30 pl-4 pr-20 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
      />
      <button
        type="button"
        onClick={() => {
          onChange(generateToken48());
          setVisible(true);
        }}
        aria-label="Generate token acak 48 karakter"
        title="Generate token acak 48 karakter"
        className="absolute inset-y-0 right-9 flex items-center justify-center w-9 text-muted hover:text-brand-600 rounded-lg"
      >
        <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
          <path d="M3 3v5h5" />
          <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
          <path d="M16 16h5v5" />
        </svg>
      </button>
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? 'Sembunyikan token' : 'Tampilkan token'}
        title={visible ? 'Sembunyikan token' : 'Tampilkan token'}
        className="absolute inset-y-0 right-0 flex items-center justify-center w-9 text-muted hover:text-brand-600 rounded-r-xl"
      >
        {visible ? (
          <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
            <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
            <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
            <line x1="1" y1="1" x2="23" y2="23" />
          </svg>
        ) : (
          <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        )}
      </button>
    </div>
  );
}

export default function DeviceFormModal({ open, mode, deviceId, initial, onClose, onSaved }: Props) {
  const [form, setForm] = useState<DeviceFormValue>({
    name: initial?.name || '',
    number: initial?.number || '',
    token: initial?.token || '',
    port: initial?.port || 3101,
    autoStart: initial?.autoStart ?? false,
    webhook1: initial?.webhook1 || '',
    wbtoken1: initial?.wbtoken1 || '',
    webhook2: initial?.webhook2 || '',
    wbtoken2: initial?.wbtoken2 || ''
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setForm({
        name: initial?.name || '',
        number: initial?.number || '',
        token: initial?.token || '',
        port: initial?.port || 3101,
        autoStart: initial?.autoStart ?? false,
        webhook1: initial?.webhook1 || '',
        wbtoken1: initial?.wbtoken1 || '',
        webhook2: initial?.webhook2 || '',
        wbtoken2: initial?.wbtoken2 || ''
      });
      setError(null);
    }
  }, [open, mode, initial]);

  function update<K extends keyof DeviceFormValue>(key: K, value: DeviceFormValue[K]) {
    setForm((p) => ({ ...p, [key]: value }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const payload = {
        name: form.name,
        number: form.number,
        token: form.token,
        port: Number(form.port),
        autoStart: form.autoStart,
        webhook1: form.webhook1 || null,
        wbtoken1: form.wbtoken1 || null,
        webhook2: form.webhook2 || null,
        wbtoken2: form.wbtoken2 || null
      };

      if (mode === 'create') {
        await api('/api/v1/devices', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
      } else {
        await api(`/api/v1/devices/${deviceId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload)
        });
      }
      onSaved();
      onClose();
    } catch (err: any) {
      setError(err.message || 'Gagal menyimpan device.');
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4 bg-black/30 backdrop-blur-[2px]">
      <div className="w-full max-h-[92dvh] max-w-2xl bg-white rounded-3xl border border-orange-100 shadow-2xl overflow-hidden flex flex-col">
        <div className="px-4 sm:px-6 py-4 border-b border-orange-100 bg-[#FFFCFA] flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-lg sm:text-xl font-extrabold">
              {mode === 'create' ? 'Tambah Device' : 'Edit Device'}
            </h2>
            <p className="text-sm text-muted mt-0.5">Config disimpan di DB dan dipakai oleh PM2.</p>
          </div>
          <button onClick={onClose} className="px-3 py-1.5 rounded-xl border border-orange-100 hover:bg-brand-50 text-sm">
            Tutup
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-5 overflow-y-auto">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block">
              <span className="text-sm font-semibold">Nama device</span>
              <input
                value={form.name}
                onChange={(e) => update('name', e.target.value)}
                placeholder="Contoh: WA-Order-01"
                className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                required
              />
            </label>

            <label className="block">
              <span className="text-sm font-semibold">Nomor WhatsApp</span>
              <input
                value={form.number}
                onChange={(e) => update('number', e.target.value)}
                placeholder="Contoh: 6281234567890"
                className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                required
              />
            </label>

            <label className="block">
              <span className="text-sm font-semibold">Token device</span>
              <TokenInput
                value={form.token}
                onChange={(v) => update('token', v)}
                placeholder={mode === 'create' ? 'Dibuat otomatis jika kosong' : ''}
              />
              <span className="mt-1 block text-[11px] text-muted">
                {mode === 'create'
                  ? 'Klik ikon generate untuk token acak 48 karakter, atau kosongkan agar dibuat otomatis. Token disimpan terenkripsi.'
                  : 'Token tersimpan sudah terisi otomatis. Klik ikon generate untuk mengganti dengan token acak 48 karakter.'}
              </span>
            </label>

            <label className="block">
              <span className="text-sm font-semibold">Port</span>
              <input
                type="number"
                value={form.port}
                onChange={(e) => update('port', Number(e.target.value))}
                placeholder="Contoh: 3101"
                className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
                required
              />
            </label>
          </div>

          <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100 flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold">Auto start</p>
              <p className="text-xs text-muted">Jalankan otomatis saat controller start.</p>
            </div>
            <input
              type="checkbox"
              checked={form.autoStart}
              onChange={(e) => update('autoStart', e.target.checked)}
              className="w-5 h-5 accent-brand-500"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block">
              <span className="text-sm font-semibold">Webhook 1</span>
              <input
                value={form.webhook1}
                onChange={(e) => update('webhook1', e.target.value)}
                placeholder="https://contoh.com/webhook"
                className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
              />
            </label>
            <label className="block">
              <span className="text-sm font-semibold">Token webhook 1</span>
              <TokenInput
                value={form.wbtoken1}
                onChange={(v) => update('wbtoken1', v)}
                placeholder="Kosongkan atau generate token"
              />
            </label>
            <label className="block">
              <span className="text-sm font-semibold">Webhook 2</span>
              <input
                value={form.webhook2}
                onChange={(e) => update('webhook2', e.target.value)}
                placeholder="https://contoh.com/webhook"
                className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
              />
            </label>
            <label className="block">
              <span className="text-sm font-semibold">Token webhook 2</span>
              <TokenInput
                value={form.wbtoken2}
                onChange={(v) => update('wbtoken2', v)}
                placeholder="Kosongkan atau generate token"
              />
            </label>
          </div>

          {error && <p className="text-sm text-rose-600">{error}</p>}

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 rounded-xl border border-orange-100 bg-white text-sm font-semibold hover:bg-brand-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-5 py-2.5 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold shadow-soft disabled:opacity-60"
            >
              {busy ? 'Menyimpan...' : 'Simpan'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
