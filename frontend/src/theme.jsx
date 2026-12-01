import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

const THEME_KEY = "wa_theme";
const ThemeContext = createContext(null);

const prefersDark = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-color-scheme: dark)").matches;

const readSavedTheme = () => {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    /* localStorage tidak tersedia */
  }
  return null;
};

export function ThemeProvider({ children }) {
  // null = belum ada pilihan manual -> ikut preferensi sistem.
  const [saved, setSaved] = useState(readSavedTheme);
  const [systemDark, setSystemDark] = useState(prefersDark);

  // Ikuti perubahan tema sistem selama pengguna belum memilih manual.
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq?.addEventListener) return;
    const onChange = (e) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const theme = saved || (systemDark ? "dark" : "light");

  // Terapkan ke <html data-theme> agar seluruh CSS (dashboard + situs publik) ikut.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    // Warna bilah browser (Android/iOS) menyesuaikan tema.
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme === "dark" ? "#121a15" : "#f8faf7");
  }, [theme]);

  const setTheme = useCallback((next) => {
    setSaved(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      /* abaikan */
    }
  }, []);

  const toggle = useCallback(() => setTheme(theme === "dark" ? "light" : "dark"), [theme, setTheme]);

  const value = useMemo(() => ({ theme, setTheme, toggle }), [theme, setTheme, toggle]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export const useTheme = () => useContext(ThemeContext);