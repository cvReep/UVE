#!/usr/bin/env python3
"""
Ultimate Video Editor — media worker.

Extracts MEASURED signals from media files. Interpretation (what the signals
mean creatively) happens in the TypeScript server so it can be tested and
labelled as inference.

Subcommands
  probe     <file>                         → JSON metadata
  prepare   <file> --out DIR               → proxy.mp4, thumb.jpg, filmstrip.jpg, waveform.json
  analyze   <file> --out DIR [--transcribe] [--ocr]  → analysis.json + shot thumbnails
  transcribe <file> --out FILE             → transcript JSON (faster-whisper, word timestamps)
  enhance   <file> --out FILE.m4a          → voice-enhanced audio (HPF, denoise, de-ess, compress)
  synth     <kind> --out FILE [--duration S] [--bpm N]  → original generated SFX / music bed

Progress is reported on stdout as lines:  PROGRESS {"p": 0.42, "stage": "faces"}
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
MODELS_DIR = Path(os.environ.get("UVE_MODELS_DIR", HERE / "models"))
ANALYSIS_VERSION = 3


def progress(p: float, stage: str) -> None:
    print("PROGRESS " + json.dumps({"p": round(float(p), 3), "stage": stage}), flush=True)


def run(cmd: list[str], **kw) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, **kw)


# ─────────────────────────────────────────────────────────────── probe ──

def probe(path: str) -> dict:
    r = run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path])
    if r.returncode != 0:
        raise SystemExit(f"ffprobe failed: {r.stderr.decode(errors='ignore')[:400]}")
    info = json.loads(r.stdout)
    v = next((s for s in info.get("streams", []) if s.get("codec_type") == "video" and s.get("disposition", {}).get("attached_pic") != 1), None)
    a = next((s for s in info.get("streams", []) if s.get("codec_type") == "audio"), None)
    fmt = info.get("format", {})
    duration = float(fmt.get("duration") or (v or {}).get("duration") or (a or {}).get("duration") or 0)
    fps = 0.0
    width = height = 0
    if v:
        num, _, den = (v.get("avg_frame_rate") or v.get("r_frame_rate") or "0/1").partition("/")
        try:
            fps = float(num) / float(den or 1)
        except ZeroDivisionError:
            fps = 0.0
        width, height = int(v.get("width", 0)), int(v.get("height", 0))
        rot = 0
        for sd in v.get("side_data_list", []) or []:
            if "rotation" in sd:
                rot = int(sd["rotation"])
        if abs(rot) in (90, 270):
            width, height = height, width
    return {
        "duration": duration,
        "width": width,
        "height": height,
        "fps": round(fps, 3) if fps else 0,
        "hasVideo": bool(v),
        "hasAudio": bool(a),
        "videoCodec": (v or {}).get("codec_name"),
        "audioCodec": (a or {}).get("codec_name"),
        "size": int(fmt.get("size") or 0),
        "isImage": bool(v) and (v.get("codec_name") in ("png", "mjpeg", "webp", "bmp", "tiff") and duration < 0.1),
    }


# ───────────────────────────────────────────────────────────── helpers ──

def decode_audio(path: str, sr: int = 16000) -> np.ndarray:
    r = run(["ffmpeg", "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", str(sr), "-f", "s16le", "-"])
    if r.returncode != 0 or not r.stdout:
        return np.zeros(0, dtype=np.float32)
    return np.frombuffer(r.stdout, np.int16).astype(np.float32) / 32768.0


def iter_frames(path: str, fps: float, width: int, src_w: int, src_h: int):
    """Yield (t, rgb uint8 HxWx3) frames sampled at `fps`, scaled to `width`."""
    height = max(2, int(round(width * src_h / max(1, src_w) / 2)) * 2)
    cmd = ["ffmpeg", "-v", "error", "-i", path, "-an", "-vf", f"fps={fps},scale={width}:{height}:flags=area",
           "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=10**7)
    size = width * height * 3
    i = 0
    try:
        while True:
            buf = proc.stdout.read(size)
            if len(buf) < size:
                break
            yield (i / fps, np.frombuffer(buf, np.uint8).reshape(height, width, 3))
            i += 1
    finally:
        proc.stdout.close()
        proc.wait()


def to_hex(rgb) -> str:
    r, g, b = [int(max(0, min(255, c))) for c in rgb]
    return f"#{r:02x}{g:02x}{b:02x}"


def palette(img: np.ndarray, k: int = 4) -> list[str]:
    """Tiny k-means palette on a downsampled frame."""
    px = img.reshape(-1, 3).astype(np.float32)
    if len(px) > 3000:
        px = px[:: len(px) // 3000]
    rng = np.random.default_rng(1)
    centers = px[rng.choice(len(px), k, replace=False)]
    for _ in range(8):
        d = ((px[:, None, :] - centers[None]) ** 2).sum(-1)
        lab = d.argmin(1)
        for j in range(k):
            sel = px[lab == j]
            if len(sel):
                centers[j] = sel.mean(0)
    counts = np.bincount(lab, minlength=k)
    order = np.argsort(-counts)
    return [to_hex(centers[j]) for j in order]


# ───────────────────────────────────────────────────────────── prepare ──

def prepare(path: str, out: Path) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    meta = probe(path)
    result: dict = {"meta": meta}
    dur = meta["duration"]
    if meta["hasVideo"] and not meta["isImage"]:
        progress(0.05, "proxy")
        portrait = meta["height"] > meta["width"]
        scale = "scale=540:-2" if portrait else "scale=-2:540"
        if max(meta["width"], meta["height"]) <= 960:
            scale = "scale=trunc(iw/2)*2:trunc(ih/2)*2"
        cmd = ["ffmpeg", "-v", "error", "-y", "-i", path, "-vf", f"{scale},format=yuv420p", "-c:v", "libx264", "-preset", "veryfast",
               "-crf", "25", "-g", "12", "-keyint_min", "12", "-sc_threshold", "0", "-movflags", "+faststart"]
        cmd += ["-c:a", "aac", "-b:a", "128k", "-ar", "48000"] if meta["hasAudio"] else ["-an"]
        cmd += [str(out / "proxy.mp4")]
        r = run(cmd)
        if r.returncode == 0:
            result["proxy"] = "proxy.mp4"
        progress(0.6, "thumbnails")
        t = min(dur * 0.3, 3.0)
        run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", path, "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "3", str(out / "thumb.jpg")])
        result["thumbnail"] = "thumb.jpg"
        interval = max(0.5, dur / 160.0)
        frames = max(1, int(dur / interval))
        cols = 16
        rows = math.ceil(frames / cols)
        tile_h = 90
        tile_w = int(round(tile_h * meta["width"] / max(1, meta["height"]) / 2) * 2)
        r = run(["ffmpeg", "-v", "error", "-y", "-i", path, "-vf", f"fps=1/{interval:.4f},scale={tile_w}:{tile_h},tile={cols}x{rows}",
                 "-frames:v", "1", "-q:v", "5", str(out / "filmstrip.jpg")])
        if r.returncode == 0:
            result["filmstrip"] = {"file": "filmstrip.jpg", "frames": frames, "interval": interval, "tileWidth": tile_w, "tileHeight": tile_h, "columns": cols}
    elif meta["isImage"] or (meta["hasVideo"] and dur < 0.1):
        run(["ffmpeg", "-v", "error", "-y", "-i", path, "-vf", "scale=480:-2", "-q:v", "3", str(out / "thumb.jpg")])
        result["thumbnail"] = "thumb.jpg"
    if meta["hasAudio"]:
        progress(0.85, "waveform")
        a = decode_audio(path, 8000)
        hop = 400  # 20 peaks per second
        n = len(a) // hop
        if n:
            peaks = np.abs(a[: n * hop]).reshape(n, hop).max(1)
            ref = max(1e-4, float(np.percentile(peaks, 99.5)))
            result["waveform"] = [round(float(min(1.0, p / ref)), 3) for p in peaks]
    progress(1.0, "done")
    (out / "prepare.json").write_text(json.dumps(result))
    return result


# ───────────────────────────────────────────────────────────── analyze ──

def detect_shots(t: np.ndarray, hist_d: np.ndarray, luma: np.ndarray, fps: float, duration: float,
                 motion: np.ndarray | None = None, hists: np.ndarray | None = None, tiny: np.ndarray | None = None) -> list[dict]:
    """Hard cuts via adaptive histogram distance OR pixel-difference spikes (same-set cuts);
    dissolves via twin comparison confirmed by a real before/after histogram change; fades via luma."""
    import cv2
    n = len(hist_d)
    cuts: list[tuple[float, str]] = []
    if n < 3:
        return [{"start": 0.0, "end": duration, "transitionIn": "start"}]
    win = int(fps * 2)
    min_gap = int(max(1, fps * 0.4))
    last = -min_gap
    for i in range(1, n):
        lo, hi = max(0, i - win), min(n, i + win)
        local = np.concatenate([hist_d[lo:i], hist_d[i + 1:hi]])
        thr = max(0.32, float(local.mean() + 4 * local.std())) if len(local) else 0.32
        spike = False
        if motion is not None and len(local):
            mloc = np.concatenate([motion[lo:i], motion[i + 1:hi]])
            med = float(np.median(mloc)) if len(mloc) else 0.0
            spike = motion[i] > 0.05 and motion[i] > 6.0 * max(med, 0.004)
            if spike and tiny is not None and 4 <= i < n - 3:
                # persistent, abrupt change: across-boundary difference dwarfs the change on either side
                D = lambda x, y: float(np.abs(tiny[x] - tiny[y]).mean())
                across = D(i - 2, i + 1)
                before, after = D(i - 4, i - 2), D(i + 1, i + 3)
                persistent = across > 0.05 and across > 3.0 * max(before, after, 0.005)
                neigh = np.concatenate([motion[i - 3:i], motion[i + 1:i + 4]])
                isolated = motion[i] > 4.5 * max(float(np.median(neigh)), 0.004)
                spike = persistent or isolated
        if (hist_d[i] > thr or spike) and i - last >= min_gap:
            cuts.append((float(t[i]), "cut"))
            last = i
    # Dissolves: sustained moderate change accumulating over 0.4–1.6 s, without a hard cut inside.
    cut_idx = {int(round(c[0] * fps)) for c in cuts}
    lo_thr = 0.06
    i = 1
    while i < n:
        if hist_d[i] > lo_thr and i not in cut_idx:
            j = i
            acc = 0.0
            while j < n and hist_d[j] > lo_thr * 0.6 and j not in cut_idx and (j - i) < fps * 1.8:
                acc += hist_d[j]
                j += 1
            span = (j - i) / fps
            real_change = True
            if hists is not None:
                a0, b0 = max(0, i - 2), min(n - 1, j + 1)
                real_change = float(cv2.compareHist(hists[a0], hists[b0], cv2.HISTCMP_BHATTACHARYYA)) > 0.35
            if 0.35 <= span <= 1.8 and acc > 0.9 and real_change and all(abs(c[0] - t[i]) > 0.6 for c in cuts):
                cuts.append((float(t[(i + j) // 2]), "dissolve"))
            i = max(j, i + 1)
        else:
            i += 1
    cuts.sort()
    bounds = [0.0] + [c[0] for c in cuts] + [duration]
    kinds = ["start"] + [c[1] for c in cuts]
    shots = []
    for k in range(len(bounds) - 1):
        s, e = bounds[k], bounds[k + 1]
        if e - s < 0.08:
            continue
        kind = kinds[k]
        if kind == "cut" and k > 0:
            # fade-from-black / white: frames just before the cut are near black or white
            pre = (t >= s - 0.4) & (t < s)
            if pre.any():
                lm = float(luma[pre].mean())
                if lm < 0.06:
                    kind = "fade-from-black"
                elif lm > 0.94:
                    kind = "fade-from-white"
        shots.append({"start": round(s, 3), "end": round(e, 3), "transitionIn": kind})
    return shots or [{"start": 0.0, "end": duration, "transitionIn": "start"}]


def load_face_detector(w: int, h: int):
    import cv2
    model = MODELS_DIR / "face_detection_yunet_2023mar.onnx"
    if model.exists() and hasattr(cv2, "FaceDetectorYN"):
        det = cv2.FaceDetectorYN.create(str(model), "", (w, h), 0.62, 0.3, 50)
        return ("yunet", det)
    casc = cv2.CascadeClassifier(os.path.join(cv2.data.haarcascades, "haarcascade_frontalface_default.xml"))
    return ("haar", casc)


def detect_faces(kind_det, img_bgr) -> list[tuple[float, float, float, float, float]]:
    import cv2
    kind, det = kind_det
    h, w = img_bgr.shape[:2]
    out = []
    if kind == "yunet":
        _, faces = det.detect(img_bgr)
        if faces is not None:
            for f in faces:
                x, y, fw, fh, score = float(f[0]), float(f[1]), float(f[2]), float(f[3]), float(f[14])
                out.append((x / w, y / h, fw / w, fh / h, score))
    else:
        gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
        for (x, y, fw, fh) in det.detectMultiScale(gray, 1.15, 5, minSize=(24, 24)):
            out.append((x / w, y / h, fw / w, fh / h, 0.8))
    return out


def analyze(path: str, out: Path, asset_id: str, transcribe_on: bool, ocr_on: bool) -> dict:
    import cv2
    out.mkdir(parents=True, exist_ok=True)
    (out / "shots").mkdir(exist_ok=True)
    meta = probe(path)
    dur = meta["duration"]
    W, H = meta["width"], meta["height"]
    engines: dict[str, str] = {"shots": "histogram-distance + twin-comparison (OpenCV)"}
    result: dict = {
        "version": ANALYSIS_VERSION, "assetId": asset_id, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "duration": dur, "width": W, "height": H, "fps": meta["fps"], "shots": [], "faces": [], "audio": None, "transcript": None,
    }

    # ── Pass 1: low-res features at 10 fps → shots, motion, luma, colour ──
    sfps = 10.0 if dur <= 1200 else 4.0
    result["sampleFps"] = sfps
    ts, hist_d, motion, luma, sat, contrast, warm, hists, tiny = [], [], [], [], [], [], [], [], []
    prev_hist = prev_gray = None
    if meta["hasVideo"]:
        progress(0.02, "scanning frames")
        est = max(1, int(dur * sfps))
        for i, (t, rgb) in enumerate(iter_frames(path, sfps, 160, W, H)):
            hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
            hist = cv2.calcHist([hsv], [0, 1, 2], None, [16, 4, 4], [0, 180, 0, 256, 0, 256]).flatten()
            hist /= max(1.0, hist.sum())
            gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
            d = 0.0 if prev_hist is None else float(cv2.compareHist(prev_hist, hist, cv2.HISTCMP_BHATTACHARYYA))
            m = 0.0 if prev_gray is None else float(np.abs(gray - prev_gray).mean())
            ts.append(t); hist_d.append(d); motion.append(m); hists.append(hist)
            tiny.append(cv2.resize(gray, (40, max(2, int(40 * gray.shape[0] / gray.shape[1]))), interpolation=cv2.INTER_AREA))
            luma.append(float(gray.mean())); contrast.append(float(gray.std()))
            sat.append(float(hsv[..., 1].mean() / 255.0))
            warm.append(float((rgb[..., 0].astype(np.float32) - rgb[..., 2].astype(np.float32)).mean() / 255.0))
            prev_hist, prev_gray = hist, gray
            if i % 50 == 0:
                progress(0.02 + 0.25 * min(1.0, i / est), "scanning frames")
    t_arr = np.array(ts); hd = np.array(hist_d); mo = np.array(motion); lu = np.array(luma)
    shots = detect_shots(t_arr, hd, lu, sfps, dur, mo, np.array(hists, dtype=np.float32) if hists else None,
                         np.array(tiny, dtype=np.float32) if tiny else None) if meta["hasVideo"] else []
    result["series"] = {
        "t": [round(x, 2) for x in ts], "motion": [round(x, 4) for x in motion],
        "luma": [round(x, 3) for x in luma], "saturation": [round(x, 3) for x in sat],
    }

    # ── Pass 2: mid-res frames → faces (+activity), shot thumbnails, OCR ──
    faces_out: list[dict] = []
    shot_frames: dict[int, np.ndarray] = {}
    ocr_frames: dict[int, list[tuple[float, np.ndarray]]] = {}
    if meta["hasVideo"]:
        ffps = 5.0 if dur <= 1200 else 2.0
        fw = 640
        fh = max(2, int(round(fw * H / max(1, W) / 2)) * 2)
        det = load_face_detector(fw, fh)
        engines["faces"] = "YuNet (OpenCV DNN)" if det[0] == "yunet" else "Haar cascade (OpenCV)"
        mids = [((s["start"] + s["end"]) / 2, k) for k, s in enumerate(shots)]
        # OCR samples: middle of each shot + 0.4 s into it (catches animated-in text). Cap for long videos.
        ocr_targets: list[tuple[float, int]] = []
        if ocr_on:
            step = max(1, len(shots) // 90)
            for k, s in enumerate(shots[::step]):
                kk = k * step
                ocr_targets.append(((s["start"] + s["end"]) / 2, kk))
                if s["end"] - s["start"] > 1.2:
                    ocr_targets.append((s["start"] + 0.45, kk))
        prev_small = None
        prev_boxes: list = []
        tracks_next = 0
        est = max(1, int(dur * ffps))
        mi = 0
        oi = 0
        ocr_targets.sort()
        for i, (t, rgb) in enumerate(iter_frames(path, ffps, fw, W, H)):
            bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
            boxes = detect_faces(det, bgr)
            gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
            entries = []
            for (x, y, w_, h_, sc) in boxes:
                # activity: motion in the lower half of the face box vs previous sample (mouth / head movement)
                act = 0.0
                if prev_small is not None:
                    x0, x1 = int(max(0, x * fw)), int(min(fw, (x + w_) * fw))
                    y0, y1 = int(max(0, (y + h_ * 0.5) * fh)), int(min(fh, (y + h_) * fh))
                    if x1 > x0 + 2 and y1 > y0 + 2:
                        act = float(np.abs(gray[y0:y1, x0:x1] - prev_small[y0:y1, x0:x1]).mean() / 255.0)
                # simple tracking by nearest centre
                cx, cy = x + w_ / 2, y + h_ / 2
                best, bd = None, 0.12
                for pb in prev_boxes:
                    dd = math.hypot(pb["cx"] - cx, pb["cy"] - cy)
                    if dd < bd:
                        best, bd = pb, dd
                if best is None:
                    tid = tracks_next; tracks_next += 1
                else:
                    tid = best["track"]
                entries.append({"x": round(x, 4), "y": round(y, 4), "w": round(w_, 4), "h": round(h_, 4), "score": round(sc, 3),
                                "activity": round(act, 4), "track": tid, "cx": cx, "cy": cy})
            prev_boxes = entries
            prev_small = gray
            faces_out.append({"t": round(t, 2), "faces": [{k: v for k, v in e.items() if k not in ("cx", "cy")} for e in entries]})
            while mi < len(mids) and mids[mi][0] <= t + 0.5 / ffps:
                shot_frames[mids[mi][1]] = rgb.copy()
                mi += 1
            while oi < len(ocr_targets) and ocr_targets[oi][0] <= t + 0.5 / ffps:
                ocr_frames.setdefault(ocr_targets[oi][1], []).append((t, rgb.copy()))
                oi += 1
            if i % 25 == 0:
                progress(0.28 + 0.3 * min(1.0, i / est), "faces & framing")
        # stragglers (very end)
        while mi < len(mids):
            if shot_frames:
                shot_frames[mids[mi][1]] = list(shot_frames.values())[-1]
            mi += 1

    # ── Per-shot statistics ──
    ocr_engine = None
    if ocr_on and ocr_frames:
        try:
            from rapidocr_onnxruntime import RapidOCR  # type: ignore
            ocr_engine = RapidOCR()
            engines["ocr"] = "RapidOCR (PP-OCR ONNX)"
        except Exception as e:  # pragma: no cover
            engines["ocr"] = f"unavailable ({e.__class__.__name__})"
    for k, s in enumerate(shots):
        sel = (t_arr >= s["start"]) & (t_arr < s["end"])
        mot = float(mo[sel].mean()) if sel.any() else 0.0
        fs = [f for f in faces_out if s["start"] <= f["t"] < s["end"]]
        counts = [len(f["faces"]) for f in fs]
        areas = [max((b["w"] * b["h"] for b in f["faces"]), default=0.0) for f in fs]
        face_count = int(round(np.median(counts))) if counts else 0
        face_area = float(np.median(areas)) if areas else 0.0
        framing = "none"
        if face_count:
            fh_med = math.sqrt(face_area) if face_area else 0
            framing = "extreme-close-up" if fh_med > 0.45 else "close-up" if fh_med > 0.25 else "medium" if fh_med > 0.12 else "wide"
        thumb_name = f"shots/{k:04d}.jpg"
        frame = shot_frames.get(k)
        pal: list[str] = []
        if frame is not None:
            cv2.imwrite(str(out / thumb_name), cv2.cvtColor(frame, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 82])
            pal = palette(cv2.resize(frame, (64, int(64 * frame.shape[0] / frame.shape[1]) or 1)))
        texts = []
        if ocr_engine is not None and k in ocr_frames:
            seen = set()
            for (ft, fr) in ocr_frames[k]:
                try:
                    res, _ = ocr_engine(cv2.cvtColor(fr, cv2.COLOR_RGB2BGR))
                except Exception:
                    res = None
                for item in res or []:
                    pts, txt, conf = item[0], str(item[1]).strip(), float(item[2])
                    if conf < 0.6 or len(txt) < 2:
                        continue
                    xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
                    hh, ww = fr.shape[:2]
                    key = txt.lower()
                    if key in seen:
                        continue
                    seen.add(key)
                    # text colour: the minority cluster inside the box; background: the majority
                    fg = bg = None
                    try:
                        x0, x1 = int(max(0, min(xs))), int(min(ww, max(xs)))
                        y0, y1 = int(max(0, min(ys))), int(min(hh, max(ys)))
                        crop = fr[y0:y1, x0:x1].reshape(-1, 3).astype(np.float32)
                        if len(crop) > 20:
                            c = np.array([crop.min(0), crop.max(0)])
                            for _ in range(6):
                                lab = ((crop[:, None] - c[None]) ** 2).sum(-1).argmin(1)
                                for j in (0, 1):
                                    if (lab == j).any():
                                        c[j] = crop[lab == j].mean(0)
                            cnt = np.bincount(lab, minlength=2)
                            fg, bg = to_hex(c[int(np.argmin(cnt))]), to_hex(c[int(np.argmax(cnt))])
                    except Exception:
                        pass
                    texts.append({"text": txt, "conf": round(conf, 3), "t": round(ft, 2), "color": fg, "bg": bg,
                                  "box": {"x": round(min(xs) / ww, 4), "y": round(min(ys) / hh, 4), "w": round((max(xs) - min(xs)) / ww, 4), "h": round((max(ys) - min(ys)) / hh, 4)}})
        motion_cls = "static" if mot < 0.012 else "moving" if mot < 0.04 else "dynamic"
        result["shots"].append({
            "index": k, "start": s["start"], "end": s["end"], "thumb": thumb_name if frame is not None else None,
            "luma": round(float(lu[sel].mean()) if sel.any() else 0, 3),
            "saturation": round(float(np.array(sat)[sel].mean()) if sel.any() else 0, 3),
            "contrast": round(float(np.array(contrast)[sel].mean()) if sel.any() else 0, 3),
            "warmth": round(float(np.clip(np.array(warm)[sel].mean() * 4, -1, 1)) if sel.any() else 0, 3),
            "palette": pal, "motion": round(mot, 4), "cameraMotion": motion_cls,
            "faceCount": face_count, "faceArea": round(face_area, 4), "framing": framing, "text": texts,
            "transitionIn": s["transitionIn"],
        })
    result["faces"] = faces_out
    progress(0.66, "audio")

    # ── Audio ──
    if meta["hasAudio"]:
        audio16 = decode_audio(path, 16000)
        result["audio"] = analyze_audio(path, audio16, dur)
        engines["audio"] = "spectral flux onsets, autocorrelation tempo, EBU R128 (ffmpeg)"
        if transcribe_on:
            progress(0.78, "transcribing speech")
            tr = transcribe_array(audio16)
            if tr:
                result["transcript"] = tr
                engines["transcript"] = tr["engine"]
                words = tr["words"]
                if words and dur > 0:
                    spoken = sum(w["end"] - w["start"] for w in words)
                    result["audio"]["speechRatio"] = round(min(1.0, spoken / dur * 1.15), 3)
    result["engines"] = engines
    progress(1.0, "done")
    (out / "analysis.json").write_text(json.dumps(result))
    return result


def ebur128(path: str) -> tuple[float | None, float | None]:
    r = run(["ffmpeg", "-nostats", "-hide_banner", "-i", path, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"])
    txt = r.stderr.decode(errors="ignore")
    summ = txt[txt.rfind("Summary:"):] if "Summary:" in txt else txt
    i = re.search(r"I:\s+(-?[\d.]+) LUFS", summ)
    p = re.search(r"Peak:\s+(-?[\d.]+|-inf) dBFS", summ)
    lufs = float(i.group(1)) if i else None
    tp = float(p.group(1)) if p and p.group(1) != "-inf" else None
    return lufs, tp


def analyze_audio(path: str, a: np.ndarray, dur: float) -> dict:
    sr = 16000
    if len(a) < sr // 2:
        return {"rmsDb": [], "lufs": None, "truePeakDb": None, "peakDb": -90, "silences": [], "onsets": [], "beats": [], "tempo": None,
                "musicLikelihood": [], "speechRatio": 0, "musicChanges": [], "hits": []}
    hop10 = sr // 10
    n10 = len(a) // hop10
    rms = np.sqrt((a[: n10 * hop10].reshape(n10, hop10) ** 2).mean(1) + 1e-10)
    rms_db = 20 * np.log10(rms + 1e-9)
    peak_db = float(20 * np.log10(np.abs(a).max() + 1e-9))

    # silences (relative threshold, clamped)
    floor = float(np.percentile(rms_db, 10))
    thr = min(-30.0, max(-52.0, floor + 9.0))
    silences = []
    run_start = None
    for i, v in enumerate(rms_db):
        if v < thr and run_start is None:
            run_start = i
        elif v >= thr and run_start is not None:
            if (i - run_start) >= 3:
                silences.append({"start": round(run_start / 10, 2), "end": round(i / 10, 2)})
            run_start = None
    if run_start is not None and (n10 - run_start) >= 3:
        silences.append({"start": round(run_start / 10, 2), "end": round(n10 / 10, 2)})

    # STFT → spectral flux onset envelope
    n_fft, hop = 1024, 256
    frames = 1 + (len(a) - n_fft) // hop
    if frames < 8:
        frames = 0
    win = np.hanning(n_fft).astype(np.float32)
    onset_env = np.zeros(max(frames, 1), np.float32)
    mel_feats = []
    if frames:
        idx = np.arange(n_fft)[None, :] + hop * np.arange(frames)[:, None]
        chunk = 4096
        prev = None
        nb = 24
        edges = np.unique(np.geomspace(2, n_fft // 2, nb + 1).astype(int))
        for c0 in range(0, frames, chunk):
            seg = a[idx[c0:c0 + chunk]] * win
            mag = np.abs(np.fft.rfft(seg, axis=1)).astype(np.float32)
            logm = np.log1p(mag * 10)
            if prev is not None:
                diff = np.diff(np.vstack([prev[None], logm]), axis=0)
            else:
                diff = np.vstack([np.zeros((1, logm.shape[1]), np.float32), np.diff(logm, axis=0)])
            onset_env[c0:c0 + len(logm)] = np.maximum(diff, 0).sum(1)
            prev = logm[-1]
            bands = np.stack([logm[:, edges[j]:edges[j + 1]].mean(1) for j in range(len(edges) - 1)], 1)
            mel_feats.append(bands)
    env_fps = sr / hop
    onsets: list[float] = []
    if frames:
        env = onset_env - np.convolve(onset_env, np.ones(16) / 16, mode="same")
        env = np.maximum(env, 0)
        thr_o = env.mean() + 1.5 * env.std()
        last = -999
        for i in range(1, len(env) - 1):
            if env[i] > thr_o and env[i] >= env[i - 1] and env[i] >= env[i + 1] and i - last > env_fps * 0.08:
                onsets.append(round(i / env_fps, 3))
                last = i
    # tempo via autocorrelation of onset envelope (70–180 BPM)
    tempo = None
    beats: list[float] = []
    strength = 0.0
    if frames > env_fps * 6:
        e = onset_env - onset_env.mean()
        ac = np.correlate(e, e, mode="full")[len(e) - 1:]
        ac /= ac[0] + 1e-9
        lo, hi = int(env_fps * 60 / 180), int(env_fps * 60 / 70)
        if hi < len(ac):
            lag = lo + int(np.argmax(ac[lo:hi]))
            strength = float(ac[lag])
            tempo = round(60 * env_fps / lag, 1)
            # phase: choose offset maximizing onset energy on the grid
            best_off, best_sum = 0, -1.0
            for off in range(lag):
                s = onset_env[off::lag].sum()
                if s > best_sum:
                    best_sum, best_off = s, off
            # walk the grid, snapping each beat to a local maximum within ±40 ms
            tol = int(env_fps * 0.04)
            i = best_off
            while i < frames:
                j0, j1 = max(0, i - tol), min(frames, i + tol + 1)
                j = j0 + int(np.argmax(onset_env[j0:j1]))
                beats.append(round(j / env_fps, 3))
                i += lag

    # music likelihood per second: sustained energy floor + low syllabic (2–8 Hz) modulation + rhythmicity
    music = []
    hop50 = sr // 50
    n50 = len(a) // hop50
    rms50 = 20 * np.log10(np.sqrt((a[: n50 * hop50].reshape(n50, hop50) ** 2).mean(1) + 1e-10) + 1e-9)
    for s in range(int(math.ceil(len(a) / sr))):
        seg = rms50[s * 50:(s + 1) * 50]
        if len(seg) < 10:
            music.append(0.0)
            continue
        p10, p50 = np.percentile(seg, 10), np.percentile(seg, 50)
        if p50 < -50:
            music.append(0.0)
            continue
        floor_score = np.clip((p10 + 50) / 25, 0, 1)
        dip = np.clip((p50 - p10) / 20, 0, 1)  # speech dips between syllables
        lin = 10 ** (seg / 20)
        spec = np.abs(np.fft.rfft(lin - lin.mean()))
        freqs = np.fft.rfftfreq(len(lin), 1 / 50)
        syl = spec[(freqs >= 2) & (freqs <= 8)].sum() / (spec.sum() + 1e-9)
        score = 0.55 * floor_score + 0.25 * (1 - dip) + 0.2 * (1 - np.clip(syl * 1.6, 0, 1))
        music.append(round(float(np.clip(score * (0.8 + 0.4 * strength), 0, 1)), 3))

    # music changes: novelty on 24-band log spectrum, 0.5 s blocks, 2 s windows
    changes: list[float] = []
    if mel_feats:
        F = np.vstack(mel_feats)
        blk = int(env_fps * 0.5)
        nb_ = len(F) // blk
        if nb_ > 10:
            B = F[: nb_ * blk].reshape(nb_, blk, -1).mean(1)
            B = (B - B.mean(0)) / (B.std(0) + 1e-6)
            nov = np.zeros(nb_)
            for i in range(4, nb_ - 4):
                l, r = B[i - 4:i].mean(0), B[i:i + 4].mean(0)
                nov[i] = np.linalg.norm(l - r)
            thr_n = nov.mean() + 2.0 * nov.std()
            last = -99
            for i in range(1, nb_ - 1):
                if nov[i] > thr_n and nov[i] >= nov[i - 1] and nov[i] >= nov[i + 1] and i - last >= 8:
                    changes.append(round(i * 0.5, 2))
                    last = i

    # hits: strongest transients (top 3% of flux peaks)
    hits: list[float] = []
    if onsets and frames:
        vals = [(onset_env[int(o * env_fps)], o) for o in onsets if int(o * env_fps) < len(onset_env)]
        if vals:
            cut = np.percentile([v for v, _ in vals], 97)
            hits = [o for v, o in vals if v >= cut]

    lufs, tp = ebur128(path)
    voiced = float((rms_db > thr).mean())
    return {
        "rmsDb": [round(float(x), 1) for x in rms_db], "lufs": lufs, "truePeakDb": tp, "peakDb": round(peak_db, 2),
        "silences": silences, "onsets": onsets[:4000], "beats": beats[:4000], "tempo": tempo,
        "musicLikelihood": music, "speechRatio": round(voiced * 0.6, 3), "musicChanges": changes, "hits": hits[:300],
        "rhythmStrength": round(strength, 3),
    }


# ────────────────────────────────────────────────────────── transcription ──

_whisper = None


def transcribe_array(audio16: np.ndarray) -> dict | None:
    global _whisper
    if len(audio16) < 16000 * 0.5:
        return None
    name = os.environ.get("UVE_WHISPER_MODEL", "base.en")
    try:
        from faster_whisper import WhisperModel  # type: ignore
        if _whisper is None:
            root = MODELS_DIR / "whisper"
            root.mkdir(parents=True, exist_ok=True)
            _whisper = WhisperModel(name, device="cpu", compute_type="int8", download_root=str(root))
        segs, info = _whisper.transcribe(audio16, word_timestamps=True, vad_filter=True, beam_size=5,
                                         condition_on_previous_text=False)
        words, segments = [], []
        for s in segs:
            segments.append({"start": round(s.start, 3), "end": round(s.end, 3), "text": s.text.strip()})
            for w in s.words or []:
                txt = w.word.strip()
                if txt:
                    words.append({"w": txt, "start": round(w.start, 3), "end": round(w.end, 3), "p": round(w.probability, 3)})
        return {"engine": f"faster-whisper {name}", "language": info.language, "words": words, "segments": segments}
    except Exception as e:
        sys.stderr.write(f"whisper unavailable: {e}\n")
    # Fallback: PocketSphinx (offline model bundled in the wheel). Lower accuracy, still word-timed.
    try:
        from pocketsphinx import Decoder  # type: ignore
        dec = Decoder(samprate=16000)
        pcm = (np.clip(audio16, -1, 1) * 32767).astype(np.int16).tobytes()
        words, segments = [], []
        step = 16000 * 2 * 20
        for off in range(0, len(pcm), step):
            dec.start_utt(); dec.process_raw(pcm[off:off + step], full_utt=True); dec.end_utt()
            base = off / 32000
            seg_words = []
            for sgm in dec.seg():
                wtxt = re.sub(r"\(\d+\)$", "", sgm.word)
                if wtxt.startswith("<") or wtxt.startswith("[") or wtxt == "<sil>":
                    continue
                w = {"w": wtxt, "start": round(base + sgm.start_frame / 100, 3), "end": round(base + sgm.end_frame / 100, 3), "p": 0.5}
                words.append(w); seg_words.append(w)
            if seg_words:
                segments.append({"start": seg_words[0]["start"], "end": seg_words[-1]["end"], "text": " ".join(x["w"] for x in seg_words)})
        return {"engine": "pocketsphinx (fallback)", "language": "en", "words": words, "segments": segments}
    except Exception as e:
        sys.stderr.write(f"pocketsphinx unavailable: {e}\n")
        return None


# ──────────────────────────────────────────────────────────────── enhance ──

def enhance(path: str, out: str) -> None:
    chain = ",".join([
        "highpass=f=80",
        "afftdn=nr=10:nf=-40:tn=1",
        "deesser=i=0.35",
        "equalizer=f=220:t=q:w=1.2:g=-1.5",
        "equalizer=f=3200:t=q:w=1.0:g=2",
        "acompressor=threshold=-21dB:ratio=2.8:attack=8:release=120:makeup=3",
        "alimiter=limit=0.89:attack=4:release=60",
    ])
    r = run(["ffmpeg", "-v", "error", "-y", "-i", path, "-vn", "-af", chain, "-ar", "48000", "-c:a", "aac", "-b:a", "192k", out])
    if r.returncode != 0:
        raise SystemExit(r.stderr.decode(errors="ignore")[:500])


# ────────────────────────────────────────────────────────────────── synth ──
# Original, procedurally generated sounds. Royalty-free by construction.

SR = 48000


def _env(n: int, a: float, d: float) -> np.ndarray:
    t = np.arange(n) / SR
    return np.minimum(1, t / max(a, 1e-4)) * np.exp(-np.maximum(0, t - a) / max(d, 1e-4))


def _lp(x: np.ndarray, cutoff: np.ndarray | float) -> np.ndarray:
    """One-pole low-pass with (optionally) time-varying cutoff."""
    y = np.zeros_like(x)
    c = np.broadcast_to(np.asarray(cutoff, dtype=np.float64), x.shape)
    alpha = 1 - np.exp(-2 * np.pi * c / SR)
    acc = 0.0
    for i in range(len(x)):
        acc += alpha[i] * (x[i] - acc)
        y[i] = acc
    return y


def synth_sfx(kind: str, dur: float | None) -> np.ndarray:
    rng = np.random.default_rng(7)
    if kind == "whoosh":
        n = int(SR * (dur or 0.55))
        noise = rng.standard_normal(n)
        cut = np.concatenate([np.geomspace(250, 4200, n // 2), np.geomspace(4200, 600, n - n // 2)])
        x = _lp(noise, cut) - _lp(noise, cut * 0.25)
        x *= np.hanning(n) ** 1.5
        return x / (np.abs(x).max() + 1e-9) * 0.7
    if kind == "pop":
        n = int(SR * 0.14)
        t = np.arange(n) / SR
        f = 900 * np.exp(-t * 28) + 220
        x = np.sin(2 * np.pi * np.cumsum(f) / SR) * _env(n, 0.002, 0.035)
        x += 0.15 * rng.standard_normal(n) * _env(n, 0.0005, 0.004)
        return x / (np.abs(x).max() + 1e-9) * 0.6
    if kind == "tick":
        n = int(SR * 0.05)
        t = np.arange(n) / SR
        x = np.sin(2 * np.pi * 2400 * t) * _env(n, 0.0005, 0.008) + 0.3 * rng.standard_normal(n) * _env(n, 0.0002, 0.002)
        return x / (np.abs(x).max() + 1e-9) * 0.45
    if kind == "riser":
        n = int(SR * (dur or 2.0))
        t = np.arange(n) / SR
        noise = rng.standard_normal(n)
        x = _lp(noise, np.geomspace(400, 9000, n)) * (t / t[-1]) ** 2
        tone = np.sin(2 * np.pi * np.cumsum(np.geomspace(110, 440, n)) / SR) * 0.25 * (t / t[-1]) ** 1.5
        x = x + tone
        return x / (np.abs(x).max() + 1e-9) * 0.6
    if kind == "hit":
        n = int(SR * 0.9)
        t = np.arange(n) / SR
        f = 55 + 120 * np.exp(-t * 18)
        body = np.sin(2 * np.pi * np.cumsum(f) / SR) * _env(n, 0.002, 0.32)
        snap = _lp(rng.standard_normal(n), 3000) * _env(n, 0.001, 0.05)
        x = np.tanh(1.6 * (body + 0.5 * snap))
        return x / (np.abs(x).max() + 1e-9) * 0.75
    raise SystemExit(f"unknown sfx {kind}")


def synth_music(mood: str, dur: float, bpm: float) -> np.ndarray:
    """Tasteful minimal beds: chord pads + soft kick/hat, arranged in 8-bar phrases."""
    rng = np.random.default_rng(11)
    n = int(SR * dur)
    t = np.arange(n) / SR
    beat = 60.0 / bpm
    progs = {
        "calm-pulse": [[57, 60, 64, 67], [53, 57, 60, 64], [48, 52, 55, 59], [55, 59, 62, 65]],
        "warm-lofi": [[50, 53, 57, 60], [55, 59, 62, 65], [48, 52, 55, 59], [45, 48, 52, 55]],
        "driving": [[52, 55, 59, 64], [48, 52, 55, 60], [55, 59, 62, 67], [50, 54, 57, 62]],
        "tension": [[45, 48, 52, 56], [46, 49, 53, 56], [45, 48, 51, 55], [44, 48, 51, 55]],
    }
    prog = progs.get(mood, progs["calm-pulse"])
    out = np.zeros(n)
    bar = beat * 4
    # pads
    for b in range(int(math.ceil(dur / bar)) + 1):
        chord = prog[b % len(prog)]
        s0 = int(b * bar * SR)
        s1 = min(n, int((b + 1) * bar * SR) + int(0.3 * SR))
        if s0 >= n:
            break
        tt = np.arange(s1 - s0) / SR
        env = np.minimum(1, tt / 0.6) * np.minimum(1, np.maximum(0, (s1 - s0) / SR - tt) / 0.5)
        seg = np.zeros(s1 - s0)
        for m in chord:
            f = 440 * 2 ** ((m - 69) / 12)
            for det in (-0.12, 0.12):
                ff = f * 2 ** (det / 12)
                seg += np.sin(2 * np.pi * ff * tt) + 0.3 * np.sin(2 * np.pi * 2 * ff * tt)
        out[s0:s1] += seg * env * 0.035
    # bass on chord roots
    for b in range(int(math.ceil(dur / beat))):
        root = prog[(b // 4) % len(prog)][0] - 12
        f = 440 * 2 ** ((root - 69) / 12)
        s0 = int(b * beat * SR)
        ln = min(n - s0, int(beat * 0.9 * SR))
        if ln <= 0:
            break
        tt = np.arange(ln) / SR
        out[s0:s0 + ln] += np.sin(2 * np.pi * f * tt) * _env(ln, 0.01, beat * 0.6) * (0.16 if mood != "calm-pulse" else 0.1)
    # drums (enter after the first phrase for a gentle start)
    kick_n = int(SR * 0.35)
    kt = np.arange(kick_n) / SR
    kick = np.sin(2 * np.pi * np.cumsum(45 + 90 * np.exp(-kt * 30)) / SR) * _env(kick_n, 0.001, 0.12)
    hat_n = int(SR * 0.06)
    hat = (rng.standard_normal(hat_n) - _lp(rng.standard_normal(hat_n), 6000)) * _env(hat_n, 0.0005, 0.018)
    drum_level = {"calm-pulse": 0.18, "warm-lofi": 0.3, "driving": 0.45, "tension": 0.22}.get(mood, 0.25)
    steps = int(dur / (beat / 2))
    for s in range(steps):
        pos = int(s * beat / 2 * SR)
        if s < 16 and mood != "driving":
            continue
        swing = int(0.02 * SR) if (mood == "warm-lofi" and s % 2) else 0
        p = pos + swing
        if s % 2 == 0 and (mood == "driving" or (s // 2) % 4 in (0, 2)):
            ln = min(kick_n, n - p)
            if ln > 0:
                out[p:p + ln] += kick[:ln] * drum_level
        ln = min(hat_n, n - p)
        if ln > 0:
            out[p:p + ln] += hat[:ln] * drum_level * (0.35 if s % 2 else 0.18)
    # master: gentle fade in/out, soft clip
    fade = np.minimum(1, t / 1.5) * np.minimum(1, (dur - t) / 2.0)
    out = np.tanh(out * 1.4) * fade
    return out / (np.abs(out).max() + 1e-9) * 0.8


def write_audio(x: np.ndarray, out: str) -> None:
    pcm = (np.clip(x, -1, 1) * 32767).astype(np.int16)
    stereo = np.stack([pcm, pcm], 1).tobytes()
    codec = ["-c:a", "aac", "-b:a", "192k"] if out.endswith((".m4a", ".aac", ".mp4")) else []
    r = subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ar", str(SR), "-ac", "2", "-i", "-", *codec, out], input=stereo, capture_output=True)
    if r.returncode != 0:
        raise SystemExit(r.stderr.decode(errors="ignore")[:400])


# ──────────────────────────────────────────────────────────────────── main ──

def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("probe"); p.add_argument("file")
    p = sub.add_parser("prepare"); p.add_argument("file"); p.add_argument("--out", required=True)
    p = sub.add_parser("analyze"); p.add_argument("file"); p.add_argument("--out", required=True); p.add_argument("--asset-id", default="")
    p.add_argument("--transcribe", action="store_true"); p.add_argument("--ocr", action="store_true")
    p = sub.add_parser("transcribe"); p.add_argument("file"); p.add_argument("--out", required=True)
    p = sub.add_parser("enhance"); p.add_argument("file"); p.add_argument("--out", required=True)
    p = sub.add_parser("synth"); p.add_argument("kind"); p.add_argument("--out", required=True)
    p.add_argument("--duration", type=float, default=None); p.add_argument("--bpm", type=float, default=96); p.add_argument("--mood", default="calm-pulse")
    p = sub.add_parser("selftest")
    a = ap.parse_args()

    if a.cmd == "probe":
        print(json.dumps(probe(a.file)))
    elif a.cmd == "prepare":
        prepare(a.file, Path(a.out))
    elif a.cmd == "analyze":
        analyze(a.file, Path(a.out), a.asset_id, a.transcribe, a.ocr)
    elif a.cmd == "transcribe":
        tr = transcribe_array(decode_audio(a.file))
        Path(a.out).write_text(json.dumps(tr))
    elif a.cmd == "enhance":
        enhance(a.file, a.out)
    elif a.cmd == "synth":
        if a.kind == "music":
            write_audio(synth_music(a.mood, a.duration or 30, a.bpm), a.out)
        else:
            write_audio(synth_sfx(a.kind, a.duration), a.out)
    elif a.cmd == "selftest":
        mods = {}
        for m in ("cv2", "faster_whisper", "rapidocr_onnxruntime", "pocketsphinx"):
            try:
                __import__(m); mods[m] = "ok"
            except Exception as e:
                mods[m] = f"missing ({e.__class__.__name__})"
        mods["yunet_model"] = "ok" if (MODELS_DIR / "face_detection_yunet_2023mar.onnx").exists() else "missing"
        wdir = MODELS_DIR / "whisper"
        mods["whisper_model_cache"] = "present" if wdir.exists() and any(wdir.iterdir()) else "not downloaded yet"
        print(json.dumps(mods))


if __name__ == "__main__":
    main()
