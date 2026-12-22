// Takes the README screenshots from the synthetic demo, in light and dark.
//   npm run build && npm run screenshots
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { preview } from "vite";

mkdirSync("docs", { recursive: true });
const server = await preview({ preview: { port: 0, host: "127.0.0.1" } });
const browser = await chromium.launch({ channel: "chrome" });

async function take(colorScheme) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, colorScheme });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const settled = (word) => page.waitForFunction((w) => document.querySelector("#status").textContent.startsWith(w), word);
  const shot = async (name) => {
    await page.mouse.move(700, 24);
    await page.addStyleTag({ content: "#status { display: none !important; }" });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `docs/${name}-${colorScheme}.jpg`, type: "jpeg", quality: 88 });
  };
  await page.goto(server.resolvedUrls.local[0]);
  await page.click("#welcome-demo");
  await settled("Made");
  const handle = await page.locator(".tl-handle.start").boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + 130, handle.y + handle.height / 2, { steps: 4 });
  await page.mouse.up();
  await shot("frames");
  await page.click("#trim-reset");
  await page.click("#next");
  await page.click("#align");
  await settled("Aligned");
  await page.click("#next");
  await page.click("#next");
  await page.click("#detect");
  await settled("Detected");
  const chart = await page.locator("#chart-intensity svg").boundingBox();
  await page.mouse.click(chart.x + chart.width * 0.55, chart.y + chart.height / 2);
  const cell = await page.locator("#cells circle").nth(60).boundingBox();
  await page.mouse.click(cell.x + cell.width / 2, cell.y + cell.height / 2);
  await shot("split");
  await page.click('#layout button:has-text("Graphs")');
  await shot("graphs");
}
try {
  await Promise.all(["light", "dark"].map(take));
} finally {
  await browser.close();
  server.httpServer.close();
}
