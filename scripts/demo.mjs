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

  // Graphs
  const frameNow = async () => Number(await page.locator("#position b").textContent());
  const settle = () => page.waitForTimeout(80);
  const ticks = async (name) => (await page.locator(`#chart-${name} svg > text[text-anchor="middle"]`).allTextContents()).filter((t) => !isNaN(t));
  const plot = async (name) => {
    const svg = page.locator(`#chart-${name} svg`);
    await svg.scrollIntoViewIfNeeded();
    const b = await svg.boundingBox();
    return (x, y) => [b.x + 60 + (b.width - 76) * x, b.y + 30 + (b.height - 72) * y];
  };
  const drag = async (from, to, during) => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 5 });
    await during?.();
    await page.mouse.up();
    await settle();
  };
  await settle();
  const redraws = await page.evaluate(() => new Promise((done) => {
    let n = 0;
    const watch = new MutationObserver((list) => { n += list.length; });
    watch.observe(document.querySelector("#chart-intensity"), { childList: true });
    setTimeout(() => { watch.disconnect(); done(n); }, 300);
  }));
  check(redraws === 0, "graphs are still when nothing changes");
  const unzoomed = await ticks("intensity");
  const frameBefore = await frameNow();
  let at = await plot("intensity");
  await drag(at(0.4, 0.5), at(0.7, 0.5), () => shot("demo-g1-dragging"));
  const zoomed = await ticks("intensity");
  check(zoomed.join() !== unzoomed.join() && (await ticks("traces")).join() === zoomed.join(), `dragging zooms both time graphs, to ${zoomed.join(" ")}`);
  check(await frameNow() === frameBefore, "without changing the frame");
  check((await ticks("period")).includes("24") && await page.isHidden('[data-unzoom="period"]'), "the period graph keeps its own zoom");
  await page.keyboard.down("Shift");
  await drag(at(0.3, 0.5), at(0.7, 0.5));
  await page.keyboard.up("Shift");
  check((await ticks("intensity")).join() !== zoomed.join() && await page.isVisible('[data-unzoom="intensity"]'), "Shift and drag moves along");
  await page.mouse.dblclick(...at(0.5, 0.5));
  await settle();
  check((await ticks("intensity")).join() === unzoomed.join() && await page.isHidden('[data-unzoom="traces"]'), "double-click shows everything");
  await page.mouse.move(...at(0.5, 0.5));
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -300);
  await page.keyboard.up("Control");
  await settle();
  check((await ticks("intensity")).join() !== unzoomed.join(), "Ctrl and scroll zooms");
  await page.click('[data-unzoom="intensity"]');
  await page.focus("#chart-intensity");
  await page.keyboard.press("+");
  check((await ticks("intensity")).join() !== unzoomed.join(), "+ zooms a focused graph");
  await page.keyboard.press("0");
  check((await ticks("intensity")).join() === unzoomed.join(), "and 0 shows everything");

  await page.mouse.click(...at(0.2, 0.5));
  await settle();
  const clicked = await frameNow();
  await drag(at(0.2, 0.5), at(0.6, 0.5));
  check(Math.abs(clicked - 30) < 3 && Math.abs(await frameNow() - 87) < 3 && (await ticks("intensity")).join() === unzoomed.join(), `dragging the marker goes from frame ${clicked} to ${await frameNow()}`);

  const drawnLines = () => page.locator('#chart-intensity path[stroke-width="2"]').count();
  await page.locator("#chart-intensity .press").first().click();
  check(await drawnLines() === 1, "the legend hides a line");
  await page.keyboard.press("Enter");
  check(await drawnLines() === 2, "and shows it again from the keyboard");

  const marker = page.locator('#chart-intensity path[d$="z"]');
  const spot = await marker.nth(1).boundingBox();
  await page.mouse.move(spot.x + spot.width / 2, spot.y + spot.height / 2);
  const said = await page.locator("#chart-intensity .tip").innerText();
  check(/ROI 1 peak, 2\d\.\d h after the last/.test(said), said.split("\n").at(-1));
  check(await page.locator("#chart-traces .cross").getAttribute("visibility") === "visible", "the crosshair shows on the other graph too");
  await shot("demo-g2-peak");

  at = await plot("traces");
  let name = "";
  for (let y = 0.05; y < 1 && !name; y += 0.02) {
    await page.mouse.move(...at(0.33, y));
    name = (await page.locator("#chart-traces .tip").innerText()).match(/Neuron \d+/)?.[0] ?? "";
    if (name) await page.mouse.click(...at(0.33, y));
  }
  await settle();
  check(name && (await page.locator("#picked").textContent()).startsWith(name), `clicking a line picks out ${name}`);
  await shot("demo-g3-neuron");
  await page.keyboard.press("Escape");
  check(await page.isHidden("#picked"), "Escape lets it go");

  // The hand turns with the frame, and meets a wedge on the frame its neurons peak.
  const angle = async () => Number((await page.locator("#chart-rose .hand").getAttribute("transform")).match(/rotate\(([\d.]+)/)[1]);
  const faint = async () => (await page.locator("#chart-rose .hand").getAttribute("opacity")) !== "1";
  const peaks = await page.evaluate(() => document.querySelector("#cycles-body td:nth-child(2)").textContent);
  const cycleFrames = parseFloat(peaks) * 2;
  at = await plot("intensity");
  await page.mouse.click(...at(14 / 71.5, 0.02));
  await settle();
  const [angle1, frame1] = [await angle(), await frameNow()];
  check(!(await faint()), `the hand is at ${angle1}° on frame ${frame1}`);
  const seen = [];
  await drag(at((frame1 - 1) / 143, 0.5), at((frame1 + 9) / 143, 0.5), async () => seen.push(await angle()));
  const turned = ((await angle()) - angle1 + 360) % 360;
  check(Math.abs(turned - ((await frameNow() - frame1) / cycleFrames) * 360) < 0.1 && turned > 0 && seen[0] !== angle1, `dragging the marker turns it ${turned.toFixed(1)}°`);
  await page.locator("#timeline").click({ position: { x: 600, y: 40 } });
  await settle();
  check(await faint(), `it follows the timeline too, faint outside the cycle (frame ${await frameNow()})`);
  await page.locator("#cycles-body button").nth(1).click();
  check(!(await faint()), "and is bold in the cycle that has the frame");
  await shot("demo-g6-hand");
  await page.locator("#cycles-body button").nth(0).click();

  const wedge = page.locator("#chart-rose .press").nth(3);
  const inWedge = Number((await wedge.getAttribute("aria-label")).match(/: (\d+)/)[1]);
  await wedge.click();
  check(await page.locator("#cells .grouped").count() === inWedge, `a wedge picks out its ${inWedge} neurons`);
  await page.click('#layout [value="split"]');
  await settle();
  await shot("demo-g4-wedge");
  await page.locator("#chart-rose").scrollIntoViewIfNeeded();
  await shot("demo-g5-rose");
  await page.click('#layout [value="graphs"]');
  await page.locator("#chart-rose .press").nth(3).click();
  check(await page.locator("#cells .grouped").count() === 0, "and lets them go");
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
  // The dial, whose wedges must move with the start time
  const wedges = async () => (await page.locator("#chart-rose .press").evaluateAll((all) => all.map((w) => w.getAttribute("aria-label"))));
  const table = () => page.locator("#cycles-body").innerText();
  const startAt = async (time) => {
    await page.click("#settings-open");
    await page.fill("#d-start", time);
    await page.click("#settings .primary");
    await settle();
  };
  // The angle of a drawn wedge, from the middle of its outer arc
  const drawnAt = () => page.locator("#chart-rose .press").first().evaluate((w) => {
    const [, x1, y1, x2, y2] = w.getAttribute("d").match(/L([\d.]+) ([\d.]+)A\S+ \S+ 0 0 1 ([\d.]+) ([\d.]+)/).map(Number);
    const c = w.ownerSVGElement.width.baseVal.value / 2;
    return ((Math.atan2((x1 + x2) / 2 - c, c - (y1 + y2) / 2) * 180) / Math.PI + 360) % 360;
  });
  await startAt("");
  const [plainWedges, plainTable] = [await wedges(), await table()];
  check(/ at 0\.0 h$/.test(plainWedges[0]), "without a start time the dial starts at the first peak");
  await startAt("18:30");
  const evening = [await wedges(), await drawnAt()];
  const clock = evening[0][0].match(/ at (\d\d):(\d\d)$/);
  check(clock && Math.abs(evening[1] - ((+clock[1] * 60 + +clock[2]) / 1440) * 360) < 0.5, `with one, the first peak is drawn at ${clock?.[0].slice(4)}, ${evening[1].toFixed(1)}°`);
  await shot("demo-c1-1830");
  await startAt("21:30");
  check(Math.abs(((await drawnAt()) - evening[1] + 360) % 360 - 45) < 0.5, "starting 3 hours later turns the peaks by 3 hours");
  await shot("demo-c2-2130");
  const handAngle = Number((await page.locator("#chart-rose .hand").getAttribute("transform")).match(/rotate\(([\d.]+)/)[1]);
  const [hh, mm] = (await page.locator("#position span").textContent()).split(" ").at(-1).split(":").map(Number);
  check(Math.abs(handAngle - ((hh * 60 + mm) / 1440) * 360) < 0.5, `the hand reads ${hh}:${String(mm).padStart(2, "0")}, like the timeline`);
  check(await table() === plainTable, "the statistics don't depend on the start time");
  await startAt("18:30");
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
