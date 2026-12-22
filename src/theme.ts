/** How the app looks: theme and colours. These belong to the browser, not to an experiment. */
export type Theme = "light" | "dark";
const COLORS = ["roi-1", "roi-2", "average-1", "average-2", "peak", "trough"] as const;
export type ColorName = (typeof COLORS)[number];

const system = matchMedia("(prefers-color-scheme: dark)");
const root = document.documentElement;
const listeners: (() => void)[] = [];

const chosen = () => localStorage.getItem("theme") as Theme | null;
export const theme = (): Theme => chosen() ?? (system.matches ? "dark" : "light");
export const highContrast = () => localStorage.getItem("contrast") === "high";
export const onTheme = (f: () => void) => listeners.push(f);

const colors: Partial<Record<ColorName, string>> = {};
try {
  const saved = JSON.parse(localStorage.getItem("colors") ?? "{}");
  for (const name of COLORS) if (/^#[\da-f]{6}$/i.test(saved?.[name])) colors[name] = saved[name];
} catch {
  // Unreadable, so keep the usual colours.
}

/** A colour someone has picked, if they have. */
export const customColor = (name: ColorName): string | undefined => colors[name];

export function setColor(name: ColorName, value: string) {
  colors[name] = value;
  localStorage.setItem("colors", JSON.stringify(colors));
  apply();
}

export function resetColors() {
  for (const name of COLORS) delete colors[name];
  localStorage.removeItem("colors");
  apply();
}

function apply() {
  root.dataset.theme = theme();
  root.dataset.contrast = highContrast() ? "high" : "normal";
  // Everything that shows a region takes its colour from these.
  for (const name of ["roi-1", "roi-2"] as const) {
    if (colors[name]) root.style.setProperty(`--${name}`, colors[name]);
    else root.style.removeProperty(`--${name}`);
  }
  listeners.forEach((f) => f());
}

/** null follows the system. */
export function setTheme(next: Theme | null, high: boolean) {
  if (next) localStorage.setItem("theme", next);
  else localStorage.removeItem("theme");
  if (high) localStorage.setItem("contrast", "high");
  else localStorage.removeItem("contrast");
  apply();
}

export const followsSystem = () => chosen() === null;

/** Follows the system until someone picks a side. */
export const toggleTheme = () => setTheme(theme() === "dark" ? "light" : "dark", highContrast());

/** Current value of a colour from the stylesheet, for charts and canvases. */
export const token = (name: string) => getComputedStyle(root).getPropertyValue(`--${name}`).trim();

system.addEventListener("change", apply);
apply();
