import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { fmtDateTime } from '../lib/time';

type Log = {
  id: string;
  level: string;
  source: string;
  category: string;
  message: string;
  detail: string | null;
  created_at: string;
};

type ProcessStatus = {
  status: string;
  pid: number | null;
  pmId: number | null;
  cpu: number;
  ram: number;
  uptime: number | null;
};

type Props = {
  open: boolean;
  deviceId?: string | null;
  deviceName?: string | null;
  port?: number | null;
  number?: string | null;
  onClose: () => void;
};

export default function DeviceDetailModal({ open, deviceId, deviceName, port, number, onClose }: Props) {
  const [status, setStatus] = useState<any>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  async function load() {
    if (!deviceId) return;
    setLoading(true);
    setError(null);
    try {
      const [proc, logs] = await Promise.all([
        api<{ status: any }>(`/api/v1/devices/${deviceId}/process`),
        api<{ items: any[] }>(`/api/v1/logs?deviceId=${deviceId}&page=1&limit=20`)
      ]);
      setStatus({
        process: proc.status,
        logs: logs.items
      });
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open && deviceId) {
      load();
    }
  }, [open, deviceId]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4 bg-black/30 backdrop-blur-[2px]">
      <div className="w-full max-h-[92dvh] max-w-4xl bg-white rounded-3xl border border-orange-100 shadow-2xl overflow-hidden flex flex-col">
        <div className="px-4 sm:px-6 py-4 border-b border-orange-100 bg-[#FFFCFA] flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-lg sm:text-xl font-extrabold">Detail Device</h2>
            <p className="text-sm text-muted mt-0.5">{deviceName || 'Device'}</p>
          </div>
          <button onClick={onClose} className="px-3 py-1.5 rounded-xl border border-orange-100 hover:bg-brand-50 text-sm">
            Tutup
          </button>
        </div>

        <div className="p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5 overflow-y-auto">
          <div className="space-y-3">
            <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
              <p className="text-xs text-muted">Status</p>
              <p className="font-bold mt-1">{status?.process?.status || '-'}</p>
            </div>
            <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
              <p className="text-xs text-muted">PID</p>
              <p className="font-semibold mt-1">{status?.process?.pid || '-'}</p>
            </div>
            <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
              <p className="text-xs text-muted">Device ID</p>
              <p className="font-mono text-xs font-semibold mt-1 break-all">{deviceId || '-'}</p>
            </div>
            <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
              <p className="text-xs text-muted">Port / Nomor</p>
              <p className="font-semibold mt-1">{port} / {number}</p>
            </div>
            <div className="p-4 rounded-2xl bg-brand-50/60 border border-orange-100">
              <p className="text-xs text-muted">CPU / RAM</p>
              <p className="font-semibold mt-1">
                {status?.process?.cpu ?? '-'}% / {status?.process?.ram ? `${(status.process.ram / 1024 / 1024).toFixed(1)} MB` : '-'}
              </p>
            </div>
          </div>

          <div className="lg:col-span-2">
            <p className="text-sm font-semibold mb-2">Log terbaru</p>
            <div className="rounded-2xl border border-orange-100 bg-[#1f1a17] text-[#FBE9DD] p-4 h-72 overflow-auto text-xs">
              {status?.logs?.length ? (
                status.logs.map((l: any) => (
                  <div key={l.id} className="mb-2">
                    <div className="font-mono text-[11px] text-[#F3D7C3]">
                      [{fmtDateTime(l.created_at)}] [{l.level}] {l.message}
                    </div>
                    {l.detail && (
                      <pre className="text-[10px] text-[#F3D7C3] opacity-80">{l.detail}</pre>
                    )}
                  </div>
                ))
              ) : (
                <p className="text-muted">Belum ada log.</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
