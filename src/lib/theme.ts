import { getCurrentWindow } from "@tauri-apps/api/window";
import { create } from "zustand";

/** What the user picked: one of the two looks, or whatever Windows uses. */
export type ThemeChoice = "dark" | "light" | "system";
export type Theme = "dark" | "light";

export const THEME_KEY = "flurry.theme";
export const THEME_LABELS: Record<ThemeChoice, string> = { dark: "深色", light: "淺色", system: "跟隨系統" };

export function readChoice(saved: string | null): ThemeChoice {
  return saved === "light" || saved === "system" ? saved : "dark";
}

export function resolveTheme(choice: ThemeChoice, systemDark: boolean): Theme {
  return choice === "system" ? (systemDark ? "dark" : "light") : choice;
}

const system = window.matchMedia("(prefers-color-scheme: dark)");

function saved(): ThemeChoice {
  try {
    return readChoice(localStorage.getItem(THEME_KEY));
  } catch {
    return "dark";
  }
}

interface ThemeState {
  choice: ThemeChoice;
  theme: Theme;
  choose(choice: ThemeChoice): void;
}

function show(choice: ThemeChoice, theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  // The title bar follows; with "system" it is left to Windows.
  getCurrentWindow()
    .setTheme(choice === "system" ? null : theme)
    .catch(() => {});
}

export const useTheme = create<ThemeState>((set) => {
  const choice = saved();
  const theme = resolveTheme(choice, system.matches);
  show(choice, theme);
  return {
    choice,
    theme,
    choose(next) {
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {
        // Not kept: it still applies until Flurry is closed.
      }
      const resolved = resolveTheme(next, system.matches);
      show(next, resolved);
      set({ choice: next, theme: resolved });
    },
  };
});

system.addEventListener("change", () => {
  const { choice } = useTheme.getState();
  if (choice !== "system") return;
  const theme = resolveTheme(choice, system.matches);
  show(choice, theme);
  useTheme.setState({ theme });
});
