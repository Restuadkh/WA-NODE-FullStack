import { useEffect, useState } from 'react';
import { api } from '../lib/api';

type ShareableUser = {
  id: string;
  name: string;
  email: string;
  role: string;
};

type Props = {
  open: boolean;
  deviceId?: string | null;
  deviceName?: string | null;
  ownerId?: string | null;
  currentSharedUserId?: string | null;
  onClose: () => void;
  onSaved: () => void;
};

export default function ShareModal({
  open,
  deviceId,
  deviceName,
  ownerId,
  currentSharedUserId,
  onClose,
  onSaved,
}: Props) {
  const [users, setUsers] = useState<ShareableUser[]>([]);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function loadUsers() {
    try {
      const res = await api<{ items: ShareableUser[] }>('/api/v1/users/shareable');
      setUsers(res.items);
    } catch (err: any) {
      setError(err.message);
    }
  }

  useEffect(() => {
    if (open) {
      setSelected(currentSharedUserId || '');
      loadUsers();
    }
  }, [open, deviceId, currentSharedUserId]);

  const currentUser = users.find((u) => u.id === currentSharedUserId) || null;

  async function saveShare() {
    if (!deviceId) return;
    if (!selected) {
      setError('Pilih user untuk dibagikan.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/devices/${deviceId}`, {
        method: 'PATCH',
        body: JSON.stringify({ sharedWithUserId: selected })
      });
      onSaved();
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function unshare() {
    if (!deviceId) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/devices/${deviceId}`, {
        method: 'PATCH',
        body: JSON.stringify({ sharedWithUserId: null })
      });
      onSaved();
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4 bg-black/30 backdrop-blur-[2px]">
      <div className="w-full max-h-[92dvh] max-w-lg bg-white rounded-3xl border border-orange-100 shadow-2xl overflow-hidden flex flex-col">
        <div className="px-4 sm:px-6 py-4 border-b border-orange-100 bg-[#FFFCFA] flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-lg sm:text-xl font-extrabold">Sharing Device</h2>
            <p className="text-sm text-muted mt-0.5">Bagikan akses device ke 1 user tambahan.</p>
          </div>
          <button onClick={onClose} className="px-3 py-1.5 rounded-xl border border-orange-100 hover:bg-brand-50 text-sm">
            Tutup
          </button>
        </div>

        <div className="p-4 sm:p-6 space-y-4 overflow-y-auto">
          <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
            <p className="text-xs font-semibold text-brand-700 mb-1">Aturan</p>
            <p className="text-sm text-muted">
              Maksimal 2 user per device: <span className="font-medium text-ink">1 owner + 1 user shared</span>.
            </p>
          </div>

          <label className="block">
            <span className="text-sm font-semibold">Pilih user untuk dibagikan</span>
            <select
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
              className="mt-2 w-full rounded-xl border border-orange-100 bg-brand-50/30 px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-brand-200"
            >
              <option value="">-- Pilih user --</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.email})
                </option>
              ))}
            </select>
          </label>

          {currentSharedUserId && (
            <div className="p-4 rounded-2xl border border-orange-100 bg-white">
              <p className="text-xs text-muted mb-1">Saat ini dibagikan ke</p>
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-brand-100 text-brand-700 grid place-items-center font-bold text-sm">
                    {(currentUser?.name || currentSharedUserId || 'A').slice(0, 1).toUpperCase()}
                  </div>
                  <div>
                    <p className="text-sm font-semibold">{currentUser?.name || currentSharedUserId}</p>
                    <p className="text-xs text-muted">{currentUser?.email || 'Shared user aktif'}</p>
                  </div>
                </div>
                <button
                  onClick={unshare}
                  disabled={busy}
                  className="text-xs font-semibold text-rose-600 hover:bg-rose-50 px-3 py-2 rounded-lg disabled:opacity-50"
                >
                  Unshare
                </button>
              </div>
            </div>
          )}

          {error && <p className="text-sm text-rose-600">{error}</p>}
        </div>

        <div className="px-6 py-5 border-t border-orange-100 flex justify-end gap-3 bg-[#FFFCFA]">
          <button onClick={onClose} className="px-5 py-3 rounded-xl text-sm font-semibold text-muted hover:bg-orange-50">
            Batal
          </button>
          <button
            onClick={async () => {
              if (!deviceId) return;
              setBusy(true);
              setError(null);
              try {
                await api(`/api/v1/devices/${deviceId}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ sharedWithUserId: selected || null })
                });
                onSaved();
                onClose();
              } catch (err: any) {
                setError(err.message);
              } finally {
                setBusy(false);
              }
            }}
            disabled={busy}
            className="px-5 py-3 rounded-xl text-sm font-semibold bg-brand-500 hover:bg-brand-600 text-white shadow-soft disabled:opacity-60"
          >
            Simpan Sharing
          </button>
        </div>
      </div>
    </div>
  );
}
