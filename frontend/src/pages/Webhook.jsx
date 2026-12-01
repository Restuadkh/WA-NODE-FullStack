import { Fragment, useCallback, useEffect, useState } from "react";
import { api } from "../api";

const fmt = (d) => (d ? new Date(d).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "medium" }) : "-");

const EVENTS = ["messages", "message.update", "connection"];
const EVENT_LABELS = {
  messages: "messages — pesan masuk/keluar",
  "message.update": "message.update — status pesan",
  connection: "connection — status device",
};

// Statistik ringkas dari log yang dimuat.
function summarize(logs) {
  const total = logs.length;
  const ok = logs.filter((l) => l.success).length;
  const failed = total - ok;
  const durations = logs.filter((l) => l.duration_ms != null).map((l) => l.duration_ms);
  const avg = durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null;
  const last = logs[0] || null;
  return { total, ok, failed, avg, last };
}

export default function Webhook() {
  const [devices, setDevices] = useState([]);
  const [deviceId, setDeviceId] = useState("");
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Filter & paging
  const [event, setEvent] = useState("all");
  const [status, setStatus] = useState("all");
  const [limit, setLimit] = useState(50);
  const [before, setBefore] = useState(""); // ISO date dari log terakhir untuk "Muat lagi"

  // Panel uji
  const [testEvent, setTestEvent] = useState("messages");
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState(null);

  // Detail log (baris yang dibentangkan)
  const [expandedLog, setExpandedLog] = useState(null);

  const load = useCallback(async () => {
    if (!deviceId) {
      setLogs([]);
      return;
    }
    setLoading(true);
    try {
      const data = await api.deviceWebhookLogs(deviceId, { limit, status, event });
      setLogs(data);
      setBefore(data.length ? data[data.length - 1].createdAt : "");
      setError("");
    } catch (e) {
      setError(e.message);
      setLogs([]);
    } finally {
      setLoading(false);
    }
  }, [deviceId, limit, status, event]);

  useEffect(() => {
    api
      .listDevices()
      .then((list) => {
        setDevices(list);
        if (list.length) setDeviceId((cur) => cur || list[0].id);
      })
      .catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Kirim event uji ke webhook device terpilih, lalu tampilkan hasil + sisipkan ke tabel.
  const sendTest = async () => {
    if (!deviceId || testBusy) return;
    setTestBusy(true);
    setTestResult(null);
    try {
      const result = await api.deviceWebhookTest(deviceId, testEvent);
      setTestResult(result);
      // Sisipkan ke tabel; createdAt diisi lokal bila server tidak mengirimnya.
      setLogs((prev) => [{ ...result, createdAt: result.createdAt || new Date().toISOString() }, ...prev].slice(0, limit));
      setError("");
    } catch (e) {
      setTestResult({ success: false, error: e.message });
    } finally {
      setTestBusy(false);
    }
  };

  // Paging: ambil log sebelum log terlama yang sedang tampil.
  const loadOlder = async () => {
    if (!deviceId || !before || loading) return;
    setLoading(true);
    try {
      const older = await api.deviceWebhookLogs(deviceId, { limit, status, event, before });
      setLogs((prev) => [...prev, ...older]);
      setBefore(older.length ? older[older.length - 1].createdAt : "");
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const device = devices.find((d) => d.id === deviceId) || null;
  const stats = summarize(logs);
  const hasMore = logs.length >= limit;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Webhook</h1>
          <p className="muted small">
            Log pengiriman event ke aplikasi Anda + alat uji manual. Format payload &amp; verifikasi signature ada di{" "}
            <b>Dok API</b>.
          </p>
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {devices.length === 0 && !loading ? (
        <div className="card empty">
          Belum ada device. Tambahkan device dulu di halaman <b>Devices</b>, lalu atur Webhook URL-nya.
        </div>
      ) : (
        <>
          {/* ===== Panel pengujian manual ===== */}
          <div className="card webhook-test-card">
            <h2>Uji Webhook Manual</h2>
            <p className="muted small">
              Kirim event contoh ke Webhook URL device (envelope &amp; signature sama seperti pengiriman asli).
              Balasan penerima harus <code className="inline">2xx</code>.
            </p>
            <div className="webhook-test-panel">
              <div className="field grow">
                <span>Device</span>
                <select className="select" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                      {d.webhook_configured ? "" : " — tanpa webhook"}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field grow">
                <span>Event uji</span>
                <select className="select" value={testEvent} onChange={(e) => setTestEvent(e.target.value)}>
                  {EVENTS.map((ev) => (
                    <option key={ev} value={ev}>
                      {EVENT_LABELS[ev]}
                    </option>
                  ))}
                </select>
              </div>
              <button type="button" className="btn btn-primary" disabled={testBusy || !deviceId} onClick={sendTest}>
                {testBusy ? "Mengirim…" : "Kirim event uji"}
              </button>
            </div>
            {device && !device.webhook_configured && (
              <div className="alert alert-warn">
                Device ini belum punya Webhook URL. Isi lewat <b>Devices → Edit</b> — tanpa URL, event tidak dikirim
                ke mana pun.
              </div>
            )}
            {testResult && (
              <div className={`alert ${testResult.success ? "alert-success" : "alert-error"}`}>
                {testResult.success
                  ? `Terkirim — HTTP ${testResult.status_code ?? "-"}, ${testResult.duration_ms ?? "-"}ms. Balasan: ${
                      testResult.response_body || "(kosong)"
                    }`
                  : `Gagal: ${testResult.error}`}
                {testResult.url ? <span className="muted"> — {testResult.url}</span> : null}
              </div>
            )}
          </div>

          {/* ===== Statistik ringkas ===== */}
          <div className="webhook-stats">
            <div className="stat">
              <span>Log tampil</span>
              <b>{stats.total}</b>
            </div>
            <div className="stat">
              <span>Sukses</span>
              <b>{stats.ok}</b>
            </div>
            <div className="stat">
              <span>Gagal</span>
              <b>{stats.failed}</b>
            </div>
            <div className="stat">
              <span>Durasi rata-rata</span>
              <b>{stats.avg != null ? `${stats.avg}ms` : "-"}</b>
            </div>
          </div>

          {/* ===== Filter ===== */}
          <div className="card">
            <div className="webhook-filter">
              <div className="field">
                <span>Device</span>
                <select className="select" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <span>Event</span>
                <select className="select" value={event} onChange={(e) => setEvent(e.target.value)}>
                  <option value="all">Semua event</option>
                  {EVENTS.map((ev) => (
                    <option key={ev} value={ev}>
                      {ev}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <span>Status</span>
                <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="all">Semua status</option>
                  <option value="success">Sukses saja</option>
                  <option value="failed">Gagal saja</option>
                </select>
              </div>
              <div className="field">
                <span>Jumlah</span>
                <select className="select" value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
                  <option value={50}>50 terakhir</option>
                  <option value={100}>100 terakhir</option>
                  <option value={200}>200 terakhir</option>
                </select>
              </div>
              <button type="button" className="btn" onClick={load} disabled={loading}>
                Refresh
              </button>
            </div>

            {loading ? (
              <div className="empty">Memuat…</div>
            ) : logs.length === 0 ? (
              <div className="empty">
                Belum ada log. Kirim event uji di atas, atau tunggu pesan masuk/keluar pada device ini.
              </div>
            ) : (
              <>
                <div className="table-card">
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
                      {logs.map((l, i) => (
                        <Fragment key={l.id ?? `${l.request_id ?? "test"}-${i}`}>
                          <tr
                            className="log-row"
                            onClick={() => setExpandedLog((cur) => (cur === (l.id ?? `t-${i}`) ? null : l.id ?? `t-${i}`))}
                            title="Klik untuk lihat payload & response"
                          >
                            <td className="muted small">{fmt(l.createdAt)}</td>
                            <td>
                              <code>{l.event}</code>
                            </td>
                            <td>
                              {l.success ? (
                                <span className="badge badge-success">Sukses</span>
                              ) : (
                                <span className="badge badge-error">Gagal</span>
                              )}
                            </td>
                            <td className="mono">{l.status_code ?? "-"}</td>
                            <td className="mono">{l.duration_ms != null ? `${l.duration_ms}ms` : "-"}</td>
                            <td className="small muted" style={{ maxWidth: 320, overflowWrap: "anywhere" }}>
                              {l.error || l.url}
                            </td>
                          </tr>
                          {expandedLog === (l.id ?? `t-${i}`) && (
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
                {hasMore && before && (
                  <div className="webhook-more">
                    <button type="button" className="btn" onClick={loadOlder} disabled={loading}>
                      Muat log lebih lama
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
