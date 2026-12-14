"""
Chroma-key despilling, part decomposition, multi-scale auto-alignment against master_cutout.png,
and rig.json generation for the Red-Haired Peony Qipao zero-SDK WebGL2 Live2D Studio.
"""

import json
import math
import os
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "assets" / "raw_parts"
SRC_DIR = ROOT / "assets" / "source"
PARTS_DIR = ROOT / "public" / "parts"
SCRATCH_DIR = Path(r"C:\Users\elated\.gemini\antigravity\brain\a33fb206-5af4-4639-ab34-1bf0621ce3d3\scratch")

PARTS_DIR.mkdir(parents=True, exist_ok=True)
SCRATCH_DIR.mkdir(parents=True, exist_ok=True)

CANVAS_W, CANVAS_H = 1024, 1536


def chroma_key_green(img: Image.Image, preserve_teal: bool = True) -> Image.Image:
    """
    Convert a solid #00FF00 chroma-key green JPEG/PNG into clean anti-aliased RGBA
    with green spill suppression while preserving dark teal/cyan fabrics & leaves.
    """
    rgb = np.asarray(img.convert("RGB"), dtype=np.float32)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]

    # Keying metric: chroma green has high G and much lower R and B (Hue ~120 deg)
    # Teal fabrics have B ~= G (and much lower G overall), so g - max(r, b) is <= 15 for teal.
    max_rb = np.maximum(r, b)
    green_excess = g - max_rb

    # Smooth alpha matte based on green excess & green intensity
    # Pure green bg: r~0, g~255, b~0 => green_excess ~ 255
    # JPEG anti-aliased edge: green_excess in [22..95]
    low_t = 24.0 if preserve_teal else 12.0
    high_t = 82.0 if preserve_teal else 54.0

    # Also protect very dark shadows/lineart (where g < 65) from false keying
    alpha_green = 1.0 - np.clip((green_excess - low_t) / (high_t - low_t), 0.0, 1.0)
    # Extra protection for teal hues where B is fairly close to G and G < 175
    if preserve_teal:
        is_teal = (b > 35.0) & ((g - b) < 38.0) & (g < 185.0)
        alpha_green = np.where(is_teal, 1.0, alpha_green)

    # Very bright pure green fringe suppression
    hard_bg = (g > 140.0) & (green_excess > 75.0)
    alpha = np.where(hard_bg, 0.0, alpha_green)

    # Remove tiny JPEG compression specks in the background
    alpha = np.where(alpha < 0.06, 0.0, alpha)

    # Green despill on edge / semi-transparent pixels & slight green/yellow tint
    spill_mask = (green_excess > 4.0) & (alpha > 0.0)
    if preserve_teal:
        spill_mask = spill_mask & (~((b > 35.0) & ((g - b) < 35.0) & (g < 180.0)))

    # On non-teal layers (hair/skin/lips/eyes), aggressively suppress green > max(r, b) and yellow-green fringes
    if not preserve_teal:
        g_limit = np.minimum(max_rb, 0.72 * r + 0.28 * b + 14.0)
        g_despilled = np.where(spill_mask & (alpha < 0.995), np.minimum(g, g_limit), g)
    else:
        g_despilled = np.where(spill_mask & (alpha < 0.995), np.minimum(g, max_rb + 2.0), g)

    # 3x3 neighborhood check for 1-2px boundary pixels to eliminate green/yellow JPEG edge halos
    pad_a = np.pad(alpha, 1, mode="edge")
    min_nb = np.minimum.reduce([
        pad_a[:-2, :-2], pad_a[:-2, 1:-1], pad_a[:-2, 2:],
        pad_a[1:-1, :-2], pad_a[1:-1, 2:],
        pad_a[2:, :-2], pad_a[2:, 1:-1], pad_a[2:, 2:],
    ])
    near_edge = (min_nb < 0.85) & (alpha > 0.0)
    if preserve_teal:
        near_edge = near_edge & (~((b > 35.0) & ((g - b) < 35.0) & (g < 180.0))) & (green_excess > 8.0)
        g_despilled = np.where(near_edge, np.minimum(g_despilled, max_rb), g_despilled)
    else:
        # On warm orange hair / pale skin edges, clamp G strictly when G exceeds neutral warmth
        g_edge_cap = np.minimum(max_rb, 0.62 * r + 0.38 * b + 6.0)
        g_despilled = np.where(near_edge & (g > g_edge_cap), g_edge_cap, g_despilled)

    # Un-premultiply green tint on semi-transparent edges for clean compositing
    safe_a = np.maximum(alpha, 0.18)
    r_out = np.where((alpha > 0.0) & (alpha < 0.92), np.clip(r / safe_a, 0, 255), r)
    b_out = np.where((alpha > 0.0) & (alpha < 0.92), np.clip(b / safe_a, 0, 255), b)
    if preserve_teal:
        g_out = np.where((alpha > 0.0) & (alpha < 0.92), np.clip(np.minimum(g_despilled, np.maximum(r_out, b_out) * 1.02), 0, 255), g_despilled)
    else:
        g_out = np.where((alpha > 0.0) & (alpha < 0.92), np.clip(np.minimum(g_despilled, 0.65 * r_out + 0.35 * b_out + 6.0), 0, 255), g_despilled)

    rgba = np.stack([r_out, g_out, b_out, alpha * 255.0], axis=-1)
    out = Image.fromarray(np.clip(rgba, 0, 255).astype(np.uint8), mode="RGBA")
    return out


