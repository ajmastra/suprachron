# Suprachron

[![CI/CD](https://github.com/ajmastra/suprachron/actions/workflows/pages.yml/badge.svg?branch=main)](https://github.com/ajmastra/suprachron/actions/workflows/pages.yml)
[![Live demo](https://img.shields.io/badge/demo-live-087f5b)](https://suprachron.ajmastrangelo.dev/)
[![MIT License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white)
![WebAssembly](https://img.shields.io/badge/WebAssembly-654ff0?logo=webassembly&logoColor=white)

Finds neurons in stacks of 200+ TIF microscopy images and analyzes their daily rhythms, in the browser. Files
are processed on your computer and never uploaded. It is based on
[NeuroLight Workbench](https://github.com/Neuro-Light/neurolight-workbench), a desktop capstone project by
team NeuroNauts, sponsored by Dr. Allen (OHSU) and Dr. Doerry (NAU).

**[Open the app](https://suprachron.ajmastrangelo.dev/)** and choose "Try a demo" if you have no images. The demo is a synthetic recording,
not lab data.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/split-dark.jpg">
  <img src="docs/split-light.jpg" alt="The image with two outlined regions and detected neurons, beside graphs of their daily rhythm">
</picture>

A six-step guide leads through opening images, choosing frames, aligning, drawing one or two regions, detecting
neurons and saving. Turn the guide off to use every control at once.

Images and graphs can be shown together or alone, and any graph can fill the window. They are linked: clicking a
graph goes to that frame, and clicking a neuron picks out its trace. Results update as regions and settings change.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/graphs-dark.jpg">
  <img src="docs/graphs-light.jpg" alt="Four graphs: region brightness, neuron traces, period and peak timing">
</picture>

The timeline shows where the recording starts and stops, with left-out frames hatched.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/frames-dark.jpg">
  <img src="docs/frames-light.jpg" alt="Choosing the first and last frame on the timeline">
</picture>

Screenshots show the synthetic demo.

Frames are assumed to be 30 minutes apart. Settings, in the title bar, changes that for the open experiment,
along with the image scale and the time of the first image, which puts the peak timing chart on a 24-hour clock.
It also sets the theme, including high contrast, and the colors of the regions, average lines and markers.

Experiments are saved in the browser's library. To back one up or share it, export a `.suprachron` file. It holds
the details, settings, results, file names and a small preview, but not the images, so a colleague can explore the
results without them. Opening the original images afterwards restores the full view.

| Key | Action | Key | Action |
|---|---|---|---|
| Left, Right | Step one frame (Shift: 10) | I, O | Start or stop at this frame |
| Space | Play or pause | 1, 2 | Draw ROI 1 or 2 |
| V, H | Select, move image | +, -, 0 | Zoom in, out, fit |
| Cmd/Ctrl+S | Save | Cmd/Ctrl+scroll | Zoom at the pointer |

On the graphs:

| Do this | To |
|---|---|
| Drag across, or Cmd/Ctrl+scroll | Zoom in. The two time graphs zoom together |
| Shift+drag, or scroll sideways | Move along while zoomed in |
| Double-click | Show everything again |
| Click, or drag the frame marker | Go to that frame. The hand on the peak timing chart turns with it |
| Click a neuron's line | Pick it out here and in the image |
| Click a name in the legend | Hide or show that line |
| Point at a peak or trough | See the time since the last one |
| Click a wedge of the peak timing chart | Pick out the neurons that peaked then |

With a graph focused, + and - zoom it and 0 shows everything. Saved images show the graph as it looks; CSV files always
hold everything.

The name joins *suprachiasmatic*, the brain nucleus that keeps daily time, and *chron*, time. Files saved when the app
was called NeuroLight still open.

## Run

```bash
npm install
npm run dev      # then open the printed address
npm test
npm run build && npm run bench -- /path/to/tifs   # times the app in Chrome
npm run e2e -- /path/to/tifs     # walks through the app in Chrome (build first)
npm run demo                     # runs the demo in Chrome (build first), or add a web address
```

Every push to `main` is type-checked, tested and run through the demo in Chrome, then published to GitHub Pages.
`npm run screenshots` retakes the pictures above.

## How it works

- `src/worker.ts`, `src/pool.ts`: web workers decode and align frames in parallel.
- `src/tiff.ts`: TIFF reader for uncompressed 8/16-bit images, including multi-page files.
- `assembly/align.ts`: alignment core, compiled from AssemblyScript to a 10 KB WebAssembly file.
- `src/aligner.ts`: the only file that touches the core's memory, so the core can be swapped (for Rust, say).
- `src/detect.ts`, `src/stats.ts`: neuron detection and statistics.
- `src/roi.ts`, `src/roi-editor.ts`: region masks and drawing.
- `src/results.ts`, `src/charts.ts`: the graphs.
- `src/timeline.ts`, `src/stage.ts`: the frame timeline, and zooming.
- `src/experiment.ts`, `src/library.ts`: the experiment file format, and saved experiments.
- `src/demo.ts`: the synthetic recording.
- `src/viewer.ts`: WebGL2 viewer. Contrast is applied on the GPU.

Frames are aligned to the first one in use, or to any other you choose. Alignment subtracts local background,
searches for a coarse shift, then refines shift and rotation. The background step matters: tissue glow drifts
separately from the cells, and without it the fit was up to about 7 px off on the sample SCN images.

## Results

Apple M3 Pro, 213 frames of 1344×1024 16-bit (the 71 sample frames, three times over).

| | Desktop app's method | This prototype |
|---|---|---|
| Align (register + transform) | 21.3 s, 11 processes | 4.5–4.8 s, 10 workers |
| Detect neurons | 11.6 s (large test region) | 0.1 s (two typical regions) |
| Worst corner error, 8 known warps with noise | 0.12 px | 0.03 px |

## Compared with the desktop app

`tests/analysis.test.ts` checks detection, traces, cycles, periodogram and the Rayleigh test against results
recorded from the desktop app (`scripts/make-fixtures.py`). Differences, all deliberate:

- **Rao's spacing test** gives a simulated p-value. The desktop app's critical values rise with sample size where
  the correct ones fall (at n = 100 and p = 0.05 it uses 276; the correct value is about 146), and its method
  doesn't allow for neurons that peak on the same frame.
- **Alignment** removes background glow first, so aligned frames differ slightly.
- **ROI brightness** is in raw pixel values, not rescaled to 0 to 1.
- A neuron with a constant trace is rejected; in the desktop app it can cause every neuron to be rejected.

Good neurons are chosen because they correlate with each other, and the timing tests then ask whether they peak
together. That is partly circular and favours low p-values. "Include rejected neurons" in the graph options shows
how much it matters.

## Limits

- No compressed, tiled, planar or BigTIFF files.
- Alignment corrects shift and rotation only; shifts beyond roughly 80 px from the reference frame are not found.
- The sample tissue also stretches slightly, which shift and rotation can't correct.
- Original and aligned stacks both stay in memory: about 1.2 GB for 213 frames.
- There are no user profiles or GIF export, and the start time isn't read from the images.
- The library lives in one browser and is lost if its site data is cleared, so export anything important.

## License and credit

Suprachron is copyright 2026 AJ Mastrangelo, under the [MIT License](LICENSE).

The detection and statistics code is ported from NeuroLight Workbench, copyright 2025 NeuroNauts, used under the MIT
License in [LICENSE-NEUROLIGHT](LICENSE-NEUROLIGHT). Suprachron is a separate project and isn't endorsed by the
NeuroLight team or its sponsors.
