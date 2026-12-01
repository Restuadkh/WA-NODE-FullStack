import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { getSocket } from "../socket";
import StatusBadge from "./StatusBadge";

// Menampilkan QR/pairing code untuk satu device dan memantau status sampai terhubung.
// Setiap polling juga membuat backend memulai ulang instance yang terputus / QR-nya kedaluwarsa.
export default function QrModal({ device, onClose, onConnected }) {
  const method = device.link_mode === "code" ? "code" : "qr";
  const phone = device.phone_number || "";
  const [info, setInfo] = useState(null); // { status, qr, pairing_code }
  const [status, setStatus] = useState(device.status);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const connectedRef = useRef(false);

  useEffect(() => {
    let alive = true;
    let timer;

    const tick = async () => {
      try {
        const d = await api.deviceLinkInfo(device.id, { method, phone });
        if (!alive) return;
        setInfo(d);
        setStatus(d.status);
        setError("");
        if (d.status === "connected") {
          if (!connectedRef.current) {
            connectedRef.current = true;
            onConnected?.();
          }
          return; // berhenti polling
        }
      } catch (e) {
        if (alive) setError(e.message);
      }
      if (alive) {
        setLoading(false);
        timer = setTimeout(tick, 3000);
      }
    };
    setLoading(true);
    setError("");
    tick();

    const socket = getSocket();
    const onStatus = (p) => {
      if (p.device_id === device.id) setStatus(p.status);
    };
    socket.on("device:status", onStatus);

    return () => {
      alive = false;
      clearTimeout(timer);
      socket.off("device:status", onStatus);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device.id]);

  const connected = status === "connected";
  const retrying = info?.attempts;
  const cooldown = info?.cooldown_ms;

  // Keterangan koneksi otomatis: sedang mencoba (x/N), menunggu cooldown, atau menunggu QR.
  const retryNote = connected
    ? null
    : cooldown
      ? `Gagal terhubung setelah ${retrying?.attempts_max || 3} percobaan. Coba lagi dalam ${Math.ceil(cooldown / 1000)} detik.`
      : retrying
        ? `Menghubungkan ulang otomatis… percobaan ${retrying.attempts_used + 1}/${retrying.attempts_max}`
        : null;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Tautkan device">
        <div className="modal-head">
          <div>
            <h2>{device.name}</h2>
            <StatusBadge status={status} />
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            Tutup
          </button>
        </div>

        {!connected && (
          <p className="muted small">
            Mode linking: <strong>{method === "code" ? "Pairing Code" : "QR Code"}</strong>.
            {method === "code" ? ` Nomor: ${phone || "-"}.` : ""} Ubah mode di tombol <strong>Edit</strong> device.
          </p>
        )}

        <div className="qr-area">
          {connected ? (
            <div className="qr-done">
              <div className="qr-check">✓</div>
              <p>Device berhasil terhubung.</p>
            </div>
          ) : loading ? (
            <div className="qr-placeholder">Memuat…</div>
          ) : method === "qr" && info?.qr ? (
            <img src={info.qr} alt="QR WhatsApp" className="qr-img" />
          ) : method === "code" && info?.pairing_code ? (
            <div className="pairing-code-box">
              <div className="pairing-code">{info.pairing_code}</div>
              <p className="muted small">Masukkan kode ini di WhatsApp &gt; Perangkat tertaut &gt; Tautkan dengan nomor telepon.</p>
            </div>
          ) : (
            <div className="qr-placeholder">
              {error || (method === "qr" ? "Menunggu QR dari WhatsApp…" : "Menunggu pairing code dari WhatsApp…")}
            </div>
          )}
        </div>

        {!connected && method === "qr" && (
          <ol className="qr-steps">
            <li>Buka WhatsApp di ponsel</li>
            <li>Pengaturan → Perangkat tertaut → Tautkan perangkat</li>
            <li>Arahkan kamera ke QR di atas (QR diperbarui otomatis)</li>
          </ol>
        )}
        {!connected && method === "code" && (
          <ol className="qr-steps">
            <li>Buka WhatsApp di ponsel</li>
            <li>Pengaturan → Perangkat tertaut → Tautkan perangkat</li>
            <li>Pilih “Tautkan dengan nomor telepon saja” lalu masukkan kode</li>
          </ol>
        )}
        {!connected && retryNote && <p className="muted small">{retryNote}</p>}
        {!connected && error && info && <p className="muted small">{error}</p>}
      </div>
    </div>
  );
}
