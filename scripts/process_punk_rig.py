"""
Chroma-key despilling, 22-layer decomposition, multi-scale auto-alignment against master_1024.png,
and rig_punk.json generation for the Pink-Black Y2K Punk Girl zero-SDK WebGL2 Live2D Rig.
"""

import json
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "assets" / "punk" / "raw_parts"
SRC_DIR = ROOT / "assets" / "punk" / "source"
PARTS_DIR = ROOT / "public" / "parts_punk"
SCRATCH_DIR = Path(r"C:\Users\elated\.gemini\antigravity\brain\a33fb206-5af4-4639-ab34-1bf0621ce3d3\scratch")

PARTS_DIR.mkdir(parents=True, exist_ok=True)
SCRATCH_DIR.mkdir(parents=True, exist_ok=True)

CANVAS_W, CANVAS_H = 1024, 1536


def chroma_key_green_punk(img: Image.Image) -> Image.Image:
    """
    Ultra-clean #00FF00 green chroma-key & despill tuned for hot-pink / black / white / silver palette.
    Zero green exists in the punk girl palette, so we can despill aggressively for razor-sharp lineart!
    """
    rgb = np.asarray(img.convert("RGB"), dtype=np.float32)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    max_rb = np.maximum(r, b)
    green_excess = g - max_rb

    low_t = 12.0
    high_t = 54.0
    alpha = 1.0 - np.clip((green_excess - low_t) / (high_t - low_t), 0.0, 1.0)
    hard_bg = (g > 135.0) & (green_excess > 72.0)
    alpha = np.where(hard_bg, 0.0, alpha)
    alpha = np.where(alpha < 0.06, 0.0, alpha)

    # Strong despill: in pink/black/white/skin/silver, G should never exceed max(R, B) near green edges
    g_despilled = np.where((green_excess > 3.0) & (alpha > 0.0), np.minimum(g, max_rb), g)

    # 3x3 boundary despill for crisp black outlines & pink highlights
    pad_a = np.pad(alpha, 1, mode="edge")
    min_nb = np.minimum.reduce([
        pad_a[:-2, :-2], pad_a[:-2, 1:-1], pad_a[:-2, 2:],
        pad_a[1:-1, :-2], pad_a[1:-1, 2:],
        pad_a[2:, :-2], pad_a[2:, 1:-1], pad_a[2:, 2:],
    ])
    near_edge = (min_nb < 0.88) & (alpha > 0.0)
    neutral_g = 0.52 * r + 0.48 * b
    g_despilled = np.where(near_edge & (g_despilled > neutral_g + 4.0), neutral_g + 4.0, g_despilled)

    safe_a = np.maximum(alpha, 0.18)
    r_out = np.where((alpha > 0.0) & (alpha < 0.92), np.clip(r / safe_a, 0, 255), r)
    b_out = np.where((alpha > 0.0) & (alpha < 0.92), np.clip(b / safe_a, 0, 255), b)
    g_out = np.where(
        (alpha > 0.0) & (alpha < 0.92),
        np.clip(np.minimum(g_despilled, np.minimum(max_rb, 0.55 * r_out + 0.45 * b_out + 4.0)), 0, 255),
        g_despilled,
    )

    rgba = np.stack([r_out, g_out, b_out, alpha * 255.0], axis=-1)
    return Image.fromarray(np.clip(rgba, 0, 255).astype(np.uint8), mode="RGBA")


def clean_specks(rgba_img: Image.Image) -> Image.Image:
    arr = np.asarray(rgba_img).copy()
    mask = arr[..., 3] > 20
    a_im = Image.fromarray((mask.astype(np.uint8) * 255))
    opened = a_im.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.MaxFilter(3))
    keep = np.asarray(opened.filter(ImageFilter.MaxFilter(7))) > 0
    arr[..., 3] = np.where(keep, arr[..., 3], 0)
    return Image.fromarray(arr, mode="RGBA")


