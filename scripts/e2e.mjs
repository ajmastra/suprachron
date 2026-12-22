// Walks through the whole app in real Chrome.
//   npm run build && npm run e2e -- <folder of TIFs> [folder for screenshots]
import { copyFileSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { preview } from "vite";

const [folder, shots] = process.argv.slice(2);
if (!folder) {
  console.error("Usage: npm run e2e -- <folder of TIFs> [folder for screenshots]");
  process.exit(1);
}
const temp = mkdtempSync(join(tmpdir(), "suprachron-"));
const server = await preview({ preview: { port: 0, host: "127.0.0.1" } });
const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=metal", "--enable-gpu"] });
const check = (ok, what) => {
  if (!ok) throw new Error(`FAILED: ${what}`);
  console.log(`ok  ${what}`);
};
const problems = [];
const url = server.resolvedUrls.local[0];

/** Opens the app in its own profile, with helpers. */
async function visit(colorScheme) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  await page.goto(url);
  const text = (s) => page.locator(s).textContent();
  return {
    page, text,
    settled: async (word) => {
      await page.waitForFunction((w) => {
        const s = document.querySelector("#status");
        return s.className === "error" || s.textContent.startsWith(w);
      }, word, { timeout: 60_000 });
      check((await text("#status")).startsWith(word), await text("#status"));
    },
    shot: (name) => shots && page.screenshot({ path: join(shots, `${name}.png`) }),
    save: async (action) => {
      const [d] = await Promise.all([page.waitForEvent("download"), action()]);
      const path = join(temp, d.suggestedFilename());
      await d.saveAs(path);
      return path;
    },
    pressed: (s) => page.getAttribute(s, "aria-pressed").then((v) => v === "true"),
    /** Screen position of a point given as fractions of the image. */
    at: (fx, fy) => page.evaluate(([x, y]) => {
      const o = document.querySelector("#overlay");
      const { width, height } = o.viewBox.baseVal;
      const p = new DOMPoint(x * width, y * height).matrixTransform(o.getScreenCTM());
      return [p.x, p.y];
    }, [fx, fy]),
  };
}

