// Times the production build in real Chrome.
//   npm run build && npm run bench -- <folder of TIFs> [screenshot.png]
import { chromium } from "playwright-core";
import { preview } from "vite";

const [folder, screenshot] = process.argv.slice(2);
if (!folder) {
  console.error("Usage: npm run bench -- <folder of TIFs> [screenshot.png]");
  process.exit(1);
}

const server = await preview({ preview: { port: 0, host: "127.0.0.1" } });
const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=metal", "--enable-gpu"] });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10_000);
  const problems = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  await page.goto(server.resolvedUrls.local[0]);
  const status = page.locator("#status");
  const settled = async (word) => {
    await page.waitForFunction(
      (w) => { const s = document.querySelector("#status"); return s.className === "error" || s.textContent.startsWith(w); },
      word, { timeout: 120_000 });
    const text = await status.textContent();
    if (!text.startsWith(word)) throw new Error(text);
    console.log(text);
  };

  await page.setInputFiles("#folder", folder);
  await settled("Loaded");
  await page.click("#next");
  await page.click("#align");
  await settled("Aligned");

  // Scrub one frame per refresh; readPixels forces the GPU to finish each draw.
  const scrub = await page.evaluate(async () => {
    const head = document.querySelector(".tl-playhead");
    const gl = document.querySelector("#canvas").getContext("webgl2");
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const times = [];
    for (let i = 0; i < Number(head.getAttribute("aria-valuemax")); i++) {
      head.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      await new Promise((done) => requestAnimationFrame((t) => {
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        times.push(performance.now() - t);
        done();
      }));
    }
    times.sort((a, b) => a - b);
    const at = (q) => times[Math.floor(q * (times.length - 1))].toFixed(1);
    return { median: at(0.5), p95: at(0.95), max: at(1), gpu: info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL) };
  });
  console.log(`Scrub: ${scrub.median} ms median, ${scrub.p95} ms p95, ${scrub.max} ms max per frame (${scrub.gpu})`);
  if (screenshot) await page.screenshot({ path: screenshot });
  if (problems.length) throw new Error(problems.join("\n"));
} finally {
  await browser.close();
  server.httpServer.close();
}