def keep_largest_components(rgba_img: Image.Image, min_pixels: int = 120) -> Image.Image:
    """Remove tiny disconnected JPEG artifact specks using connected components via BFS/NumPy."""
    arr = np.asarray(rgba_img).copy()
    mask = arr[..., 3] > 20
    # Fast downsample check or simple morphological opening on tiny specks:
    # Use PIL MinFilter/MaxFilter to detect isolated 1-2px specks
    a_im = Image.fromarray((mask.astype(np.uint8) * 255))
    opened = a_im.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.MaxFilter(3))
    opened_m = np.asarray(opened) > 0
    # Dilate opened mask by 3px so fine hair tips attached to main body are kept!
    keep = np.asarray(opened.filter(ImageFilter.MaxFilter(7))) > 0
    arr[..., 3] = np.where(keep, arr[..., 3], 0)
    return Image.fromarray(arr, mode="RGBA")


def edge_map(im: Image.Image, scale_down: int = 2) -> np.ndarray:
    """Compute Sobel-like gradient magnitude of grayscale image weighted by alpha."""
    w, h = im.size[0] // scale_down, im.size[1] // scale_down
    small = im.resize((w, h), Image.Resampling.BILINEAR)
    arr = np.asarray(small, dtype=np.float32)
    lum = 0.299 * arr[..., 0] + 0.587 * arr[..., 1] + 0.114 * arr[..., 2]
    a = arr[..., 3] / 255.0
    gx = np.abs(np.diff(lum, axis=1, prepend=lum[:, :1]))
    gy = np.abs(np.diff(lum, axis=0, prepend=lum[:1, :]))
    mag = np.hypot(gx, gy) * a
    return mag


