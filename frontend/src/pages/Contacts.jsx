import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";

const DEVICE_KEY = "wa_selected_device";
const fmt = (d) => (d ? new Date(d).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" }) : "-");

function SendModal({ deviceId, contact, onClose }) {
  const [mode, setMode] = useState("text"); // text | image | video | audio | document
  const [text, setText] = useState("");
  const [file, setFile] = useState(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");

  const accept = useMemo(() => {
    if (mode === "image") return "image/*";
    if (mode === "video") return "video/*";
    if (mode === "audio") return "audio/*";
    if (mode === "document") return ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.txt,*/*";
    return undefined;
  }, [mode]);

  const submit = async (e) => {
    e.preventDefault();
    if (sending) return;
    setError("");
    setOk("");
    try {
      setSending(true);
      const chat = await api.openContactChat(deviceId, contact.id);
      const chatId = chat?.chat_id;
      if (!chatId) throw new Error("Chat tidak ditemukan");
      if (mode === "text") {
        const body = text.trim();
        if (!body) throw new Error("Isi pesan wajib diisi");
        await api.sendMessage(chatId, body);
      } else {
        if (!file) throw new Error("Pilih file dulu");
        await api.sendMedia(chatId, file, { caption: text.trim(), type: mode });
      }
      setOk("Pesan berhasil dikirim.");
      setText("");
      setFile(null);
    } catch (err) {
      setError(err.message || "Gagal mengirim pesan");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="modal wide" role="dialog" aria-modal="true" aria-label="Kirim pesan" onSubmit={submit}>
        <div className="modal-head">
          <div>
            <h2>Kirim Pesan</h2>
            <p className="muted small">
              {contact.notify || "Kontak"} {contact.phone ? `· ${contact.phone}` : ""} {contact.lid ? `· ${contact.lid}` : ""}
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>Tutup</button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}
        {ok && <div className="alert" style={{ background: "var(--ok-bg,#ecfdf3)", color: "var(--ok-text,#166534)" }}>{ok}</div>}

        <label className="field">
          <span>Tipe pesan</span>
          <select className="select" value={mode} onChange={(e) => { setMode(e.target.value); setFile(null); }}>
            <option value="text">Text</option>
            <option value="image">Image</option>
            <option value="video">Video</option>
            <option value="audio">Audio</option>
            <option value="document">Document</option>
          </select>
        </label>

        {mode !== "text" && (
          <label className="field">
            <span>File {mode}</span>
            <input className="input" type="file" accept={accept} onChange={(e) => setFile(e.target.files?.[0] || null)} />
            {file && <span className="muted small">{file.name}</span>}
          </label>
        )}

        <label className="field">
          <span>{mode === "text" ? "Pesan" : "Caption (opsional)"}</span>
          <textarea className="input" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={mode === "text" ? "Tulis pesan..." : "Tulis caption..."} />
        </label>

        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Batal</button>
          <button className="btn btn-primary" disabled={sending}>{sending ? "Mengirim..." : "Kirim"}</button>
        </div>
      </form>
    </div>
  );
}

function SortableTh({ label, k, sort, onSort, align, className }) {
  const active = sort.key === k;
  return (
    <th className={className} style={align ? { textAlign: align } : undefined} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={() => onSort(k)}
        title={`Urutkan berdasarkan ${label}`}
        style={{ background: "none", border: 0, padding: 0, font: "inherit", color: "inherit", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4, justifyContent: align === "right" ? "flex-end" : "flex-start", width: "100%" }}
      >
        {label}
        <span style={{ opacity: active ? 1 : 0.4, fontSize: 10 }}>{active ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}</span>
      </button>
    </th>
  );
}

export default function Contacts() {
  const nav = useNavigate();
  const [devices, setDevices] = useState([]);
  const [deviceId, setDeviceId] = useState(() => localStorage.getItem(DEVICE_KEY) || "");
  const [rows, setRows] = useState([]);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState({ key: "updated_at", dir: "desc" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [sendContact, setSendContact] = useState(null);
  const [importing, setImporting] = useState(false);
  const [editing, setEditing] = useState(null); // { id, value, saving }

  useEffect(() => {
    api.listDevices().then((list) => {
      setDevices(list || []);
      setDeviceId((cur) => (list.some((d) => d.id === cur) ? cur : list[0]?.id || ""));
    }).catch((e) => setError(e.message)).finally(() => setLoading(false));
  }, []);

  useEffect(() => { if (deviceId) localStorage.setItem(DEVICE_KEY, deviceId); }, [deviceId]);

  const load = useCallback(async () => {
    if (!deviceId) { setRows([]); return; }
    setLoading(true);
    try {
      const data = await api.listContacts(deviceId);
      setRows(Array.isArray(data) ? data : []);
      setError("");
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [deviceId]);

  useEffect(() => { load(); }, [load]);

  const toggleSort = useCallback((key) => {
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  }, []);

  // Pencarian cepat (client-side) + pengurutan kolom.
  const view = useMemo(() => {
    const term = q.trim().toLowerCase();
    let list = rows;
    if (term) {
      list = list.filter((c) => `${c.notify || ""} ${c.phone || ""} ${c.lid || ""}`.toLowerCase().includes(term));
    }
    const dir = sort.dir === "asc" ? 1 : -1;
    const val = (c) => {
      if (sort.key === "notify") return (c.notify || "").toLowerCase();
      if (sort.key === "phone") return (c.phone || "").toLowerCase();
      if (sort.key === "lid") return (c.lid || "").toLowerCase();
      return new Date(c.updated_at || c.created_at || 0).getTime();
    };
    return [...list].sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      if (va < vb) return -1 * dir;
      if (va > vb) return 1 * dir;
      return 0;
    });
  }, [rows, q, sort]);

  const saveEdit = async () => {
    if (!editing || editing.saving) return;
    const value = editing.value.trim();
    setEditing({ ...editing, saving: true });
    try {
      await api.updateContact(deviceId, editing.id, value);
      setRows((rs) => rs.map((r) => (r.id === editing.id ? { ...r, notify: value || null } : r)));
      setEditing(null);
      setError("");
    } catch (e) {
      setError(e.message);
      setEditing((ed) => (ed ? { ...ed, saving: false } : ed));
    }
  };

  const openChat = async (c) => {
    try {
      const res = await api.openContactChat(deviceId, c.id);
      if (res?.chat_id) nav(`/dashboard?chat=${encodeURIComponent(res.chat_id)}`);
    } catch (e) {
      setError(e.message);
    }
  };

  const device = devices.find((d) => d.id === deviceId);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Kontak</h1>
          <p className="muted">Kontak tersinkron dari WhatsApp/device. Klik Chat untuk buka inbox, Kirim untuk kirim cepat, atau Edit untuk ubah nama.</p>
        </div>
      </header>

      {error && <div className="alert alert-error">{error}</div>}

      <div className="card form-row" style={{ marginBottom: 16 }}>
        <label className="field grow">
          <span>Device</span>
          <select className="select" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
            {devices.map((d) => <option key={d.id} value={d.id}>{d.name}{d.phone_number ? ` · ${d.phone_number}` : ""}</option>)}
          </select>
        </label>
        <label className="field grow">
          <span>Cari cepat</span>
          <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nama, nomor, atau LID" />
        </label>
        <label className="btn" style={{ marginBottom: 0, cursor: importing ? "wait" : "pointer" }}>
          {importing ? "Import..." : "Import VCF"}
          <input
            type="file"
            accept=".vcf,text/vcard,text/x-vcard"
            hidden
            disabled={importing || !deviceId}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file || !deviceId) return;
              setImporting(true);
              setError("");
              try {
                const r = await api.importContactsVcf(deviceId, file);
                await load();
                alert(`Import VCF selesai. Total: ${r.total}, dibuat: ${r.created}, diproses: ${r.processed}, dilewati: ${r.skipped}${r.merged ? `, digabung: ${r.merged}` : ""}.`);
              } catch (err) {
                setError(err.message);
              } finally {
                setImporting(false);
              }
            }}
          />
        </label>
        <button className="btn" onClick={load} disabled={loading}>{loading ? "Memuat..." : "Refresh"}</button>
      </div>

      <div className="table-card card">
        <table className="table">
          <thead>
            <tr>
              <SortableTh label="Notify/Nama" k="notify" sort={sort} onSort={toggleSort} />
              <SortableTh label="Nomor" k="phone" sort={sort} onSort={toggleSort} />
              <SortableTh label="LID" k="lid" sort={sort} onSort={toggleSort} />
              <SortableTh label="Updated" k="updated_at" sort={sort} onSort={toggleSort} />
              <th style={{ textAlign: "right" }}>Aksi</th>
            </tr>
          </thead>
          <tbody>
            {!loading && view.length === 0 && (
              <tr><td colSpan={5} className="muted">Belum ada kontak tersinkron untuk device ini.</td></tr>
            )}
            {view.map((c) => (
              <tr key={c.id}>
                <td>
                  {editing?.id === c.id ? (
                    <div className="actions">
                      <input
                        className="input"
                        autoFocus
                        value={editing.value}
                        onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                        onKeyDown={(e) => { if (e.key === "Enter") saveEdit(); if (e.key === "Escape") setEditing(null); }}
                        style={{ minWidth: 150 }}
                      />
                      <button className="btn btn-primary btn-sm" onClick={saveEdit} disabled={editing.saving}>{editing.saving ? "..." : "Simpan"}</button>
                      <button className="btn btn-sm" onClick={() => setEditing(null)}>Batal</button>
                    </div>
                  ) : (
                    <div className="strong">
                      {c.notify || "-"}
                      {c.merged_count > 1 && <span className="muted small"> · {c.merged_count} gabung</span>}
                    </div>
                  )}
                  <div className="muted small">{device?.name || ""}</div>
                </td>
                <td className="mono">{c.phone || "-"}</td>
                <td className="mono small muted">{c.lid || "-"}</td>
                <td className="small muted">{fmt(c.updated_at || c.created_at)}</td>
                <td>
                  <div className="actions">
                    {c.phone && <a className="btn btn-sm" href={`https://wa.me/${String(c.phone).replace(/\D/g, "")}`} target="_blank" rel="noreferrer">WA.me</a>}
                    <button className="btn btn-sm" onClick={() => openChat(c)}>Chat</button>
                    <button className="btn btn-sm" onClick={() => setEditing({ id: c.id, value: c.notify || "", saving: false })}>Edit</button>
                    <button className="btn btn-primary btn-sm" onClick={() => setSendContact(c)}>Kirim</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {sendContact && <SendModal deviceId={deviceId} contact={sendContact} onClose={() => setSendContact(null)} />}
    </div>
  );
}
