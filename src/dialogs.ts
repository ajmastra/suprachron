/** Asks a question and resolves to the chosen button's value, or null if dismissed. */
export function ask<T extends string>(title: string, message: string, buttons: { value: T; label: string; main?: boolean }[]) {
  return new Promise<T | null>((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "ask";
    const heading = document.createElement("h2");
    heading.textContent = title;
    const text = document.createElement("p");
    text.textContent = message;
    const row = document.createElement("div");
    row.className = "buttons";
    let answer: T | null = null;
    for (const b of buttons) {
      const button = document.createElement("button");
      button.textContent = b.label;
      if (b.main) {
        button.className = "primary";
        button.autofocus = true;
      }
      button.onclick = () => {
        answer = b.value;
        dialog.close();
      };
      row.append(button);
    }
    dialog.append(heading, text, row);
    dialog.onclose = () => {
      dialog.remove();
      resolve(answer);
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}
