import { invoke } from "@tauri-apps/api/core";

export interface KdeTheme {
  found: boolean;
  dark: boolean;
  window_bg: string;
  window_alt: string;
  view_bg: string;
  view_alt: string;
  button_bg: string;
  header_bg: string;
  fg: string;
  fg_inactive: string;
  accent: string;
  selection: string;
  selection_fg: string;
  font: string;
  font_pt: number;
  mono: string;
}

/**
 * NiceAI's own palette: a dark "desk" with a slightly lighter sheet on top of it.
 * Everything else (raised surfaces, lines, hover) is derived from these four in app.css.
 */
const NICE = {
  dark: { bg: "#0e0f10", sheet: "#161719", fg: "#ececed", muted: "#9b9ea4" },
  light: { bg: "#e8e9ea", sheet: "#ffffff", fg: "#16171a", muted: "#5f636a" },
};

const UI_FONT = `"Instrument Sans Variable", "Inter Variable", "Noto Sans", system-ui, sans-serif`;
const MONO_FONT = `"JetBrains Mono Variable", "JetBrainsMono Nerd Font", "Hack", "Noto Sans Mono", monospace`;
const DEFAULT_ACCENT = "#e18670";

export async function loadKdeTheme(): Promise<KdeTheme | null> {
  try {
    const t = await invoke<KdeTheme>("kde_theme");
    return t.found ? t : null;
  } catch {
    return null;
  }
}

export function hexToRgb(hex: string) {
  const m = hex.replace("#", "").match(/.{2}/g);
  if (!m) return "225,134,112";
  return m.map((x) => parseInt(x, 16)).join(",");
}

/** Black or white, whichever is easier to read on top of the given color. */
function inkOn(hex: string) {
  const [r, g, b] = hexToRgb(hex)
    .split(",")
    .map((v) => {
      const c = Number(v) / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.3 ? "#151515" : "#ffffff";
}

/** CSS variables for the app root. `theme` = "nice" (own colors + font) or "system" (your KDE colors + font). */
export function themeVars(mode: "dark" | "light", kde: KdeTheme | null, accentSetting: string, fontSize: number, theme: "nice" | "system" = "nice") {
  const useKde = theme === "system" && !!kde && kde.dark === (mode === "dark");
  const p = useKde ? { bg: kde!.window_bg, sheet: kde!.view_bg, fg: kde!.fg, muted: kde!.fg_inactive } : NICE[mode];
  const accent = accentSetting === "system" ? kde?.accent ?? DEFAULT_ACCENT : accentSetting;
  return {
    "--bg": p.bg,
    "--sheet": p.sheet,
    "--fg": p.fg,
    "--muted": p.muted,
    "--accent": accent,
    "--accent-rgb": hexToRgb(accent),
    "--on-accent": inkOn(accent),
    "--font": useKde && kde?.font ? `"${kde.font}", ${UI_FONT}` : UI_FONT,
    "--mono": useKde && kde?.mono ? `"${kde.mono}", ${MONO_FONT}` : MONO_FONT,
    "--fs": `${fontSize}px`,
    // Instrument Sans has a very narrow space (0.2em); see the note in app.css
    "--ws": useKde ? "0" : "0.05em",
  } as Record<string, string>;
}
