// Runs the synthetic demo from start to finish in real Chrome.
//   npm run build && npm run demo                 checks the local build, in a subfolder like GitHub Pages
//   npm run demo -- <web address> [screenshots]   checks a published copy
import { join } from "node:path";
import { chromium } from "playwright-core";
import { preview } from "vite";

const [address, shots] = process.argv.slice(2);
const local = !address || address === "local";
const server = local && await preview({ base: "/suprachron/", preview: { port: 0, host: "127.0.0.1" } });
const browser = await chromium.launch({ channel: "chrome", args: process.platform === "darwin" ? ["--use-angle=metal", "--enable-gpu"] : ["--enable-unsafe-swiftshader"] });
const check = (ok, what) => {
  if (!ok) throw new Error(`FAILED: ${what}`);
  console.log(`ok  ${what}`);
};
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15_000);
  const problems = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  const shot = (name) => shots && page.screenshot({ path: join(shots, `${name}.png`) });
  const settled = async (word) => {
    await page.waitForFunction((w) => {
      const s = document.querySelector("#status");
      return s.className === "error" || s.textContent.startsWith(w);
    }, word, { timeout: 60_000 });
    const text = await page.locator("#status").textContent();
    check(text.startsWith(word), text);
  };
  await page.goto(local ? server.resolvedUrls.local[0] : address);
  await shot("demo-1-welcome");
  await page.click("#welcome-demo");
  await settled("Made");
  await shot("demo-2-frames");
  await page.click("#next");
  await page.click("#align");
  await settled("Aligned");
  const summary = () => page.locator(".step").nth(2).locator("small").textContent();
  check(await summary() === "Aligned to frame 1", "aligns to the first frame by default");
  await page.fill("#reference", "9999");
  await page.press("#reference", "Tab");
  check(await page.inputValue("#reference") === "1", "a reference that isn't in use is refused");
  await page.focus(".tl-playhead");
  for (let i = 0; i < 2; i++) await page.keyboard.press("Shift+ArrowRight");
  await page.click("#reference-here");
  check(await page.inputValue("#reference") === "21", "the current frame can be the reference");
  await page.click("#align");
  await settled("Aligned");
  check(await summary() === "Aligned to frame 21", "aligns to the chosen frame");
  await page.waitForTimeout(60);
  const still = (await page.locator("#shift").textContent()).match(/-?[\d.]+/g).map(Number);
  check(still.length === 2 && still.every((v) => Math.abs(v) < 0.01), "the reference itself stays put");
  await shot("demo-2-aligned");
  await page.click("#next");
  check(await page.isEnabled("#next"), "regions are already drawn");
  await page.click("#next");
  await page.click("#detect");
  await settled("Detected");
  const good = await page.locator(".step").nth(4).locator("h2").textContent();
  check(Number(good.match(/(\d+) good/)?.[1]) > 100, good.trim());
  await shot("demo-3-split");
  await page.click('#layout button:has-text("Graphs")');
  const results = await page.locator("body").innerText();
  const periods = [...results.matchAll(/ROI \d: ([\d.]+) h/g)].map((m) => Number(m[1]));
  check(periods.length === 2 && periods.every((p) => Math.abs(p - 24.3) < 1.5), `periods ${periods.join(" and ")} h (made with 24.3 h)`);
  check(await page.locator("text=Cycle 1").count() > 0, "has peak timing");
  const setInterval = async (minutes) => {
    await page.click("#settings-open");
    await page.fill("#interval", minutes);
    if (minutes === "15") await shot("demo-5-settings");
    await page.press("#interval", "Enter");
    check(await page.isHidden("#settings"), "Enter closes the settings");
  };
  const period = async () => Number((await page.locator("#graphs").innerText()).match(/ROI 1: ([\d.]+) h/)[1]);
  await page.click("#settings-open");
  check(await page.inputValue("#interval") === "30", "frames are 30 minutes apart by default");
  await page.click("#settings .primary");
  await setInterval("15");
  check(Math.abs(await period() - periods[0] / 2) < 0.2, `halving the time between frames halves the period, to ${await period()} h`);
  await setInterval("0");
  check(await page.inputValue("#interval") === "15", "zero minutes is refused");

  const color = (name, value) => page.locator(`[data-color="${name}"]`).fill(value);
  const inCharts = (attribute, value) => page.locator(`#chart-traces [${attribute}="${value}"]`).count();
  await page.click("#settings-open");
  await page.fill("#d-start", "18:30");
  await color("roi-1", "#aa00aa");
  await color("peak", "#ee3377");
  check(await inCharts("stroke", "#aa00aa") > 0 && await inCharts("fill", "#ee3377") > 0, "ROI and peak colors reach the graphs");
  check(await inCharts("fill", "#aa00aa") > 0, "troughs still match their line");
  await color("average-1", "#008800");
  check(await inCharts("stroke", "#008800") > 0 && await page.locator('#chart-intensity [stroke="#aa00aa"]').count() > 0, "the average line has a color of its own");
  check(await page.locator('#overlay polygon[stroke="#aa00aa"]').count() === 1 && await page.locator('#cells [stroke="#aa00aa"]').count() > 0, "the outline and neurons match the ROI");
  await shot("demo-6-colors");
  await page.selectOption("#theme-choice", "dark-high");
  await shot("demo-7-contrast-settings");
  await page.click("#settings .primary");
  check(/^\d+\.\d h \d\d:\d\d$/.test(await page.locator("#position span").textContent()), "the clock time is shown");
  await page.click('#layout [value="split"]');
  await shot("demo-8-contrast");
  await shot("demo-4-graphs");
  await page.click("#save");
  await settled("Saved");
  await page.reload();
  await page.locator("#recent-list button").first().click();
  await settled("Opened");
  await page.click("#missing-open");
  await settled("Images opened");
  check((await page.locator("#doc-state").textContent()) === "Saved", "a saved demo gets its images back");
  check(await page.inputValue("#reference") === "21" && await summary() === "Aligned to frame 21", "and keeps its reference frame");
  check(await page.inputValue("#interval") === "15", "and its time between frames");
  check(await page.inputValue("#d-start") === "18:30", "and its start time");
  check(await page.evaluate(() => document.documentElement.dataset.contrast) === "high", "high contrast is remembered");
  check(await page.locator('#overlay polygon[stroke="#aa00aa"]').count() === 1, "so are colors");
  await page.click("#settings-open");
  await page.click("#colors-reset");
  await page.selectOption("#theme-choice", "light");
  check(await page.locator('#overlay polygon[stroke="#aa00aa"]').count() === 0 && await page.isDisabled("#colors-reset"), "colors can be reset");
  await shot("demo-9-reset");
  if (problems.length) throw new Error(problems.join("\n"));
} finally {
  await browser.close();
  if (server) server.httpServer.close();
}
