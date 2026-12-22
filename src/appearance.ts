/** The appearance half of the settings window. */
import { customColor, followsSystem, highContrast, onTheme, resetColors, setColor, setTheme, theme, token, type ColorName, type Theme } from "./theme";

const choice = document.getElementById("theme-choice") as HTMLSelectElement;
const reset = document.getElementById("colors-reset") as HTMLButtonElement;
const pickers = [...document.querySelectorAll<HTMLInputElement>("[data-color]")];
const nameOf = (picker: HTMLInputElement) => picker.dataset.color as ColorName;

/** What a colour is while nobody has picked one. */
function usual(name: ColorName): { value: string; note: string } {
  if (name === "peak" || name === "trough") return { value: token("unset"), note: "Same as line" };
  if (name === "average-1") return { value: token("roi-1"), note: "Same as ROI 1" };
  if (name === "average-2") return { value: token("roi-2"), note: "Same as ROI 2" };
  return { value: token(name), note: "" };
}

function show() {
  choice.value = highContrast() ? `${theme()}-high` : followsSystem() ? "system" : theme();
  for (const picker of pickers) {
    const custom = customColor(nameOf(picker));
    const { value, note } = usual(nameOf(picker));
    picker.value = custom ?? value;
    picker.parentElement!.querySelector("small")!.textContent = custom ? "" : note;
  }
  reset.disabled = !pickers.some((p) => customColor(nameOf(p)));
}

choice.onchange = () => {
  const [name, contrast] = choice.value.split("-");
  setTheme(name === "system" ? null : (name as Theme), contrast === "high");
};
for (const picker of pickers) picker.oninput = () => setColor(nameOf(picker), picker.value);
reset.onclick = resetColors;
onTheme(show);
show();