try {
  const a = await visit("light");
  const { page, text, settled, shot, save, pressed, at } = a;
  const clicks = async (points) => { for (const p of [...points, points[0]]) await page.mouse.click(...(await at(...p))); };
  const drag = async (from, dx, dy = 0) => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(from[0] + dx, from[1] + dy, { steps: 4 });
    await page.mouse.up();
  };
  const middle = async (s) => {
    const b = await page.locator(s).boundingBox();
    return [b.x + b.width / 2, b.y + b.height / 2];
  };
  const opened = (i) => page.locator(".step").nth(i).evaluate((n) => n.classList.contains("open"));

  console.log("-- Guided steps");
  await shot("1-welcome");
  check(await page.isChecked("#guided"), "the guide is on by default");
  await page.setInputFiles("#folder", folder);
  await settled("Loaded");
  const total = Number(await page.getAttribute(".tl-playhead", "aria-valuemax"));
  check(await opened(1) && !(await opened(2)), "moves on to choosing frames");
  check(await page.locator(".step h2 button").nth(4).isDisabled(), "later steps are locked");

  const handle = await middle(".tl-handle.start");
  await page.mouse.move(...handle);
  await page.mouse.down();
  await page.mouse.move(handle[0] + 60, handle[1], { steps: 4 });
  check(Number(await text("#position b")) > 1, "dragging the start handle previews that frame");
  await shot("2-trim");
  await page.mouse.up();
  const first = Number(await page.inputValue("#from"));
  check(first > 1 && (await page.getAttribute(".tl-handle.start", "data-frame")) === String(first), `timeline shows the start at frame ${first}`);
  await page.focus(".tl-handle.stop");
  await page.keyboard.press("ArrowLeft");
  check(await page.inputValue("#to") === String(total - 1), "arrow keys move the stop handle");
  await page.click("#trim-reset");
  await page.click("#next");
  check(await text("#next") === "Skip", "alignment can be skipped");
  await page.click("#align");
  await settled("Aligned");
  await page.click("#next");
  check(await page.isVisible("#hint") && await page.isDisabled("#next"), "starts drawing ROI 1 straight away");
  await clicks([[0.43, 0.43], [0.5, 0.45], [0.53, 0.58], [0.49, 0.7], [0.41, 0.66]]);
  await page.click("#draw-1");
  await page.mouse.click(...(await at(0.6, 0.45)));
  await page.keyboard.press("Escape");
  check(await page.isHidden("#clear-1"), "Escape cancels drawing");
  await page.keyboard.press("2");
  await clicks([[0.59, 0.42], [0.66, 0.45], [0.7, 0.6], [0.65, 0.65], [0.58, 0.53]]);
  await page.click("#next");
  await page.click("#detect");
  await settled("Detected");
  check(await pressed('#layout [value="split"]'), "detecting shows image and graphs together");

  console.log("-- Linked views");
  await shot("3-split-light");
  const count = () => page.locator("#cells circle").count();
  const found = await count();
  const chart = await page.locator("#chart-intensity svg").boundingBox();
  await page.mouse.click(chart.x + chart.width / 2, chart.y + chart.height / 2);
  await page.waitForTimeout(60);
  const middleFrame = Number(await text("#position b"));
  check(Math.abs(middleFrame - total / 2) < total * 0.12, `clicking a graph goes to frame ${middleFrame}`);
  const marker = () => page.getAttribute("#chart-intensity .now", "x1").then(Number);
  const before = await marker();
  await page.keyboard.press("Shift+ArrowRight");
  await page.waitForTimeout(60);
  check(await marker() > before, "the graph marker follows the frame");
  const cell = await page.locator("#cells circle").nth(5).evaluate((n) => [n.cx.baseVal.value, n.cy.baseVal.value]);
  await page.mouse.click(...(await at(cell[0] / 1344, cell[1] / 1024)));
  check((await text("#picked")).includes(`x ${cell[0]}, y ${cell[1]}`), await text("#picked"));
  check((await text("#chart-traces")).includes("Neuron "), "its trace is picked out in the graph");
  const oldPath = await page.locator('#chart-intensity path[stroke-width="2"]').first().getAttribute("d");
  await drag(await at(0.425, 0.6), 25, 5);
  await page.waitForFunction((d) => document.querySelector('#chart-intensity path[stroke-width="2"]').getAttribute("d") !== d, oldPath);
  check(true, "moving an ROI updates the graphs by itself");
  const divider = await middle("#divider");
  const wide = (await page.locator("#stage").boundingBox()).width;
  await drag(divider, 150);
  check((await page.locator("#stage").boundingBox()).width > wide + 100, "the divider resizes both sides");
  await drag(await middle("#divider"), -150);
  await page.click("#zoom-in");
  await page.click("#zoom-in");
  const zoomed = await text("#zoom");
  await page.keyboard.press("h");
  const box = await page.locator("#view").boundingBox();
  await drag(await at(0.5, 0.5), 40, 30);
  check(Math.abs((await page.locator("#view").boundingBox()).x - box.x - 40) < 3, `zooms (${zoomed}) and moves the image`);
  await page.keyboard.press("0");
  await page.keyboard.press("v");

  console.log("-- Graphs");
  await page.click('#layout [value="graphs"]');
  await shot("4-graphs-light");
  check(await page.locator(".chart svg:visible").count() === 3, "all graphs together");
  await page.click('[data-focus="period"]');
  const tall = (await page.locator("#chart-period svg").boundingBox()).height;
  check(tall > 450 && await page.locator("#charts > section:visible").count() === 1, `one graph fills the pane (${tall} px tall)`);
  for (const v of ["intensity", "traces", "timing"]) {
    await page.click(`#graph-view [value="${v}"]`);
    check(await page.locator("#charts > section:visible").count() === 1, `${v} on its own`);
    if (v !== "intensity") await shot(`5-${v}`);
  }
  await page.click('#graph-view [value="all"]');
  const exportOf = (chart, kind) => save(async () => {
    await page.click(`[data-chart="${chart}"] .menu summary`);
    await page.click(kind);
  });
  const rows = async (chart, name) => readFileSync(await exportOf(chart, `[data-csv="${name}"]`), "utf8").trim().split("\n");
  const intensity = await rows("intensity", "intensity");
  check(intensity[0] === "Time_Minutes,ROI 1_Mean_Intensity,ROI 2_Mean_Intensity" && intensity.length === total + 1, "brightness CSV is complete");
  for (const [c, name] of [["traces", "traces"], ["traces", "marks"], ["traces", "neurons"], ["period", "period"]]) {
    const r = await rows(c, name);
    check(r.length > 1 && !/NaN|undefined|Infinity/.test(r.join()), `${name} CSV: ${r.length - 1} rows`);
  }
  check(readFileSync(await exportOf("period", '[data-png="period"]')).length > 5000, "graph image saved");
  check(await page.locator("input:invalid").count() === 0, "default settings are all valid");

  console.log("-- Saving and sharing");
  await page.click('#layout [value="split"]');
  await page.click("#next");
  await page.fill("#d-name", "SCN slice 4");
  await page.fill("#d-researcher", "R. Vance");
  await page.fill("#d-notes", "Second <b>slice</b>");
  check((await text("#doc-state")) === "Edited", "title shows unsaved changes");
  const cellsNow = await count();
  const file = await save(() => page.click("#export"));
  check(file.endsWith("SCN slice 4.suprachron"), `exported ${Math.round(readFileSync(file).length / 1024)} KB file`);
  await page.click("#save-details");
  await settled("Saved");
  check((await text("#doc-state")) === "Saved", "saved to the library");
  await page.click("#theme");
  await shot("6-split-dark");
  await page.reload();
  check(await page.evaluate(() => document.documentElement.dataset.theme) === "dark", "theme is remembered");
  await page.waitForSelector("#recent-list .open");
  await shot("7-welcome-dark");
  await page.click("#recent-list .open");
  await settled("Opened");
  check(await count() === cellsNow && await page.locator(".chart svg:visible").count() === 3, "results open without the images");
  check(await page.isVisible("#missing") && await page.isVisible("#preview"), "with a preview, and an offer to open the images");
  await shot("8-reopened");
  await page.setInputFiles("#folder", folder);
  await settled("Images opened");
  check(await page.isVisible("#canvas") && await page.isVisible("#aligned-info") === false && await count() === cellsNow, "images rejoin the same results");
  check((await text("#doc-state")) === "Saved", "and nothing counts as changed");

  console.log("-- Someone else's computer");
  const b = await visit("dark");
  // Under the old extension, which must keep working
  const renamed = file.replace(/suprachron$/, "neurolight");
  copyFileSync(file, renamed);
  await b.page.setInputFiles("#file", renamed);
  await b.settled("Opened");
  check(await b.page.inputValue("#d-researcher") === "R. Vance" && await b.page.inputValue("#d-notes") === "Second <b>slice</b>", "details arrive intact");
  check(await b.page.locator("#cells circle").count() === cellsNow, "so do the results");
  await b.page.setInputFiles("#files", [{ name: "x.tif", mimeType: "image/tiff", buffer: Buffer.from("nope") }]);
  await b.page.waitForSelector("#status.error");
  check((await b.text("#status")).startsWith("x.tif: Not a TIFF") && await b.page.locator("#cells circle").count() === cellsNow, "a bad image is reported and loses nothing");
  await b.page.click("#library-open");
  check(await b.page.isVisible("#library-empty"), "their library is untouched until they save");
  await b.page.click("#library-close");

  console.log("-- Without the guide");
  await b.page.click(".switch");
  check(await b.page.locator(".step.open").count() === 5 && await b.page.isHidden("#next"), "all controls open at once");
  await b.shot("9-free");
  await b.page.setViewportSize({ width: 420, height: 800 });
  await b.page.waitForTimeout(150);
  check(await b.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "fits a narrow window");
  await b.shot("10-narrow");
  await b.page.setViewportSize({ width: 1440, height: 900 });

  console.log("-- Not losing work");
  const two = readdirSync(folder).filter((f) => /\.tiff?$/i.test(f)).sort().slice(0, 2).map((f) => join(folder, f));
  const answer = (label) => b.page.locator(".ask button", { hasText: label }).click();
  await b.page.setInputFiles("#files", two);
  await b.page.waitForSelector(".ask");
  check((await b.text(".ask h2")) === "These are different images", "notices images from another recording");
  await answer("Cancel");
  await b.settled("Images not opened");
  check(await b.page.locator("#cells circle").count() === cellsNow, "cancelling keeps the experiment");
  await b.page.setInputFiles("#files", two);
  await answer("Start a new");
  await b.page.waitForSelector(".ask h2:has-text('Save changes')");
  await answer(/^Save$/);
  await b.settled("Loaded 2");
  check(await b.page.locator("#cells circle").count() === 0 && (await b.text("#doc-name")) === "Untitled experiment", "starts fresh after saving");
  await b.page.click("#library-open");
  check(await b.page.locator("#library-list li").count() === 1, "the earlier experiment is in the library");
  await b.shot("11-library");
  await b.page.click("#library-list button:has-text('Delete')");
  await answer("Delete");
  await b.page.waitForSelector("#library-empty");
  check(true, "and can be deleted");
  if (problems.length) throw new Error(problems.join("\n"));
} catch (e) {
  if (shots) for (const [i, c] of browser.contexts().entries()) await c.pages()[0].screenshot({ path: join(shots, `failed-${i}.png`) });
  throw e;
} finally {
  await browser.close();
  server.httpServer.close();
}
