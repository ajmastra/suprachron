"""Record the desktop app's analysis results so tests can check this port against them.

Usage, from a neurolight-workbench checkout:
  uv run python <this file> <workbench folder> <output .json.gz>
"""
import base64
import gzip
import json
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1] + "/src")

import cv2
import numpy as np
from core.circular_stats import rayleigh_test
from core.image_processor import ImageProcessor
from core.lomb_scargle import compute_lomb_scargle
from core.rayleigh_cycles import compute_cycle_rayleigh_data, find_signal_peaks_and_troughs

rng = np.random.default_rng(7)
T, H, W = 90, 48, 64
yy, xx = np.mgrid[:H, :W]
frames = np.full((T, H, W), 240.0)
for _ in range(45):
    y, x, r = rng.uniform(2, H - 2), rng.uniform(2, W - 2), rng.uniform(1.5, 2.5)
    phase, period, amp = rng.normal(0, 0.7), rng.normal(24, 0.8), rng.uniform(40, 160)
    signal = amp * (1.2 + np.cos(2 * np.pi * np.arange(T) / period - phase))
    frames += signal[:, None, None] * np.exp(-((yy - y) ** 2 + (xx - x) ** 2) / (2 * r * r))
stack = (frames + rng.normal(0, 5, frames.shape)).clip(0, 65535).astype("<u2")
mask = ((yy - 23) / 20) ** 2 + ((xx - 31) / 27) ** 2 <= 1

processor = ImageProcessor.__new__(ImageProcessor)
cases = []
for params in (
    dict(cell_size=8, num_peaks=800, correlation_threshold=0.5, max_absent_frames=90, threshold_rel=0.06,
         apply_detrending=True, use_max_projection=True, preprocess_sigma=1.0),
    dict(cell_size=5, num_peaks=12, correlation_threshold=0.3, max_absent_frames=0, threshold_rel=0.2,
         apply_detrending=False, use_max_projection=False, preprocess_sigma=0.0),
):
    loc, traj, good = processor.detect_neurons_in_roi(stack, mask, **params)
    keep = traj[good]
    cycles = compute_cycle_rayleigh_data(keep.mean(axis=0), keep, 30.0, np.flatnonzero(good))
    cases.append(dict(
        params=params, locations=loc.tolist(), trajectories=traj.astype(float).tolist(), good=good.tolist(),
        cycles=[dict(start=c.trough_start_frame, end=c.trough_end_frame, first=c.first_peak_frame,
                     neurons=c.neuron_indices.tolist(), peaks=c.peak_frames.tolist(), theta=c.theta.tolist())
                for c in cycles],
    ))

peaks = []
for signal in (rng.normal(size=300).cumsum(), rng.integers(0, 6, 250).astype(float),
               np.sin(np.arange(120) / 5) + rng.normal(0, 0.2, 120), np.ones(20), np.arange(9.0)):
    p, t = find_signal_peaks_and_troughs(signal)
    peaks.append(dict(signal=signal.tolist(), peaks=p.tolist(), troughs=t.tolist()))

periodograms = []
for t in (np.arange(96) * 30.0, np.sort(rng.uniform(0, 3000, 80))):
    y = np.sin(2 * np.pi * t / 1440) + 0.3 * rng.normal(size=t.size) + 5
    r = compute_lomb_scargle(t, y)
    periodograms.append(dict(t=t.tolist(), y=y.tolist(), frequency=r["frequency"].tolist(),
                             power=r["power"].tolist(), peakPeriod=r["peak_period"]))

rayleigh = []
for n, spread in ((5, 1.0), (30, 2.0), (200, 3.0)):
    theta = rng.normal(1, spread, n)
    rayleigh.append(dict(theta=theta.tolist(), **{k: rayleigh_test(theta)[k] for k in ("r", "Z", "p_value")}))

polygons = []
for n in (3, 5, 9, 14):
    points = np.column_stack([rng.integers(0, W, n), rng.integers(0, H, n)]).astype(np.int32)
    filled = np.zeros((H, W), np.uint8)
    cv2.fillPoly(filled, [points], 1)
    polygons.append(dict(points=points.tolist(), mask=base64.b64encode(filled.tobytes()).decode()))

# The app detects on the bounding box of the ROI, so that is what the port is given.
ys, xs = np.where(mask)
top, left = int(ys.min()), int(xs.min())
crop = np.s_[top : ys.max() + 1, left : xs.max() + 1]
cropped = np.ascontiguousarray(stack[(slice(None), *crop)])

fixture = dict(
    frames=T, height=cropped.shape[1], width=cropped.shape[2], top=top, left=left,
    stack=base64.b64encode(cropped.tobytes()).decode(),
    mask=base64.b64encode(mask[crop].astype(np.uint8).tobytes()).decode(),
    polygons=polygons, polygonSize=[W, H], cases=cases, peaks=peaks, periodograms=periodograms, rayleigh=rayleigh,
)
with gzip.GzipFile(sys.argv[2], "wb", mtime=0) as f:
    f.write(json.dumps(fixture).encode())
print([(len(c["locations"]), sum(c["good"]), len(c["cycles"])) for c in cases], [(len(p["peaks"]), len(p["troughs"])) for p in peaks])
