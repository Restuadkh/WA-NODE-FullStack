import { Fragment, useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useAuth } from "../auth";
import { getSocket } from "../socket";
import StatusBadge from "../components/StatusBadge";
import QrModal from "../components/QrModal";
import DeviceEditModal from "../components/DeviceEditModal";

const fmt = (d) => (d ? new Date(d).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" }) : "-");

export default function Devices() {
  const { user } = useAuth();
  // Hanya admin yang boleh mengelola device; agent boleh melihat & menautkan QR.
  const isAdmin = user?.role === "admin";
  const canAdd = isAdmin;
  const canEdit = isAdmin;
  const canDelete = isAdmin;

  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [showWebhookSecret, setShowWebhookSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [qrDevice, setQrDevice] = useState(null);
  const [editDevice, setEditDevice] = useState(null);
  const [logDevice, setLogDevice] = useState(null);
  const [logs, setLogs] = useState([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [testEvent, setTestEvent] = useState("messages");
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [expandedLog, setExpandedLog] = useState(null);

  const load = useCallback(async () => {
    try {
      setDevices(await api.listDevices());
      setError("");
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const socket = getSocket();
    const onStatus = ({ device_id, status }) =>
      setDevices((list) => list.map((d) => (d.id === device_id ? { ...d, status } : d)));
    socket.on("device:status", onStatus);
    const poll = setInterval(load, 15000); // cadangan bila socket tidak tersambung
    return () => {
      socket.off("device:status", onStatus);
      clearInterval(poll);
    };
  }, [load]);

  const create = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const device = await api.createDevice(name.trim(), phone.trim(), {
        webhook_url: webhookUrl.trim() || undefined,
        webhook_secret: webhookSecret || undefined,
      });
      setName("");
      setPhone("");
      setWebhookUrl("");
      setWebhookSecret("");
      setShowForm(false);
      await load();
      setQrDevice(device); // langsung tampilkan QR
    } catch (e2) {
      setError(e2.message);
    } finally {
      setBusy(false);
    }
  };

  const loadLogs = async (d) => {
    setLogDevice(d);
    setLogsLoading(true);
    setTestResult(null);
    setExpandedLog(null);
    try {
      setLogs(await api.deviceWebhookLogs(d.id, { limit: 50 }));
    } catch (e) {
      setError(e.message);
      setLogs([]);
    } finally {
      setLogsLoading(false);
    }
  };

  // Kirim event uji ke webhook device, lalu tampilkan hasilnya (status HTTP, durasi, response).
  const sendTest = async (d, event = testEvent) => {
    setTestBusy(true);
    setTestResult(null);
    try {
      const result = await api.deviceWebhookTest(d.id, event);
      setTestResult(result);
      setLogs((prev) => [result, ...prev].slice(0, 50)); // tampilkan langsung di atas
    } catch (e) {
      setTestResult({ success: false, error: e.message });
    } finally {
      setTestBusy(false);
    }
  };

  const remove = async (d) => {
    const ok = window.confirm(
      `Hapus device “${d.name}”?\n\nWhatsApp akan di-logout dan semua chat serta pesan device ini ikut terhapus. Tindakan ini tidak bisa dibatalkan.`,
    );
    if (!ok) return;
    try {
      await api.deleteDevice(d.id);
      await load();
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Devices</h1>
          <p className="muted">Nomor WhatsApp yang tertaut ke gateway.</p>
        </div>
        {canAdd && (
          <button className="btn btn-primary" onClick={() => setShowForm((v) => !v)}>
            {showForm ? "Batal" : "+ Tambah device"}
          </button>
        )}
      </header>

      {showForm && (
        <form className="card form-row" onSubmit={create}>
          <label className="field grow">
            <span>Nama device</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="mis. CS Fokus.Net" maxLength={100} required autoFocus />
          </label>
          <label className="field grow">
            <span>Nomor (opsional)</span>
            <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="628123456789" inputMode="numeric" />
          </label>
          <label className="field grow">
            <span>Webhook URL (opsional)</span>
            <input
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="https://contoh.com/webhook/whatsapp"
              inputMode="url"
              maxLength={500}
            />
          </label>
          <label className="field grow">
            <span>Webhook secret (opsional)</span>
            <div className="input-with-action">
              <input
                value={webhookSecret}
                onChange={(e) => setWebhookSecret(e.target.value)}
                placeholder="untuk signature X-Signature"
                type={showWebhookSecret ? "text" : "password"}
                autoComplete="new-password"
                maxLength={255}
              />
              <button type="button" className="btn btn-sm" onClick={() => setShowWebhookSecret((v) => !v)}>
                {showWebhookSecret ? "Sembunyikan" : "Lihat"}
              </button>
            </div>
          </label>
          <button className="btn btn-primary" disabled={busy}>
            {busy ? "Membuat…" : "Buat & tautkan"}
          </button>
          <p className="muted small form-hint">
            Webhook menerima event <code>messages</code> dan <code>connection</code> khusus device ini.
            Bisa diubah kapan saja lewat tombol Edit.
          </p>
        </form>
      )}

      {error && <div className="alert alert-error">{error}</div>}

      <div className="card table-card">
        {loading ? (
          <div className="empty">Memuat…</div>
        ) : devices.length === 0 ? (
          <div className="empty">
            {canAdd ? "Belum ada device. Klik “Tambah device” untuk mulai." : "Belum ada device. Minta admin untuk menambahkan."}
          </div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Nama</th>
                <th>Nomor</th>
                <th>Status</th>
                <th>Terakhir terhubung</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {devices.map((d) => (
                <tr key={d.id}>
                  <td>
                    <div className="strong">{d.name}</div>
                    {d.webhook_configured && <div className="muted small">webhook aktif</div>}
                    {d.instance_key && <div className="muted small mono">key: {d.instance_key}</div>}
                  </td>
                  <td className="mono">{d.phone_number || "-"}</td>
                  <td>
                    <StatusBadge status={d.status} />
                  </td>
                  <td className="muted">{fmt(d.last_connected_at)}</td>
                  <td className="right actions">
                    {d.status !== "connected" && (
                      <button className="btn btn-sm" onClick={() => setQrDevice(d)}>
                        Tautkan
                      </button>
                    )}
                    {canEdit && (
                      <button className="btn btn-sm" onClick={() => setEditDevice(d)}>
                        Edit
                      </button>
                    )}
                    <button className="btn btn-sm" onClick={() => loadLogs(d)}>
                      Log
                    </button>
                    {canDelete && (
                      <button className="btn btn-sm btn-danger" onClick={() => remove(d)}>
                        Hapus
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {devices.some((d) => d.instance_key) && (
        <p className="muted small">
          <code>key</code> dipakai aplikasi lain untuk mengirim pesan lewat <code>POST /api/message/text?key=…</code>.
          Hanya admin yang dapat melihatnya.
        </p>
      )}

      {editDevice && (
        <DeviceEditModal device={editDevice} onClose={() => setEditDevice(null)} onSaved={load} />
      )}

      {qrDevice && (
        <QrModal
          device={qrDevice}
          onClose={() => {
            setQrDevice(null);
            load();
          }}
          onConnected={load}
        />
      )}

      {logDevice && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setLogDevice(null)}>
          <div className="modal wide" role="dialog" aria-modal="true" aria-label="Log webhook">
            <div className="modal-head">
              <div>
                <h2>Log Webhook</h2>
                <p className="muted small">{logDevice.name} — 50 log terakhir (cache 15 detik).</p>
              </div>
              <div className="actions">
                <button type="button" className="btn btn-sm" onClick={() => loadLogs(logDevice)}>Refresh</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLogDevice(null)}>Tutup</button>
              </div>
            </div>

            {/* Panel kirim event uji ke webhook */}
            {isAdmin && (
              <div className="webhook-test-panel">
                <div className="field grow" style={{ marginBottom: 0 }}>
                  <span>Event uji</span>
                  <select
                    className="select"
                    value={testEvent}
                    onChange={(e) => setTestEvent(e.target.value)}
                  >
                    <option value="messages">messages — pesan masuk</option>
                    <option value="message.update">message.update — status pesan</option>
                    <option value="connection">connection — status device</option>
                  </select>
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={testBusy}
                  onClick={() => sendTest(logDevice)}
                >
                  {testBusy ? "Mengirim…" : "Kirim event uji"}
                </button>
              </div>
            )}

            {testResult && (
              <div className={`alert ${testResult.success ? "alert-success" : "alert-error"}`}>
                {testResult.success
                  ? `Terkirim — HTTP ${testResult.status_code ?? "-"}, ${testResult.duration_ms ?? "-"}ms. Balasan: ${testResult.response_body || "(kosong)"}`
                  : `Gagal: ${testResult.error}`}
              </div>
            )}

            {logsLoading ? (
              <div className="empty">Memuat…</div>
            ) : logs.length === 0 ? (
              <div className="empty">Belum ada log webhook.</div>
            ) : (
              <div className="table-card" style={{ maxHeight: 420, overflow: "auto" }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Waktu</th>
                      <th>Event</th>
                      <th>Status</th>
                      <th>HTTP</th>
                      <th>Durasi</th>
                      <th>Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logs.map((l) => (
                      <Fragment key={l.id ?? `${l.request_id}-${l.createdAt}`}>
                        <tr
                          className="log-row"
                          onClick={() => setExpandedLog((cur) => (cur === l.id ? null : l.id))}
                          title="Klik untuk lihat payload & response"
                        >
                          <td className="muted small">{fmt(l.createdAt)}</td>
                          <td><code>{l.event}</code></td>
                          <td>{l.success ? <span className="badge badge-success">Sukses</span> : <span className="badge badge-error">Gagal</span>}</td>
                          <td className="mono">{l.status_code ?? "-"}</td>
                          <td className="mono">{l.duration_ms != null ? `${l.duration_ms}ms` : "-"}</td>
                          <td className="small muted" style={{ maxWidth: 320, overflowWrap: "anywhere" }}>{l.error || l.url}</td>
                        </tr>
                        {expandedLog === l.id && (
                          <tr className="log-detail-row">
                            <td colSpan={6}>
                              <div className="log-detail-grid">
                                <div>
                                  <strong>Request (payload)</strong>
                                  <pre>{l.payload || "(tidak terekam)"}</pre>
                                </div>
                                <div>
                                  <strong>Response</strong>
                                  <pre>{l.response_body || "(kosong)"}</pre>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
