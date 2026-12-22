export type Theme = "light" | "dark";

const system = matchMedia("(prefers-color-scheme: dark)");
const chosen = () => localStorage.getItem("theme") as Theme | null;
const listeners: (() => void)[] = [];

export const theme = (): Theme => chosen() ?? (system.matches ? "dark" : "light");
export const onTheme = (f: () => void) => listeners.push(f);

function apply() {
  document.documentElement.dataset.theme = theme();
  listeners.forEach((f) => f());
}

/** Follows the system until someone picks a side. */
export function toggleTheme() {
  localStorage.setItem("theme", theme() === "dark" ? "light" : "dark");
  apply();
}

/** Current value of a colour from the stylesheet, for charts and canvases. */
export const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();

system.addEventListener("change", apply);
apply();