def align_part_to_master(
    part_rgba: Image.Image,
    master_rgba: Image.Image,
    search_scales=(0.96, 0.98, 0.99, 1.0, 1.01, 1.02, 1.04),
    max_shift: int = 60,
    region_box=None,
):
    """
    Multi-scale normalized cross-correlation alignment against master_cutout.png.
    Returns (aligned_full_canvas_rgba, info_dict).
    """
    # Resize part to master canvas size first
    part_base = part_rgba.resize((CANVAS_W, CANVAS_H), Image.Resampling.LANCZOS)
    part_arr = np.asarray(part_base)
    ys, xs = np.where(part_arr[..., 3] > 40)
    if len(xs) == 0:
        return part_base, {"scale": 1.0, "dx": 0, "dy": 0, "score": 0.0}

    cx = float(xs.mean())
    cy = float(ys.mean())

    # Downsample by 2 for fast accurate NCC search (512 x 768)
    ds = 2
    m_small = master_rgba.resize((CANVAS_W // ds, CANVAS_H // ds), Image.Resampling.BILINEAR)
    m_arr = np.asarray(m_small, dtype=np.float32)
    m_lum = (0.299 * m_arr[..., 0] + 0.587 * m_arr[..., 1] + 0.114 * m_arr[..., 2]) / 255.0
    m_edge = edge_map(master_rgba, ds) / 255.0
    m_alpha = m_arr[..., 3] / 255.0
    m_feat = m_lum * m_alpha + 1.5 * m_edge

    best = (-1e9, 1.0, 0, 0)
    shift_ds = max_shift // ds

    for sc in search_scales:
        # Scale part around its centroid
        sw = max(1, int(round(CANVAS_W * sc)))
        sh = max(1, int(round(CANVAS_H * sc)))
        scaled = part_base.resize((sw, sh), Image.Resampling.BILINEAR)
        canvas = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
        ox = int(round(cx - cx * sc))
        oy = int(round(cy - cy * sc))
        canvas.paste(scaled, (ox, oy))

        p_small = canvas.resize((CANVAS_W // ds, CANVAS_H // ds), Image.Resampling.BILINEAR)
        p_arr = np.asarray(p_small, dtype=np.float32)
        p_a = p_arr[..., 3] / 255.0
        p_mask = p_a > 0.25
        if p_mask.sum() < 50:
            continue

        py, px = np.where(p_mask)
        y0, y1 = max(0, py.min()), min(p_arr.shape[0], py.max() + 1)
        x0, x1 = max(0, px.min()), min(p_arr.shape[1], px.max() + 1)
        if region_box is not None:
            rx0, ry0, rx1, ry1 = [v // ds for v in region_box]
            x0, y0 = max(x0, rx0), max(y0, ry0)
            x1, y1 = min(x1, rx1), min(y1, ry1)
            if x1 <= x0 + 5 or y1 <= y0 + 5:
                continue

        p_lum = (0.299 * p_arr[y0:y1, x0:x1, 0] + 0.587 * p_arr[y0:y1, x0:x1, 1] + 0.114 * p_arr[y0:y1, x0:x1, 2]) / 255.0
        p_edge = edge_map(canvas, ds)[y0:y1, x0:x1] / 255.0
        w_mask = p_a[y0:y1, x0:x1]
        p_feat = (p_lum * w_mask + 1.5 * p_edge)

        # Normalize template inside mask
        w_sum = w_mask.sum() + 1e-6
        p_mean = (p_feat * w_mask).sum() / w_sum
        p_zero = (p_feat - p_mean) * w_mask
        p_norm = np.sqrt((p_zero ** 2).sum()) + 1e-6

        # Coarse step 2px, then fine 1px around best
        local_best = (-1e9, 0, 0)
        for dy in range(-shift_ds, shift_ds + 1, 2):
            my0, my1 = y0 + dy, y1 + dy
            if my0 < 0 or my1 > m_feat.shape[0]:
                continue
            for dx in range(-shift_ds, shift_ds + 1, 2):
                mx0, mx1 = x0 + dx, x1 + dx
                if mx0 < 0 or mx1 > m_feat.shape[1]:
                    continue
                patch = m_feat[my0:my1, mx0:mx1]
                m_mean = (patch * w_mask).sum() / w_sum
                m_zero = (patch - m_mean) * w_mask
                m_norm = np.sqrt((m_zero ** 2).sum()) + 1e-6
                score = float((p_zero * m_zero).sum() / (p_norm * m_norm))
                if score > local_best[0]:
                    local_best = (score, dx, dy)

        # Fine refine +/-2px
        _, bdx, bdy = local_best
        for dy in range(bdy - 2, bdy + 3):
            my0, my1 = y0 + dy, y1 + dy
            if my0 < 0 or my1 > m_feat.shape[0]:
                continue
            for dx in range(bdx - 2, bdx + 3):
                mx0, mx1 = x0 + dx, x1 + dx
                if mx0 < 0 or mx1 > m_feat.shape[1]:
                    continue
                patch = m_feat[my0:my1, mx0:mx1]
                m_mean = (patch * w_mask).sum() / w_sum
                m_zero = (patch - m_mean) * w_mask
                m_norm = np.sqrt((m_zero ** 2).sum()) + 1e-6
                score = float((p_zero * m_zero).sum() / (p_norm * m_norm))
                if score > best[0]:
                    best = (score, sc, dx * ds, dy * ds)

    score, sc, dx, dy = best
    sw = max(1, int(round(CANVAS_W * sc)))
    sh = max(1, int(round(CANVAS_H * sc)))
    scaled = part_base.resize((sw, sh), Image.Resampling.LANCZOS)
    final_canvas = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
    ox = int(round(cx - cx * sc + dx))
    oy = int(round(cy - cy * sc + dy))
    final_canvas.paste(scaled, (ox, oy))
    return final_canvas, {"scale": round(sc, 4), "dx": int(dx), "dy": int(dy), "score": round(score, 4)}


def crop_and_save(canvas_rgba: Image.Image, filename: str, pad: int = 8):
    """Crop full-canvas RGBA to tight bounding box with padding and return metadata."""
    arr = np.asarray(canvas_rgba)
    ys, xs = np.where(arr[..., 3] > 6)
    if len(xs) == 0:
        raise ValueError(f"Empty alpha for {filename}")
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(CANVAS_W, int(xs.max()) + 1 + pad)
    y1 = min(CANVAS_H, int(ys.max()) + 1 + pad)
    cropped = canvas_rgba.crop((x0, y0, x1, y1))
    out_path = PARTS_DIR / filename
    cropped.save(out_path, format="PNG", optimize=True)
    return {"file": f"parts/{filename}", "x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0}


def apply_polygon_mask(img: Image.Image, polygon_pts, feather: float = 2.0, invert: bool = False) -> Image.Image:
    """Multiply image alpha by a feathered polygon mask."""
    mask = Image.new("L", img.size, 255 if invert else 0)
    draw = ImageDraw.Draw(mask)
    draw.polygon(polygon_pts, fill=0 if invert else 255)
    if feather > 0:
        mask = mask.filter(ImageFilter.GaussianBlur(radius=feather))
    arr = np.asarray(img).copy()
    m = np.asarray(mask, dtype=np.float32) / 255.0
    arr[..., 3] = np.clip(arr[..., 3].astype(np.float32) * m, 0, 255).astype(np.uint8)
    return Image.fromarray(arr, mode="RGBA")


def crop_quadrant_tight(sheet_rgba: Image.Image, box):
    sub = sheet_rgba.crop(box)
    arr = np.asarray(sub)
    ys, xs = np.where(arr[..., 3] > 15)
    if len(xs) == 0:
        return sub
    pad = 6
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(sub.size[0], int(xs.max()) + 1 + pad)
    y1 = min(sub.size[1], int(ys.max()) + 1 + pad)
    return sub.crop((x0, y0, x1, y1))


def main():
    print("=== Loading Master Cutout & Background ===")
    master = Image.open(SRC_DIR / "master_cutout.png").convert("RGBA")
    assert master.size == (CANVAS_W, CANVAS_H), f"Unexpected master size: {master.size}"

    # Save master & original bg into public/parts for overlay calibration & bg toggle
    master.save(PARTS_DIR / "00_master_reference.png", format="PNG", optimize=True)
    orig_bg = Image.open(SRC_DIR / "original_bg.jpg").convert("RGB").resize((CANVAS_W, CANVAS_H), Image.Resampling.LANCZOS)
    orig_bg.save(PARTS_DIR / "01_bg_peony.jpg", format="JPEG", quality=92)

    align_report = {}

    # 1. Chroma-key raw NB3 layers
    print("=== Chroma-Keying & Despilling NB3 Raw Layers ===")
    raw_head = keep_largest_components(chroma_key_green(Image.open(RAW_DIR / "01_clean_face_head.jpg"), preserve_teal=False))
    raw_body = keep_largest_components(chroma_key_green(Image.open(RAW_DIR / "02_clean_torso_body.jpg"), preserve_teal=True))
    raw_hair_back = keep_largest_components(chroma_key_green(Image.open(RAW_DIR / "03_hair_back.jpg"), preserve_teal=False))
    raw_bangs = keep_largest_components(chroma_key_green(Image.open(RAW_DIR / "04_hair_bangs_front.jpg"), preserve_teal=False))
    raw_ornaments = keep_largest_components(chroma_key_green(Image.open(RAW_DIR / "05_peony_and_earring.jpg"), preserve_teal=True))
    raw_fg_hand = keep_largest_components(chroma_key_green(Image.open(RAW_DIR / "06_fg_hand_sleeve.jpg"), preserve_teal=True))
    raw_facial_sheet = chroma_key_green(Image.open(RAW_DIR / "07_facial_parts_sheet.jpg"), preserve_teal=False)

    # 2. Multi-scale Auto-Alignment against master_cutout.png
    #    For heavily inpainted layers (head, hair_back), align strictly on visible landmark regions (ear/jaw for head)
    #    or lock native 1.0x registration when confidence < 0.45 so inpainting never causes drift!
    print("=== Running Multi-Scale Auto-Alignment ===")
    al_body, align_report["body"] = align_part_to_master(raw_body, master, search_scales=(0.99, 1.0, 1.01), max_shift=24)
    # Align head specifically using the visible ear + cheek + jawline landmark box (410..560, 265..460)
    al_head, align_report["head"] = align_part_to_master(
        raw_head, master,
        search_scales=(0.98, 0.99, 1.0, 1.01, 1.02),
        max_shift=30,
        region_box=(410, 265, 580, 470),
    )
    if align_report["head"]["score"] < 0.45:
        al_head = raw_head.resize((CANVAS_W, CANVAS_H), Image.Resampling.LANCZOS)
        align_report["head"] = {"scale": 1.0, "dx": 0, "dy": 0, "score": align_report["head"]["score"], "fallback": "native_1.0x"}

    # Hair back was generated directly at exact 2K pixel coordinates from Flow; check tight search around 0
    al_hair_back, align_report["hair_back"] = align_part_to_master(
        raw_hair_back, master,
        search_scales=(0.99, 1.0, 1.01),
        max_shift=16,
        region_box=(300, 220, 440, 460),
    )
    if align_report["hair_back"]["score"] < 0.40:
        al_hair_back = raw_hair_back.resize((CANVAS_W, CANVAS_H), Image.Resampling.LANCZOS)
        align_report["hair_back"] = {"scale": 1.0, "dx": 0, "dy": 0, "score": align_report["hair_back"]["score"], "fallback": "native_1.0x"}

    al_bangs, align_report["bangs"] = align_part_to_master(raw_bangs, master, search_scales=(0.99, 1.0, 1.01), max_shift=24)
    al_ornaments, align_report["ornaments"] = align_part_to_master(raw_ornaments, master, search_scales=(0.99, 1.0, 1.01), max_shift=24)
    al_fg_hand, align_report["fg_hand"] = align_part_to_master(raw_fg_hand, master, search_scales=(0.99, 1.0, 1.01), max_shift=24)

    for k, v in align_report.items():
        print(f"  Aligned {k:12s}: scale={v['scale']}, dx={v['dx']:+d}, dy={v['dy']:+d}, score={v['score']}")

    # 3. Split Body into 4 parallax/breathing sub-layers cleanly (overlapping edges so no gaps during breathing!)
    #  - 03_left_sleeve_arm: left resting arm & embroidered sleeve (x < 335, y > 530)
    #  - 04_torso_qipao: upper red qipao & standing Mandarin collar (everything above skirt diagonal)
    #  - 05_skirt_pleated: dark teal pleated skirt (x 295..980, y 610..1240)
    #  - 06_legs_heels: legs & black Mary Jane heels (x 355..850, y 970..1536)
    left_sleeve_poly = [(0, 535), (210, 535), (305, 650), (315, 920), (340, 1280), (310, 1480), (240, 1536), (0, 1536)]
    skirt_poly = [(695, 605), (845, 645), (985, 860), (960, 1135), (735, 1230), (490, 1140), (385, 1340), (295, 1420), (295, 1080), (455, 860), (575, 680)]
    legs_poly = [(500, 1000), (835, 980), (835, 1536), (360, 1536), (360, 1210)]

    part_left_sleeve = apply_polygon_mask(al_body, left_sleeve_poly, feather=3.0, invert=False)
    part_legs_heels = apply_polygon_mask(al_body, legs_poly, feather=2.5, invert=False)
    part_skirt = apply_polygon_mask(al_body, skirt_poly, feather=2.5, invert=False)
    # Torso keeps full qipao & slight underlap behind skirt and sleeve so zero seams ever open!
    part_torso = apply_polygon_mask(al_body, [(375, 1200), (860, 1050), (990, 1536), (350, 1536)], feather=4.0, invert=True)

    # 4. Split Neck & Head cleanly (with overlap under jaw so head tilt never reveals a gap!)
    neck_poly = [(290, 395), (575, 420), (595, 620), (290, 620)]
    head_poly = [(330, 105), (765, 105), (765, 515), (560, 520), (455, 465), (370, 405)]
    part_neck = apply_polygon_mask(al_head, neck_poly, feather=4.0, invert=False)
    part_head_face = apply_polygon_mask(al_head, head_poly, feather=3.5, invert=False)

    # 5. Split Ornaments into 3 independent physics layers:
    #    - Peony Flower (red petals)
    #    - Teal Silk Ribbon Bow (dark teal fabric below peony)
    #    - Red Tassel Earring (below y=342)
    orn_arr = np.asarray(al_ornaments)
    H_idx, W_idx = np.ogrid[:CANVAS_H, :CANVAS_W]
    # Earring is strictly below y=340 and x in [420..515]
    earring_mask = (H_idx >= 340) & (W_idx >= 415) & (W_idx <= 525)
    earring_arr = orn_arr.copy()
    earring_arr[..., 3] = np.where(earring_mask, earring_arr[..., 3], 0)
    part_earring = Image.fromarray(earring_arr, mode="RGBA")

    top_orn_arr = orn_arr.copy()
    top_orn_arr[..., 3] = np.where(~earring_mask, top_orn_arr[..., 3], 0)
    # Separate teal ribbon (B > R + 8 or lower hanging tail y > 258) from crimson peony flower
    r_o = top_orn_arr[..., 0].astype(np.float32)
    g_o = top_orn_arr[..., 1].astype(np.float32)
    b_o = top_orn_arr[..., 2].astype(np.float32)
    is_ribbon = ((b_o > r_o + 5) & (b_o > 25)) | ((H_idx > 262) & (W_idx < 565)) | ((H_idx > 218) & (W_idx < 425))
    # Dilate ribbon slightly underneath peony so zero seam when peony bounces!
    ribbon_m_im = Image.fromarray((is_ribbon.astype(np.uint8) * 255)).filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(1.0))
    ribbon_w = np.asarray(ribbon_m_im, dtype=np.float32) / 255.0

    peony_arr = top_orn_arr.copy()
    peony_arr[..., 3] = np.clip(peony_arr[..., 3].astype(np.float32) * (1.0 - np.where(is_ribbon, 0.95, 0.0)), 0, 255).astype(np.uint8)
    ribbon_arr = top_orn_arr.copy()
    ribbon_arr[..., 3] = np.clip(ribbon_arr[..., 3].astype(np.float32) * ribbon_w, 0, 255).astype(np.uint8)

    part_peony = Image.fromarray(peony_arr, mode="RGBA")
    part_ribbon = Image.fromarray(ribbon_arr, mode="RGBA")

    # 6. Prepare Facial Expression Parts (from master_cutout.png + 07_facial_parts_sheet.jpg)
    #    Let's extract crisp sclera mask + iris + upper lashes + eyebrow + closed/open mouth + far eye!
    #    Exact coordinates verified on head_grid.png (1024x1536):
    #    Right Eye (hero eye): center ~(624, 338), tilted ~34 deg clockwise
    #    Far Left Eye: ~(685, 426)
    #    Mouth (glossy red lips): center ~(630, 456), box (600, 428, 662, 484)
    #    Eyebrow: ~(622, 294)

    # 6a. Eye Sclera (clean narrow sultry almond eye-white matching master_cutout right eye opening!)
    sclera_canvas = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
    ds_draw = ImageDraw.Draw(sclera_canvas)
    # Exact narrow tilted almond contour matching master_cutout.png (588,308) -> (658,360)
    sclera_pts = [
        (594, 314), (614, 319), (632, 330), (648, 344), (656, 358),
        (648, 360), (632, 351), (615, 340), (602, 327)
    ]
    ds_draw.polygon(sclera_pts, fill=(242, 232, 234, 255))
    # Subtle warm upper-eyelid shadow band inside sclera
    ds_draw.polygon([(594, 314), (614, 319), (632, 330), (648, 344), (656, 358), (648, 349), (630, 335), (611, 323)], fill=(214, 182, 186, 255))
    sclera_canvas = sclera_canvas.filter(ImageFilter.GaussianBlur(0.8))

    # 6b. Extract 4 quadrants from 07_facial_parts_sheet.jpg (1024x1024)
    q_iris = crop_quadrant_tight(raw_facial_sheet, (0, 0, 512, 512))
    q_lash = crop_quadrant_tight(raw_facial_sheet, (512, 0, 1024, 512))
    q_mouth_open = crop_quadrant_tight(raw_facial_sheet, (0, 512, 512, 1024))
    q_brow = crop_quadrant_tight(raw_facial_sheet, (512, 512, 1024, 1024))

    # Place each facial sprite onto full canvas at exact anatomical coordinates from head_grid.png
    def place_centered(sprite: Image.Image, target_w: int, cx: int, cy: int, rotate_deg: float = 0.0) -> Image.Image:
        if abs(rotate_deg) > 0.1:
            sprite = sprite.rotate(rotate_deg, resample=Image.Resampling.BICUBIC, expand=True)
        aspect = sprite.size[1] / max(1, sprite.size[0])
        target_h = max(1, int(round(target_w * aspect)))
        resized = sprite.resize((target_w, target_h), Image.Resampling.LANCZOS)
        c = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
        c.paste(resized, (int(round(cx - target_w / 2)), int(round(cy - target_h / 2))), resized)
        return c

    part_iris = place_centered(q_iris, target_w=30, cx=623, cy=333, rotate_deg=-26)
    part_lash = place_centered(q_lash, target_w=96, cx=625, cy=329, rotate_deg=-15)
    part_brow = place_centered(q_brow, target_w=86, cx=634, cy=298, rotate_deg=-15)
    part_mouth_open = place_centered(q_mouth_open, target_w=54, cx=630, cy=457, rotate_deg=-4)

    # 6c. Extract neutral/closed glossy red lips directly from master_cutout.png (red chroma isolation inside lip bbox!)
    m_arr = np.asarray(master).copy()
    lip_canvas = np.zeros_like(m_arr)
    lx0, ly0, lx1, ly1 = 598, 430, 662, 484
    sub_lip = m_arr[ly0:ly1, lx0:lx1].astype(np.float32)
    # Lips are saturated warm red/coral vs pale porcelain skin (r~240, g~235, b~235)
    redness = sub_lip[..., 0] - np.maximum(sub_lip[..., 1], sub_lip[..., 2])
    darkness = 235.0 - sub_lip[..., 1]  # mouth interior shadow
    lip_alpha = np.clip(np.maximum((redness - 24.0) / 36.0, (darkness - 90.0) / 60.0), 0.0, 1.0)
    # Restrict to ellipse inside lip box
    yy, xx = np.ogrid[ly0:ly1, lx0:lx1]
    ell = ((xx - 629.0) / 29.0) ** 2 + ((yy - 457.0) / 23.0) ** 2
    lip_alpha *= np.clip((1.15 - ell) / 0.3, 0.0, 1.0)
    sub_lip[..., 3] = np.clip(lip_alpha * 255.0, 0, 255)
    lip_canvas[ly0:ly1, lx0:lx1] = sub_lip.astype(np.uint8)
    part_mouth_closed = Image.fromarray(lip_canvas, mode="RGBA")

    # 6d. Extract far-side left eye eyelashes directly from master_cutout.png (dark lashes at x:658..708, y:405..462)
    far_canvas = np.zeros_like(m_arr)
    fx0, fy0, fx1, fy1 = 656, 404, 706, 462
    sub_far = m_arr[fy0:fy1, fx0:fx1].astype(np.float32)
    lum_far = 0.299 * sub_far[..., 0] + 0.587 * sub_far[..., 1] + 0.114 * sub_far[..., 2]
    # Dark lashes & subtle lower lid tint
    far_a = np.clip((195.0 - lum_far) / 85.0, 0.0, 1.0)
    yyf, xxf = np.ogrid[fy0:fy1, fx0:fx1]
    ell_f = ((xxf - 682.0) / 23.0) ** 2 + ((yyf - 434.0) / 25.0) ** 2
    far_a *= np.clip((1.1 - ell_f) / 0.3, 0.0, 1.0)
    sub_far[..., 3] = np.clip(far_a * 255.0, 0, 255)
    far_canvas[fy0:fy1, fx0:fx1] = sub_far.astype(np.uint8)
    part_far_eye = Image.fromarray(far_canvas, mode="RGBA")

    # 6e. Also create a clean upper-eyelid skin patch that covers the sclera smoothly during blink
    eyelid_skin_canvas = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
    ed_draw = ImageDraw.Draw(eyelid_skin_canvas)
    # Slightly larger than sclera, matches pale blush skin color of her upper lid
    lid_pts = [
        (582, 304), (612, 305), (636, 316), (656, 334), (668, 358),
        (654, 372), (632, 365), (612, 352), (595, 336), (582, 318)
    ]
    ed_draw.polygon(lid_pts, fill=(244, 224, 222, 255))
    eyelid_skin_canvas = eyelid_skin_canvas.filter(ImageFilter.GaussianBlur(2.5))

    # 7. Save all 18 cropped transparent PNG parts + construct rig.json!
    print("=== Saving 18 Aligned Transparent Live2D Parts ===")
    layer_defs = [
        # id, name, image, zIndex, parent, pivot(x,y), meshDiv(nx,ny), motionType, physics, extra
        ("hair_back", "后发与发髻", al_hair_back, 10, "head", (495, 345), (10, 10), "hair_back", {"stiffness": 58, "damping": 7.5, "amp": 1.15, "bend": 14.0}, {"parallax": -0.55}),
        ("left_sleeve", "左侧搭地绣花袖", part_left_sleeve, 20, "torso", (255, 620), (8, 10), "sleeve_left", {"stiffness": 42, "damping": 8.0, "amp": 0.45, "bend": 5.0}, {"parallax": -0.15}),
        ("legs_heels", "双腿与黑漆皮鞋", part_legs_heels, 25, "root", (585, 1340), (6, 6), "anchor", None, {"parallax": 0.05}),
        ("torso_qipao", "红色牡丹旗袍躯干", part_torso, 36, "torso", (460, 780), (8, 8), "torso", None, {"parallax": 0.0}),
        ("skirt_pleated", "墨绿百褶裙", part_skirt, 42, "torso", (620, 880), (8, 8), "skirt", {"stiffness": 48, "damping": 8.5, "amp": 0.35, "bend": 4.0}, {"parallax": 0.22}),
        ("neck", "颈部与立领衔接", part_neck, 32, "torso", (475, 495), (6, 6), "neck", None, {"parallax": 0.10}),
        ("head_face", "头部与脸庞基底", part_head_face, 50, "head", (495, 425), (8, 8), "head", None, {"parallax": 0.25}),
        ("eye_sclera", "右眼眼白（Stencil遮罩）", sclera_canvas, 54, "head", (624, 338), (6, 6), "eye_sclera", None, {"parallax": 0.32, "isStencilMask": True}),
        ("eye_iris", "赤红渐变虹膜瞳孔", part_iris, 56, "head", (623, 336), (4, 4), "eye_iris", None, {"parallax": 0.38, "clipToStencil": True}),
        ("eye_lid_cover", "上眼睑闭眼肤色层", eyelid_skin_canvas, 57, "head", (624, 336), (6, 6), "eye_lid_cover", None, {"parallax": 0.33, "clipToStencil": True}),
        ("eye_lash_upper", "上睫毛与眼线", part_lash, 59, "head", (626, 329), (8, 4), "eye_lash", None, {"parallax": 0.35}),
        ("eye_far_lash", "远侧左眼睫毛", part_far_eye, 59, "head", (682, 434), (4, 4), "eye_far", None, {"parallax": 0.38}),
        ("eyebrow", "橘红柳叶眉", part_brow, 61, "head", (634, 300), (6, 4), "eyebrow", None, {"parallax": 0.36}),
        ("mouth_closed", "光泽红唇（自然态）", part_mouth_closed, 62, "head", (630, 457), (6, 4), "mouth_closed", None, {"parallax": 0.36}),
        ("mouth_open", "光泽红唇（说话微张）", part_mouth_open, 63, "head", (630, 457), (6, 4), "mouth_open", None, {"parallax": 0.36}),
        ("earring_tassel", "红心金结流苏耳坠", part_earring, 68, "head", (464, 352), (6, 12), "pendulum", {"stiffness": 95, "damping": 4.2, "amp": 1.8, "bend": 12.0}, {"parallax": 0.34}),
        ("hair_bangs", "橘红前刘海与碎发", al_bangs, 72, "head", (645, 200), (12, 12), "hair_front", {"stiffness": 76, "damping": 6.0, "amp": 1.35, "bend": 18.0}, {"parallax": 0.45}),
        ("teal_ribbon", "墨青丝带蝴蝶结", part_ribbon, 75, "head", (470, 232), (8, 8), "ribbon", {"stiffness": 66, "damping": 5.5, "amp": 1.25, "bend": 11.0}, {"parallax": 0.42}),
        ("peony_flower", "深红牡丹花发饰", part_peony, 78, "head", (476, 205), (6, 6), "ornament", {"stiffness": 110, "damping": 6.5, "amp": 0.75, "bend": 4.0}, {"parallax": 0.50}),
        ("fg_hand_sleeve", "前景托腮玉手与右袖", al_fg_hand, 90, "torso", (855, 685), (10, 10), "fg_hand", {"stiffness": 54, "damping": 8.0, "amp": 0.4, "bend": 5.0}, {"parallax": 0.78}),
    ]

    layer_defs.sort(key=lambda item: item[3])
    rig_layers = []
    # Also render rest-pose composite to visually verify alignment against master!
    rest_comp = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))

    for idx, (lid, cname, img, z, parent, pivot, mesh, mtype, phys, extra) in enumerate(layer_defs, start=1):
        fname = f"{idx:02d}_{lid}.png"
        meta = crop_and_save(img, fname, pad=6)
        entry = {
            "id": lid,
            "name": cname,
            "file": meta["file"],
            "x": meta["x"],
            "y": meta["y"],
            "w": meta["w"],
            "h": meta["h"],
            "pivotX": pivot[0],
            "pivotY": pivot[1],
            "zIndex": z,
            "parent": parent,
            "meshX": mesh[0],
            "meshY": mesh[1],
            "motionType": mtype,
            "physics": phys,
            "visible": lid not in ("mouth_open", "eye_lid_cover"),
            "opacity": 1.0,
            "offsetX": 0,
            "offsetY": 0,
            "scaleX": 1.0,
            "scaleY": 1.0,
            "rotation": 0.0,
        }
        entry.update(extra)
        rig_layers.append(entry)

        if entry["visible"]:
            rest_comp = Image.alpha_composite(rest_comp, img)

    rig_data = {
        "characterName": "红发牡丹旗袍少女（零 SDK Live2D）",
        "canvasWidth": CANVAS_W,
        "canvasHeight": CANVAS_H,
        "masterReference": "parts/00_master_reference.png",
        "originalBackground": "parts/01_bg_peony.jpg",
        "headPivot": {"x": 495, "y": 425},
        "eyeTiltDeg": 34.0,
        "alignmentReport": align_report,
        "layers": rig_layers,
    }

    with open(ROOT / "public" / "rig.json", "w", encoding="utf-8") as f:
        json.dump(rig_data, f, ensure_ascii=False, indent=2)

    # Save side-by-side verification image (Master | Assembled Rest Pose | 50/50 Overlay)
    bg_dark = Image.new("RGBA", (CANVAS_W, CANVAS_H), (22, 24, 30, 255))
    panel_master = Image.alpha_composite(bg_dark, master)
    panel_rest = Image.alpha_composite(bg_dark, rest_comp)
    panel_blend = Image.blend(panel_master, panel_rest, 0.5)

    compare = Image.new("RGB", (CANVAS_W * 3, CANVAS_H))
    compare.paste(panel_master.convert("RGB"), (0, 0))
    compare.paste(panel_rest.convert("RGB"), (CANVAS_W, 0))
    compare.paste(panel_blend.convert("RGB"), (CANVAS_W * 2, 0))
    compare.resize((1536, 768), Image.Resampling.LANCZOS).save(SCRATCH_DIR / "verify_composite.png")

    # Zoomed face comparison (Master vs Rest)
    face_box = (300, 100, 820, 620)
    f_cmp = Image.new("RGB", (1040, 520))
    f_cmp.paste(panel_master.crop(face_box).convert("RGB"), (0, 0))
    f_cmp.paste(panel_rest.crop(face_box).convert("RGB"), (520, 0))
    f_cmp.save(SCRATCH_DIR / "verify_face.png")

    print(f"Done! Exported {len(rig_layers)} layers to {PARTS_DIR} and public/rig.json")


if __name__ == "__main__":
    main()
