/* Shared validation/notification UI for WA Manager mockups. */
(function () {
  function ensureUI() {
    if (document.getElementById('appToast')) return;

    const style = document.createElement('style');
    style.textContent = `
      .app-modal { display: none; }
      .app-modal.show { display: flex; }
      #appToastDesc { white-space: pre-line; }
    `;
    document.head.appendChild(style);

    const toast = document.createElement('div');
    toast.id = 'appToast';
    toast.setAttribute('role', 'alert');
    toast.setAttribute('aria-live', 'polite');
    toast.className = 'fixed top-5 right-5 z-[70] hidden w-[min(360px,calc(100vw-2rem))]';
    toast.innerHTML = `
      <div class="flex items-start gap-3 rounded-2xl border border-orange-100 bg-white p-4 shadow-2xl">
        <div id="appToastIcon" class="w-9 h-9 rounded-xl border flex items-center justify-center font-bold flex-shrink-0">i</div>
        <div class="min-w-0 flex-1">
          <p id="appToastTitle" class="text-sm font-bold"></p>
          <p id="appToastDesc" class="text-xs text-muted mt-0.5"></p>
        </div>
        <button type="button" onclick="hideAppToast()" class="text-muted hover:text-ink text-sm leading-none px-1">✕</button>
      </div>`;
    document.body.appendChild(toast);

    const modal = document.createElement('div');
    modal.id = 'appConfirmModal';
    modal.className = 'app-modal fixed inset-0 z-[80] items-center justify-center p-4 bg-black/30 backdrop-blur-[2px]';
    modal.innerHTML = `
      <div class="w-full max-w-md rounded-[28px] border border-orange-100 bg-white shadow-2xl overflow-hidden">
        <div class="px-6 py-5 border-b border-orange-100 bg-[#FFFCFA]">
          <h3 id="appConfirmTitle" class="text-lg font-extrabold">Konfirmasi</h3>
          <p id="appConfirmMessage" class="text-sm text-muted mt-1"></p>
        </div>
        <div class="px-6 py-5 flex justify-end gap-3 bg-white">
          <button type="button" id="appConfirmNo" class="px-5 py-2.5 rounded-xl border border-orange-100 bg-white text-sm font-semibold hover:bg-orange-50">Batal</button>
          <button type="button" id="appConfirmYes" class="px-5 py-2.5 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold shadow-soft">Ya, lanjutkan</button>
        </div>
      </div>`;
    document.body.appendChild(modal);
  }

  ensureUI();

  const styles = {
    success: { icon: '✓', cls: 'bg-emerald-50 text-emerald-700 border-emerald-100', title: 'Berhasil' },
    error: { icon: '!', cls: 'bg-rose-50 text-rose-700 border-rose-100', title: 'Validasi gagal' },
    warning: { icon: '!', cls: 'bg-amber-50 text-amber-700 border-amber-100', title: 'Perhatian' },
    info: { icon: 'i', cls: 'bg-brand-50 text-brand-700 border-orange-100', title: 'Informasi' },
  };

  let appToastTimer;

  window.appAlert = function appAlert(message, type, title) {
    ensureUI();
    const s = styles[type] || styles.info;
    const icon = document.getElementById('appToastIcon');
    icon.className = 'w-9 h-9 rounded-xl border flex items-center justify-center font-bold flex-shrink-0 ' + s.cls;
    icon.textContent = s.icon;
    document.getElementById('appToastTitle').textContent = title || s.title;
    document.getElementById('appToastDesc').textContent = message == null ? '' : message;

    const box = document.getElementById('appToast');
    box.classList.remove('hidden');
    clearTimeout(appToastTimer);
    appToastTimer = setTimeout(window.hideAppToast, 4000);
  };

  window.hideAppToast = function hideAppToast() {
    const box = document.getElementById('appToast');
    if (box) box.classList.add('hidden');
  };

  window.appConfirm = function appConfirm(options) {
    ensureUI();
    const o = typeof options === 'string' ? { message: options } : (options || {});

    return new Promise(function (resolve) {
      const modal = document.getElementById('appConfirmModal');
      const title = document.getElementById('appConfirmTitle');
      const message = document.getElementById('appConfirmMessage');
      const yes = document.getElementById('appConfirmYes');
      const no = document.getElementById('appConfirmNo');

      title.textContent = o.title || 'Konfirmasi';
      message.textContent = o.message || '';
      yes.textContent = o.confirmText || 'Ya, lanjutkan';
      no.textContent = o.cancelText || 'Batal';
      yes.className = 'px-5 py-2.5 rounded-xl text-white text-sm font-semibold shadow-soft ' +
        (o.danger ? 'bg-rose-600 hover:bg-rose-700' : 'bg-brand-500 hover:bg-brand-600');

      function onKey(e) {
        if (e.key === 'Escape') close(false);
      }

      function close(result) {
        modal.classList.remove('show');
        modal.onclick = null;
        yes.onclick = null;
        no.onclick = null;
        document.removeEventListener('keydown', onKey);
        resolve(result);
      }

      yes.onclick = function () { close(true); };
      no.onclick = function () { close(false); };
      modal.onclick = function (e) { if (e.target === modal) close(false); };
      document.addEventListener('keydown', onKey);

      modal.classList.add('show');
      setTimeout(function () { yes.focus(); }, 0);
    });
  };
})();