def edge_map(im: Image.Image, scale_down: int = 2) -> np.ndarray:
    w, h = im.size[0] // scale_down, im.size[1] // scale_down
    small = im.resize((w, h), Image.Resampling.BILINEAR)
    arr = np.asarray(small, dtype=np.float32)
    lum = 0.299 * arr[..., 0] + 0.587 * arr[..., 1] + 0.114 * arr[..., 2]
    a = arr[..., 3] / 255.0
    gx = np.abs(np.diff(lum, axis=1, prepend=lum[:, :1]))
    gy = np.abs(np.diff(lum, axis=0, prepend=lum[:1, :]))
    return np.hypot(gx, gy) * a


def align_part_to_master(part_rgba: Image.Image, master_rgba: Image.Image, search_scales=(0.99, 1.0, 1.01), max_shift: int = 24, region_box=None):
    part_base = part_rgba.resize((CANVAS_W, CANVAS_H), Image.Resampling.LANCZOS)
    part_arr = np.asarray(part_base)
    ys, xs = np.where(part_arr[..., 3] > 40)
    if len(xs) == 0:
        return part_base, {"scale": 1.0, "dx": 0, "dy": 0, "score": 0.0}
    cx, cy = float(xs.mean()), float(ys.mean())
    ds = 2
    m_small = master_rgba.resize((CANVAS_W // ds, CANVAS_H // ds), Image.Resampling.BILINEAR)
    m_arr = np.asarray(m_small, dtype=np.float32)
    m_lum = (0.299 * m_arr[..., 0] + 0.587 * m_arr[..., 1] + 0.114 * m_arr[..., 2]) / 255.0
    m_edge = edge_map(master_rgba, ds) / 255.0
    m_feat = m_lum + 1.5 * m_edge

    best = (-1e9, 1.0, 0, 0)
    shift_ds = max_shift // ds

    for sc in search_scales:
        sw, sh = max(1, int(round(CANVAS_W * sc))), max(1, int(round(CANVAS_H * sc)))
        scaled = part_base.resize((sw, sh), Image.Resampling.BILINEAR)
        canvas = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
        canvas.paste(scaled, (int(round(cx - cx * sc)), int(round(cy - cy * sc))))

        p_small = canvas.resize((CANVAS_W // ds, CANVAS_H // ds), Image.Resampling.BILINEAR)
        p_arr = np.asarray(p_small, dtype=np.float32)
        p_a = p_arr[..., 3] / 255.0
        p_mask = p_a > 0.25
        if p_mask.sum() < 40:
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
        p_feat = p_lum * w_mask + 1.5 * p_edge

        w_sum = w_mask.sum() + 1e-6
        p_mean = (p_feat * w_mask).sum() / w_sum
        p_zero = (p_feat - p_mean) * w_mask
        p_norm = np.sqrt((p_zero ** 2).sum()) + 1e-6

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
    sw, sh = max(1, int(round(CANVAS_W * sc))), max(1, int(round(CANVAS_H * sc)))
    scaled = part_base.resize((sw, sh), Image.Resampling.LANCZOS)
    final_canvas = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
    final_canvas.paste(scaled, (int(round(cx - cx * sc + dx)), int(round(cy - cy * sc + dy))))
    return final_canvas, {"scale": round(sc, 4), "dx": int(dx), "dy": int(dy), "score": round(score, 4)}


def apply_polygon_mask(img: Image.Image, polygon_pts, feather: float = 2.5, invert: bool = False) -> Image.Image:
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
    pad = 8
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(sub.size[0], int(xs.max()) + 1 + pad)
    y1 = min(sub.size[1], int(ys.max()) + 1 + pad)
    return sub.crop((x0, y0, x1, y1))


def place_centered(sprite: Image.Image, target_w: int, cx: int, cy: int, rotate_deg: float = 0.0, flip_x: bool = False) -> Image.Image:
    sp = sprite.transpose(Image.Transpose.FLIP_LEFT_RIGHT) if flip_x else sprite
    if abs(rotate_deg) > 0.1:
        sp = sp.rotate(rotate_deg, resample=Image.Resampling.BICUBIC, expand=True)
    aspect = sp.size[1] / max(1, sp.size[0])
    target_h = max(1, int(round(target_w * aspect)))
    resized = sp.resize((target_w, target_h), Image.Resampling.LANCZOS)
    c = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
    c.paste(resized, (int(round(cx - target_w / 2)), int(round(cy - target_h / 2))), resized)
    return c


def crop_and_save(canvas_rgba: Image.Image, filename: str, pad: int = 6):
    arr = np.asarray(canvas_rgba)
    ys, xs = np.where(arr[..., 3] > 6)
    if len(xs) == 0:
        raise ValueError(f"Empty alpha for {filename}")
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(CANVAS_W, int(xs.max()) + 1 + pad)
    y1 = min(CANVAS_H, int(ys.max()) + 1 + pad)
    cropped = canvas_rgba.crop((x0, y0, x1, y1))
    cropped.save(PARTS_DIR / filename, format="PNG", optimize=True)
    return {"file": f"parts_punk/{filename}", "x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0}


def main():
    print("=== Loading Pink-Black Punk Girl Master & Clean BG ===")
    master = Image.open(SRC_DIR / "master_1024.png").convert("RGBA")
    master.save(PARTS_DIR / "00_master_reference.png", format="PNG", optimize=True)

    clean_bg = Image.open(RAW_DIR / "08_clean_bg.jpg").convert("RGB").resize((CANVAS_W, CANVAS_H), Image.Resampling.LANCZOS)
    clean_bg.save(PARTS_DIR / "01_bg_punk.jpg", format="JPEG", quality=92)

    print("=== Chroma-Keying & Despilling Punk NB3 Layers ===")
    raw_head = clean_specks(chroma_key_green_punk(Image.open(RAW_DIR / "01_clean_head.jpg")))
    raw_torso = clean_specks(chroma_key_green_punk(Image.open(RAW_DIR / "02_clean_torso.jpg")))
    raw_hair_back = clean_specks(chroma_key_green_punk(Image.open(RAW_DIR / "03_hair_back.jpg")))
    raw_bangs = clean_specks(chroma_key_green_punk(Image.open(RAW_DIR / "04_hair_bangs.jpg")))
    raw_hands_chain = clean_specks(chroma_key_green_punk(Image.open(RAW_DIR / "05_hands_and_chain.jpg")))
    raw_legs_boot = clean_specks(chroma_key_green_punk(Image.open(RAW_DIR / "06_fg_legs_boot.jpg")))
    raw_facial = chroma_key_green_punk(Image.open(RAW_DIR / "07_facial_parts.jpg"))

    print("=== Running Multi-Scale Auto-Alignment ===")
    align_report = {}
    al_torso, align_report["torso"] = align_part_to_master(raw_torso, master, search_scales=(0.99, 1.0, 1.01), max_shift=20)
    al_head, align_report["head"] = align_part_to_master(raw_head, master, search_scales=(0.99, 1.0, 1.01), max_shift=20, region_box=(340, 200, 620, 440))
    if align_report["head"]["score"] < 0.45:
        al_head = raw_head.resize((CANVAS_W, CANVAS_H), Image.Resampling.LANCZOS)
        align_report["head"]["fallback"] = "native_1.0x"
    al_hair_back, align_report["hair_back"] = align_part_to_master(raw_hair_back, master, search_scales=(0.99, 1.0, 1.01), max_shift=20)
    al_bangs, align_report["bangs"] = align_part_to_master(raw_bangs, master, search_scales=(0.99, 1.0, 1.01), max_shift=20)
    al_hands_chain, align_report["hands_chain"] = align_part_to_master(raw_hands_chain, master, search_scales=(0.99, 1.0, 1.01), max_shift=20)
    al_legs_boot, align_report["legs_boot"] = align_part_to_master(raw_legs_boot, master, search_scales=(0.99, 1.0, 1.01), max_shift=20)

    for k, v in align_report.items():
        print(f"  Aligned {k:12s}: scale={v['scale']}, dx={v['dx']:+d}, dy={v['dy']:+d}, score={v['score']}")

    # 1. Split Head & Neck cleanly (neck sits behind spiked choker on torso!)
    neck_poly = [(375, 365), (595, 335), (655, 575), (370, 575)]
    head_poly = [(220, 35), (655, 35), (655, 395), (495, 455), (340, 465), (220, 380)]
    part_neck = apply_polygon_mask(al_head, neck_poly, feather=4.0, invert=False)
    part_head_face = apply_polygon_mask(al_head, head_poly, feather=3.5, invert=False)

    # 2. Split Back Hair into 4 clean NON-DUPLICATED physics parts (zero double-braid ghosting!):
    #    - checker_bow (top-right checkered ribbon bow, x: 500..620, y: 40..172)
    #    - twintail_left (left hanging braided pigtail with pink tip)
    #    - twintail_right (right hanging braided pigtail with pink tip)
    #    - hair_back_crown (ONLY the rear head dome behind face/ears — braids & bow cleanly masked out!)
    bow_poly = [(495, 40), (618, 40), (618, 168), (528, 175), (495, 118)]
    tw_left_poly = [(155, 255), (320, 310), (475, 415), (490, 615), (155, 615)]
    tw_right_poly = [(565, 145), (735, 125), (735, 580), (545, 580), (535, 345)]

    part_checker_bow = apply_polygon_mask(al_hair_back, bow_poly, feather=1.8, invert=False)
    part_twintail_left = apply_polygon_mask(al_hair_back, tw_left_poly, feather=2.5, invert=False)
    part_twintail_right = apply_polygon_mask(al_hair_back, tw_right_poly, feather=2.5, invert=False)
    # Mask out bow + BOTH braids from hair_back_crown so braids NEVER double up when swinging!
    part_hair_back_crown = apply_polygon_mask(al_hair_back, bow_poly, feather=2.0, invert=True)
    part_hair_back_crown = apply_polygon_mask(part_hair_back_crown, [(150, 265), (305, 325), (475, 425), (490, 620), (150, 620)], feather=3.5, invert=True)
    part_hair_back_crown = apply_polygon_mask(part_hair_back_crown, [(580, 155), (740, 125), (740, 600), (545, 600), (555, 355)], feather=3.5, invert=True)

    # 3. Split Hands & Silver Choker Chain into 3 crisp non-overlapping layers
    #    Trim top collar O-ring above y=506 from choker_chain so it doesn't duplicate torso's choker ring!
    hand_left_poly = [(0, 150), (435, 150), (435, 750), (0, 750)]
    hand_right_poly = [(480, 50), (1024, 50), (1024, 500), (480, 500)]
    chain_poly = [(475, 504), (610, 504), (610, 830), (475, 830)]

    part_hand_left = apply_polygon_mask(al_hands_chain, hand_left_poly, feather=1.5, invert=False)
    part_hand_right = apply_polygon_mask(al_hands_chain, hand_right_poly, feather=1.5, invert=False)
    part_choker_chain = apply_polygon_mask(al_hands_chain, chain_poly, feather=2.0, invert=False)

    # 4. Split Lower Foreground Legs into 2 DRAMATIC 2.5D depth layers:
    #    - fg_boot_left_knee: giant foreshortened chunky black platform boot + left bent knee with pink star
    #    - leg_right_striped: right bent knee + black-and-white striped thigh-high sock + pleated mini skirt hem
    boot_knee_poly = [
        (0, 650), (465, 650), (505, 835), (615, 895), (765, 935),
        (865, 1085), (845, 1536), (0, 1536)
    ]
    striped_leg_poly = [
        (465, 435), (1024, 435), (1024, 1460), (765, 1460), (605, 1040), (465, 920)
    ]
    part_fg_boot = apply_polygon_mask(al_legs_boot, boot_knee_poly, feather=2.5, invert=False)
    part_striped_leg = apply_polygon_mask(al_legs_boot, striped_leg_poly, feather=2.5, invert=False)

    # 5. Facial Parts (BOTH eyes with WebGL2 Stencil Buffer + wide shark-fang mouth + closed fang smirk!)
    # Exact anatomical coordinates verified on punk_face_grid.png (1024x1536), head tilted ~27 deg counter-clockwise:
    # - Left Eye (viewer's left): center ~(356, 292)
    # - Right Eye (viewer's right): center ~(476, 224)
    # - Mouth: center ~(448, 342)
    q_iris = crop_quadrant_tight(raw_facial, (0, 0, 1024, 1024))
    q_lash = crop_quadrant_tight(raw_facial, (1024, 0, 2048, 1024))
    q_mouth_open = crop_quadrant_tight(raw_facial, (0, 1024, 1024, 2048))
    q_mouth_closed = crop_quadrant_tight(raw_facial, (1024, 1024, 2048, 2048))

    # 5a. Eye Sclera masks (tight cheerful curved almond openings staying cleanly ABOVE cheek heart sticker!)
    sclera_L = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
    dl = ImageDraw.Draw(sclera_L)
    dl.polygon([
        (312, 304), (324, 278), (344, 263), (368, 258), (390, 264),
        (382, 282), (360, 296), (336, 306), (316, 308)
    ], fill=(248, 244, 246, 255))
    # Subtle warm upper lash shadow inside sclera
    dl.polygon([
        (312, 304), (324, 278), (344, 263), (368, 258), (390, 264),
        (384, 272), (364, 266), (342, 272), (322, 288)
    ], fill=(215, 195, 205, 255))
    sclera_L = sclera_L.filter(ImageFilter.GaussianBlur(0.8))

    sclera_R = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
    dr = ImageDraw.Draw(sclera_R)
    dr.polygon([
        (430, 236), (444, 208), (470, 192), (500, 190), (520, 202),
        (508, 218), (482, 228), (454, 236), (434, 238)
    ], fill=(248, 244, 246, 255))
    dr.polygon([
        (430, 236), (444, 208), (470, 192), (500, 190), (520, 202),
        (512, 210), (492, 198), (466, 202), (442, 218)
    ], fill=(215, 195, 205, 255))
    sclera_R = sclera_R.filter(ImageFilter.GaussianBlur(0.8))

    # 5b. Closing eyelid skin covers (match her pale porcelain blush tone)
    lid_L = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
    ImageDraw.Draw(lid_L).polygon([
        (304, 300), (322, 266), (350, 250), (382, 248), (402, 262),
        (392, 294), (364, 312), (326, 318), (306, 312)
    ], fill=(244, 224, 226, 255))
    lid_L = lid_L.filter(ImageFilter.GaussianBlur(2.0))

    lid_R = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
    ImageDraw.Draw(lid_R).polygon([
        (422, 232), (440, 196), (474, 180), (510, 180), (532, 200),
        (518, 230), (486, 244), (446, 248), (424, 242)
    ], fill=(244, 224, 226, 255))
    lid_R = lid_R.filter(ImageFilter.GaussianBlur(2.0))

    # 5c. Irises & Upper Eyelashes (left + right, tucked snugly under upper lid!)
    part_iris_L = place_centered(q_iris, target_w=54, cx=354, cy=281, rotate_deg=24)
    part_iris_R = place_centered(q_iris, target_w=60, cx=476, cy=212, rotate_deg=24)

    part_lash_L = place_centered(q_lash, target_w=104, cx=350, cy=272, rotate_deg=18)
    part_lash_R = place_centered(q_lash, target_w=114, cx=474, cy=202, rotate_deg=14)

    # 5d. Wide shark-fang laughing mouth + cheeky closed fang smirk
    part_mouth_open = place_centered(q_mouth_open, target_w=134, cx=448, cy=336, rotate_deg=6)
    part_mouth_closed = place_centered(q_mouth_closed, target_w=118, cx=448, cy=338, rotate_deg=20)

    # 6. Assemble 21 independent layers sorted by zIndex + generate public/rig_punk.json
    layer_defs = [
        ("hair_back_crown", "后发主体（暗黑发顶）", part_hair_back_crown, 10, "head", (465, 250), (8, 8), "hair_back", {"stiffness": 60, "damping": 7.0, "amp": 0.9, "bend": 10.0}, {"parallax": -0.45}),
        ("twintail_left", "左侧粉梢麻花双马尾", part_twintail_left, 14, "head", (360, 360), (8, 12), "pendulum", {"stiffness": 76, "damping": 4.8, "amp": 1.65, "bend": 15.0}, {"parallax": -0.35}),
        ("twintail_right", "右侧粉梢麻花双马尾", part_twintail_right, 15, "head", (630, 320), (8, 12), "pendulum", {"stiffness": 72, "damping": 4.6, "amp": 1.75, "bend": 16.0}, {"parallax": -0.30}),
        ("neck", "颈部衔接基底", part_neck, 22, "torso", (495, 455), (6, 6), "neck", None, {"parallax": 0.08}),
        ("torso_overalls", "白T恤+棋盘格背带裤+铆钉项圈", al_torso, 26, "torso", (510, 680), (10, 10), "torso", None, {"parallax": 0.0}),
        ("choker_chain", "项圈垂坠银链（摆锤物理）", part_choker_chain, 34, "torso", (528, 506), (6, 12), "pendulum", {"stiffness": 105, "damping": 3.8, "amp": 1.85, "bend": 13.0}, {"parallax": 0.14}),
        ("head_face", "脸庞+颊贴+双耳银环", part_head_face, 42, "head", (475, 410), (8, 8), "head", None, {"parallax": 0.24}),
        ("eye_sclera_L", "左眼眼白（Stencil遮罩）", sclera_L, 46, "head", (356, 290), (6, 6), "eye_sclera", None, {"parallax": 0.30, "isStencilMask": True}),
        ("eye_sclera_R", "右眼眼白（Stencil遮罩）", sclera_R, 46, "head", (476, 222), (6, 6), "eye_sclera", None, {"parallax": 0.30, "isStencilMask": True}),
        ("eye_iris_L", "左眼粉黑螺旋瞳孔", part_iris_L, 48, "head", (356, 288), (4, 4), "eye_iris", None, {"parallax": 0.36, "clipToStencil": True}),
        ("eye_iris_R", "右眼粉黑螺旋瞳孔", part_iris_R, 48, "head", (476, 220), (4, 4), "eye_iris", None, {"parallax": 0.36, "clipToStencil": True}),
        ("eye_lid_L", "左眼上眼睑闭眼层", lid_L, 49, "head", (356, 288), (6, 6), "eye_lid_cover", None, {"parallax": 0.31, "clipToStencil": True}),
        ("eye_lid_R", "右眼上眼睑闭眼层", lid_R, 49, "head", (476, 220), (6, 6), "eye_lid_cover", None, {"parallax": 0.31, "clipToStencil": True}),
        ("eye_lash_L", "左眼粉尖浓密睫毛", part_lash_L, 52, "head", (350, 274), (8, 4), "eye_lash", None, {"parallax": 0.34}),
        ("eye_lash_R", "右眼粉尖浓密睫毛", part_lash_R, 52, "head", (474, 204), (8, 4), "eye_lash", None, {"parallax": 0.34}),
        ("mouth_closed", "坏笑小虎牙闭嘴", part_mouth_closed, 55, "head", (450, 342), (6, 4), "mouth_closed", None, {"parallax": 0.34}),
        ("mouth_open", "鲨鱼牙吐舌大笑嘴", part_mouth_open, 56, "head", (450, 342), (6, 6), "mouth_open", None, {"parallax": 0.34}),
        ("hair_bangs", "姬发式粉挑染前刘海", al_bangs, 60, "head", (425, 110), (12, 12), "hair_front", {"stiffness": 78, "damping": 5.8, "amp": 1.35, "bend": 18.0}, {"parallax": 0.44}),
        ("checker_bow", "棋盘格蝴蝶结发饰", part_checker_bow, 64, "head", (556, 116), (6, 6), "ornament", {"stiffness": 110, "damping": 6.2, "amp": 0.85, "bend": 6.0}, {"parallax": 0.50}),
        ("hand_left", "左侧摇滚比耶手+铆钉腕带", part_hand_left, 74, "torso", (140, 520), (10, 10), "fg_hand", {"stiffness": 64, "damping": 7.5, "amp": 0.45, "bend": 5.0}, {"parallax": 0.36}),
        ("hand_right", "右侧摇滚比耶手+铆钉腕带", part_hand_right, 75, "torso", (880, 310), (10, 10), "fg_hand", {"stiffness": 64, "damping": 7.5, "amp": 0.45, "bend": 5.0}, {"parallax": 0.38}),
        ("leg_right_striped", "黑白条纹过膝袜与右膝", part_striped_leg, 82, "torso", (780, 920), (8, 10), "skirt", {"stiffness": 55, "damping": 8.0, "amp": 0.35, "bend": 4.5}, {"parallax": 0.58}),
        ("fg_boot_left_knee", "前景超大透视厚底靴与左膝", part_fg_boot, 92, "torso", (420, 1200), (10, 12), "fg_hand", {"stiffness": 50, "damping": 8.5, "amp": 0.45, "bend": 5.5}, {"parallax": 0.88}),
    ]

    layer_defs.sort(key=lambda item: item[3])
    rig_layers = []
    rest_comp = Image.new("RGBA", (CANVAS_W, CANVAS_H), (0, 0, 0, 0))
    # Composite clean hot-pink bg first for side-by-side comparison with original.jpg!
    rest_with_bg = clean_bg.convert("RGBA")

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
            "visible": lid not in ("eye_lid_L", "eye_lid_R", "mouth_closed"),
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
            rest_with_bg = Image.alpha_composite(rest_with_bg, img)

    rig_data = {
        "characterId": "punk",
        "characterName": "粉黑朋克少女（零 SDK Live2.5D）",
        "canvasWidth": CANVAS_W,
        "canvasHeight": CANVAS_H,
        "masterReference": "parts_punk/00_master_reference.png",
        "originalBackground": "parts_punk/01_bg_punk.jpg",
        "backgroundLabel": "原图热粉棋盘格",
        "defaultBackground": "original",
        "defaultMouthOpen": 0.92,
        "headPivot": {"x": 475, "y": 410},
        "eyeTiltDeg": -27.0,
        "alignmentReport": align_report,
        "layers": rig_layers,
    }

    with open(ROOT / "public" / "rig_punk.json", "w", encoding="utf-8") as f:
        json.dump(rig_data, f, ensure_ascii=False, indent=2)

    # Verification composite: Master | Assembled 23-Layer Rig (with BG) | 50/50 Overlay
    panel_blend = Image.blend(master, rest_with_bg, 0.5)
    compare = Image.new("RGB", (CANVAS_W * 3, CANVAS_H))
    compare.paste(master.convert("RGB"), (0, 0))
    compare.paste(rest_with_bg.convert("RGB"), (CANVAS_W, 0))
    compare.paste(panel_blend.convert("RGB"), (CANVAS_W * 2, 0))
    compare.resize((1536, 768), Image.Resampling.LANCZOS).save(SCRATCH_DIR / "verify_punk_composite.png")

    face_box = (160, 40, 820, 620)
    f_cmp = Image.new("RGB", (1320, 580))
    f_cmp.paste(master.crop(face_box).convert("RGB"), (0, 0))
    f_cmp.paste(rest_with_bg.crop(face_box).convert("RGB"), (660, 0))
    f_cmp.save(SCRATCH_DIR / "verify_punk_face.png")

    print(f"Done! Exported {len(rig_layers)} layers to {PARTS_DIR} and public/rig_punk.json")


if __name__ == "__main__":
    main()
