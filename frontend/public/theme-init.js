// Terapkan tema sebelum React mount untuk mencegah "kilatan" warna salah.
// Dimuat sebagai file terpisah (bukan inline) agar lolos Content-Security-Policy.
(function () {
  try {
    var saved = localStorage.getItem("wa_theme");
    var theme =
      saved === "light" || saved === "dark"
        ? saved
        : window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light";
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  } catch (e) {
    /* abaikan */
  }
})();