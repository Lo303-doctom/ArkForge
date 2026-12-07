"""Generation de textures PBR procedurales 100 % hors-ligne (stdlib pure).

Chaque jeu buildé recoit un jeu de textures PBR tuilables (512x512) :

    textures/ground_albedo.png · ground_normal.png · ground_rough.png
    textures/rock_albedo.png   · rock_normal.png   · rock_rough.png
    textures/manifest.json

Le style du sol est deduit des biomes/themes de la spec (herbe, foret, roche,
sable, neige, glace, volcanique, marais). Le moteur charge ces textures au
demarrage et retombe sur ses textures canvas si le dossier est absent.

Couche IA optionnelle (aucune requise, tout reste hors-ligne par defaut) :
    - ARKFORGE_SD_URL=http://127.0.0.1:7860  -> Stable Diffusion local (API webui)
    - ARKFORGE_AI_TEXTURES=1                 -> API gratuite Pollinations (sans cle)
Si l'IA est indisponible ou echoue, la texture procedurale est conservee.
"""
import base64
import json
import math
import os
import pathlib
import struct
import urllib.parse
import urllib.request
import zlib

SIZE = 512

# ---------------------------------------------------------------- PNG writer


def _chunk(tag: bytes, data: bytes) -> bytes:
    return (struct.pack(">I", len(data)) + tag + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))


def write_png(path: pathlib.Path, w: int, h: int, rows) -> None:
    raw = b"".join(b"\x00" + rows(y) for y in range(h))
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", zlib.compress(raw, 6)) + _chunk(b"IEND", b""))


def write_gray_png(path: pathlib.Path, w: int, h: int, rows) -> None:
    raw = b"".join(b"\x00" + rows(y) for y in range(h))
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 0, 0, 0, 0)
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", zlib.compress(raw, 6)) + _chunk(b"IEND", b""))


# ------------------------------------------------------- bruit tuilable rapide


def _hash2(ix: int, iy: int, seed: int) -> float:
    n = (ix * 0x27D4EB2D ^ iy * 0x165667B1 ^ seed * 0x9E3779B1) & 0xFFFFFFFF
    n = ((n ^ (n >> 15)) * 0x2C1B3C6D) & 0xFFFFFFFF
    n = ((n ^ (n >> 12)) * 0x297A2D39) & 0xFFFFFFFF
    return ((n ^ (n >> 15)) & 0xFFFFFF) * (1.0 / 0xFFFFFF)


def _vnoise(x: float, y: float, px: int, py: int, seed: int) -> float:
    x0 = int(math.floor(x)) % px
    y0 = int(math.floor(y)) % py
    x1 = (x0 + 1) % px
    y1 = (y0 + 1) % py
    fx = x - math.floor(x)
    fy = y - math.floor(y)
    sx = fx * fx * (3.0 - 2.0 * fx)
    sy = fy * fy * (3.0 - 2.0 * fy)
    a = _hash2(x0, y0, seed)
    b = _hash2(x1, y0, seed)
    c = _hash2(x0, y1, seed)
    d = _hash2(x1, y1, seed)
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy


def _gnoise(x: float, y: float, px: int, py: int, seed: int) -> float:
    """Bruit de gradient (Perlin) tuilable, sortie ~[0,1]."""
    xi = math.floor(x)
    yi = math.floor(y)
    x0 = int(xi) % px
    y0 = int(yi) % py
    x1 = (x0 + 1) % px
    y1 = (y0 + 1) % py
    fx = x - xi
    fy = y - yi
    sx = fx * fx * (3.0 - 2.0 * fx)
    sy = fy * fy * (3.0 - 2.0 * fy)

    def grad(ix, iy, dx, dy):
        a = _hash2(ix, iy, seed) * 6.2831853
        return math.cos(a) * dx + math.sin(a) * dy

    n00 = grad(x0, y0, fx, fy)
    n10 = grad(x1, y0, fx - 1.0, fy)
    n01 = grad(x0, y1, fx, fy - 1.0)
    n11 = grad(x1, y1, fx - 1.0, fy - 1.0)
    nx0 = n00 + (n10 - n00) * sx
    nx1 = n01 + (n11 - n01) * sx
    n = nx0 + (nx1 - nx0) * sy
    return 0.5 + n * 0.85


def _fbm(u: float, v: float, cells: int, seed: int, octaves: int) -> float:
    total, amp, freq, norm = 0.0, 1.0, float(cells), 0.0
    for o in range(octaves):
        total += amp * _gnoise(u * freq, v * freq, int(freq), int(freq), seed + o * 101)
        norm += amp
        amp *= 0.5
        freq *= 2.0
    return total / norm


def _smooth(t: float) -> float:
    t = 0.0 if t < 0.0 else (1.0 if t > 1.0 else t)
    return t * t * (3.0 - 2.0 * t)


# ------------------------------------------------------------------- styles

STYLES = {
    "grass": {
        "keys": ("grass", "herbe", "prairie", "plaine", "meadow", "field", "champ",
                 "vallee", "colline", "hills", "green"),
        "base": (92, 126, 60), "alt": (134, 146, 78),
        "rough": 0.94, "nstr": 38.0, "repeat": 34, "features": ("streaks",),
    },
    "forest": {
        "keys": ("forest", "foret", "wood", "bois", "jungle", "sylve", "grove",
                 "taiga", "sombre", "dark"),
        "base": (48, 84, 42), "alt": (128, 140, 72),
        "rough": 0.95, "nstr": 42.0, "repeat": 34, "features": ("streaks", "blotches"),
    },
    "rock": {
        "keys": ("rock", "roche", "montagne", "mountain", "cliff", "falaise",
                 "stone", "pierre", "cave", "grotte", "dungeon", "donjon", "ruins", "ruines"),
        "base": (106, 104, 112), "alt": (74, 72, 82),
        "rough": 0.88, "nstr": 36.0, "repeat": 34, "features": ("cracks",),
    },
    "sand": {
        "keys": ("sand", "sable", "desert", "desert", "dune", "oasis", "aride"),
        "base": (198, 174, 118), "alt": (172, 142, 92),
        "rough": 0.90, "nstr": 14.0, "repeat": 34, "features": ("ripples",),
    },
    "snow": {
        "keys": ("snow", "neige", "tundra", "hiver", "winter", "frozen", "gele"),
        "base": (222, 228, 238), "alt": (188, 200, 220),
        "rough": 0.60, "nstr": 12.0, "repeat": 36, "features": ("sparkle",),
    },
    "ice": {
        "keys": ("ice", "glace", "glacier", "givre", "frost"),
        "base": (168, 208, 232), "alt": (118, 168, 204),
        "rough": 0.22, "nstr": 20.0, "repeat": 30, "features": ("cracks", "sparkle"),
    },
    "volcanic": {
        "keys": ("volcan", "volcano", "lava", "lave", "magma", "cendre", "ash",
                 "ember", "infernal", "feu", "forge", "brulant"),
        "base": (54, 46, 48), "alt": (86, 72, 70),
        "rough": 0.80, "nstr": 40.0, "repeat": 30, "features": ("embers",),
    },
    "swamp": {
        "keys": ("swamp", "marais", "marsh", "fange", "bourbier", "mire",
                 "maudit", "cursed", "putride"),
        "base": (78, 88, 56), "alt": (56, 66, 44),
        "rough": 0.78, "nstr": 20.0, "repeat": 34, "features": ("puddles", "streaks"),
    },
}

DEFAULT_STYLE = "grass"


STYLE_PRIORITY = ["volcanic", "ice", "snow", "sand", "swamp", "forest", "rock", "grass"]


def detect_ground_style(spec: dict) -> str:
    world = spec.get("world", {}) or {}
    parts = [spec.get("title", ""), spec.get("tagline", "")]
    parts += spec.get("lore", []) or []
    props_parts = []
    for b in world.get("biomes", []) or []:
        parts.append(b.get("name", ""))
        parts.append(b.get("theme", "") or "")
        props_parts.append(b.get("props", "") or "")
    main_text = " ".join(parts).lower()
    props_text = " ".join(props_parts).lower()
    for text in (main_text, props_text):
        for style in STYLE_PRIORITY:
            if any(k in text for k in STYLES[style]["keys"]):
                return style
    return DEFAULT_STYLE


# ---------------------------------------------------------------- rendu PBR


def _render_fields(style: str, seed: int):
    S = SIZE
    n = S * S
    H = [0.0] * n
    D = [0.0] * n
    C = [0.0] * n
    WX = [0.0] * n
    for y in range(S):
        v = y / S
        for x in range(S):
            u = x / S
            wx = _fbm(u, v, 4, seed + 91, 2) - 0.5
            wy = _fbm(u, v, 4, seed + 173, 2) - 0.5
            i = y * S + x
            WX[i] = wx
            H[i] = _fbm(u + wx * 0.4, v + wy * 0.4, 6, seed, 4)
            D[i] = _fbm(u, v, 48, seed + 41, 3)
            C[i] = _fbm(u, v, 9, seed + 63, 3)
    return H, D, C, WX


def _albedo_rough(cfg, style, h, d, c, u, v, wx):
    br, bg, bb = cfg["base"]
    ar, ag, ab = cfg["alt"]
    t = _smooth((h - 0.5) * 1.8 + 0.5)
    r = (ar + (br - ar) * t) / 255.0
    g = (ag + (bg - ag) * t) / 255.0
    b = (ab + (bb - ab) * t) / 255.0
    d2 = d * d * (3.0 - 2.0 * d)
    m = 0.52 + 0.96 * d2
    r *= m
    g *= m
    b *= m
    rough = cfg["rough"] + (d - 0.5) * 0.10
    feats = cfg["features"]

    if "streaks" in feats:
        s = _vnoise(u * 96, v * 24, 96, 24, 7777)
        if s > 0.55:
            k = (s - 0.55) * 1.8
            r += 0.10 * k
            g += 0.15 * k
            b += 0.05 * k
    if "blotches" in feats:
        bl = _vnoise(u * 18, v * 18, 18, 18, 4242)
        if bl > 0.58:
            k = (bl - 0.58) * 1.6
            r = r * (1 - k) + 0.43 * k
            g = g * (1 - k) + 0.34 * k
            b = g * 0.5 + 0.06 * k
    if "cracks" in feats or "embers" in feats:
        cr = 1.0 - abs(2.0 * c - 1.0)
        if cr > 0.86:
            k = _smooth((cr - 0.86) / 0.14)
            if "embers" in feats and ((u * 7 + v * 13) % 1.0) < 0.55:
                r = r * (1 - k) + 0.85 * k
                g = g * (1 - k) + 0.38 * k
                b = b * (1 - k) + 0.10 * k
                rough = rough * (1 - k) + 0.45 * k
            else:
                f = 1 - 0.5 * k
                r *= f
                g *= f
                b *= f
                rough = min(1.0, rough + 0.06 * k)
    if "ripples" in feats:
        rip = math.sin((h * 5.0 + wx * 2.5) * 6.2831)
        band = 0.94 + 0.06 * rip
        r *= band
        g *= band
        b *= band
    if "puddles" in feats:
        pd = _vnoise(u * 7, v * 7, 7, 7, 9999)
        if pd < 0.34:
            k = _smooth((0.34 - pd) / 0.2)
            r = r * (1 - k) + 0.10 * k
            g = g * (1 - k) + 0.16 * k
            b = b * (1 - k) + 0.14 * k
            rough = rough * (1 - k) + 0.22 * k
    if "sparkle" in feats:
        if _hash2(int(u * SIZE) & 511, int(v * SIZE) & 511, 313) > 0.996:
            r = g = b = 1.0
            rough = min(rough, 0.35)
    return r, g, b, rough


def _sharpen(rgb, S: int, amount: float = 0.8) -> None:
    """Unsharp mask (flou boite 3x3 separable) : donne la nettete percue."""
    n = S * S
    blur = [0.0] * (n * 3)
    for y in range(S):
        row = y * S
        for x in range(S):
            xl = row + (x - 1) % S
            xr = row + (x + 1) % S
            xc = row + x
            j = (row + x) * 3
            blur[j] = (rgb[xl * 3] + rgb[xc * 3] + rgb[xr * 3]) / 3.0
            blur[j + 1] = (rgb[xl * 3 + 1] + rgb[xc * 3 + 1] + rgb[xr * 3 + 1]) / 3.0
            blur[j + 2] = (rgb[xl * 3 + 2] + rgb[xc * 3 + 2] + rgb[xr * 3 + 2]) / 3.0
    for y in range(S):
        yu = ((y - 1) % S) * S
        yd = ((y + 1) % S) * S
        yc = y * S
        for x in range(S):
            j = (yc + x) * 3
            for k in range(3):
                b = (blur[(yu + x) * 3 + k] + blur[(yc + x) * 3 + k]
                     + blur[(yd + x) * 3 + k]) / 3.0
                v = rgb[j + k] + amount * (rgb[j + k] - b)
                rgb[j + k] = 0.0 if v < 0.0 else (1.0 if v > 1.0 else v)


def _render_style_pngs(out: pathlib.Path, prefix: str, style: str, seed: int,
                       lighten: float = 0.0) -> None:
    cfg = STYLES[style]
    S = SIZE
    H, D, C, WX = _render_fields(style, seed)
    n = S * S

    albedo = [0.0] * (n * 3)
    rough = [0.0] * n
    for y in range(S):
        v = y / S
        for x in range(S):
            i = y * S + x
            r, g, b, ro = _albedo_rough(cfg, style, H[i], D[i], C[i], x / S, v, WX[i])
            if lighten > 0:
                r += (1 - r) * lighten
                g += (1 - g) * lighten
                b += (1 - b) * lighten
            r = (r - 0.5) * 1.24 + 0.5
            g = (g - 0.5) * 1.24 + 0.5
            b = (b - 0.5) * 1.24 + 0.5
            j = i * 3
            albedo[j] = r
            albedo[j + 1] = g
            albedo[j + 2] = b
            rough[i] = ro

    _sharpen(albedo, S, amount=0.85)

    def albedo_row(y):
        row = bytearray()
        for x in range(S):
            j = (y * S + x) * 3
            row += bytes((max(0, min(255, int(albedo[j + k] * 255))) for k in (0, 1, 2)))
        return bytes(row)

    write_png(out / f"{prefix}_albedo.png", S, S, albedo_row)

    write_gray_png(out / f"{prefix}_rough.png", S, S, lambda y: bytes(
        max(5, min(255, int(rough[y * S + x] * 255))) for x in range(S)))

    nstr = cfg["nstr"]

    def norm_row(y):
        row = bytearray()
        yu = (y - 1) % S
        yd = (y + 1) % S
        for x in range(S):
            xl = (x - 1) % S
            xr = (x + 1) % S
            hl, hr = H[y * S + xl], H[y * S + xr]
            hu, hd = H[yu * S + x], H[yd * S + x]
            nx = (hl - hr) * nstr
            ny = (hu - hd) * nstr
            ln = math.sqrt(nx * nx + ny * ny + 1.0)
            row += bytes((
                int((nx / ln * 0.5 + 0.5) * 255),
                int((ny / ln * 0.5 + 0.5) * 255),
                int((1 / ln * 0.5 + 0.5) * 255),
            ))
        return bytes(row)

    write_png(out / f"{prefix}_normal.png", S, S, norm_row)


# ------------------------------------------------------------- couche IA option


def _ai_pollinations(prompt: str, seed: int, timeout: int = 30) -> bytes:
    url = ("https://image.pollinations.ai/prompt/" + urllib.parse.quote(prompt)
           + f"?width={SIZE}&height={SIZE}&nologo=true&seed={seed}")
    req = urllib.request.Request(url, headers={"User-Agent": "ArkForge/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read()
    if len(data) < 2000:
        raise RuntimeError("reponse trop courte")
    return data


def _ai_sd(prompt: str, base_url: str, seed: int, timeout: int = 120) -> bytes:
    body = json.dumps({
        "prompt": prompt,
        "width": SIZE, "height": SIZE,
        "steps": 18, "cfg_scale": 6.5, "seed": seed,
        "tiling": True,
    }).encode()
    req = urllib.request.Request(
        base_url.rstrip("/") + "/sdapi/v1/txt2img",
        data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        payload = json.loads(resp.read())
    return base64.b64decode(payload["images"][0])


def _try_ai_albedo(style: str, seed: int) -> bytes | None:
    prompt = (f"seamless tileable top-down game texture, {style} ground terrain, "
              "ultra detailed natural material, PBR albedo map, even flat lighting, "
              "no shadows, no objects, no text")
    if os.environ.get("ARKFORGE_SD_URL"):
        try:
            return _ai_sd(prompt, os.environ["ARKFORGE_SD_URL"], seed)
        except Exception:
            pass
    if os.environ.get("ARKFORGE_AI_TEXTURES") == "1":
        try:
            return _ai_pollinations(prompt, seed)
        except Exception:
            pass
    return None


def _normal_from_luminance(out: pathlib.Path, prefix: str, albedo_path: pathlib.Path,
                           nstr: float = 22.0) -> None:
    """Genere la normal map depuis la luminance d'une albedo (cas IA)."""
    png = albedo_path.read_bytes()
    pos = 8
    w = h = 0
    color_type = 2
    idat = b""
    while pos < len(png):
        ln = struct.unpack(">I", png[pos:pos + 4])[0]
        tag = png[pos + 4:pos + 8]
        data = png[pos + 8:pos + 8 + ln]
        if tag == b"IHDR":
            w, h = struct.unpack(">II", data[:8])
            color_type = data[9]
        elif tag == b"IDAT":
            idat += data
        pos += 12 + ln
    raw = zlib.decompress(idat)
    bpp = 3 if color_type == 2 else 1
    stride = w * bpp
    img = bytearray(w * h)
    prev = bytearray(stride)
    off = 0
    for y in range(h):
        f = raw[off]
        off += 1
        line = bytearray(raw[off:off + stride])
        off += stride
        if f == 1:
            for i in range(bpp, stride):
                line[i] = (line[i] + line[i - bpp]) & 0xFF
        elif f == 2:
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 0xFF
        elif f == 3:
            for i in range(stride):
                a = line[i - bpp] if i >= bpp else 0
                line[i] = (line[i] + ((a + prev[i]) >> 1)) & 0xFF
        elif f == 4:
            for i in range(stride):
                a = line[i - bpp] if i >= bpp else 0
                b = prev[i]
                cc = prev[i - bpp] if i >= bpp else 0
                p = a + b - cc
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - cc)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else cc)
                line[i] = (line[i] + pr) & 0xFF
        prev = line
        for x in range(w):
            j = x * bpp
            img[y * w + x] = (line[j] + line[j + 1] + line[j + 2]) // 3 if bpp == 3 else line[j]

    def norm_row(y):
        row = bytearray()
        yu = (y - 1) % h
        yd = (y + 1) % h
        for x in range(w):
            xl = (x - 1) % w
            xr = (x + 1) % w
            nx = (img[y * w + xl] - img[y * w + xr]) / 255.0 * nstr
            ny = (img[yu * w + x] - img[yd * w + x]) / 255.0 * nstr
            ln = math.sqrt(nx * nx + ny * ny + 1.0)
            row += bytes((
                int((nx / ln * 0.5 + 0.5) * 255),
                int((ny / ln * 0.5 + 0.5) * 255),
                int((1 / ln * 0.5 + 0.5) * 255),
            ))
        return bytes(row)

    write_png(out / f"{prefix}_normal.png", w, h, norm_row)
    write_gray_png(out / f"{prefix}_rough.png", w, h, lambda y: bytes(
        200 for _ in range(w)))


# ------------------------------------------------------------------- public


def generate(out_dir: pathlib.Path, spec: dict) -> dict:
    out = pathlib.Path(out_dir) / "textures"
    out.mkdir(parents=True, exist_ok=True)
    seed = int(spec.get("seed") or 0) or (sum(spec.get("title", "").encode()) or 1)
    ground = detect_ground_style(spec)
    ai_used = False

    ai_data = _try_ai_albedo(ground, seed)
    if ai_data is not None:
        try:
            (out / "ground_albedo.png").write_bytes(ai_data)
            _normal_from_luminance(out, "ground", out / "ground_albedo.png")
            ai_used = True
        except Exception:
            ai_used = False
    if not ai_used:
        _render_style_pngs(out, "ground", ground, seed, lighten=0.18)

    _render_style_pngs(out, "rock", "rock", seed + 777, lighten=0.0)

    g_rep = 10 if ai_used else STYLES[ground]["repeat"]
    manifest = {
        "size": SIZE,
        "ai": ai_used,
        "ground": {
            "style": ground, "repeat": g_rep,
            "albedo": "ground_albedo.png", "normal": "ground_normal.png",
            "rough": "ground_rough.png",
        },
        "rock": {
            "style": "rock", "repeat": 2,
            "albedo": "rock_albedo.png", "normal": "rock_normal.png",
            "rough": "rock_rough.png",
        },
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    mode = "IA (" + ("Stable Diffusion local" if os.environ.get("ARKFORGE_SD_URL")
                     else "Pollinations") + ")" if ai_used else "procedural hors-ligne"
    print(f"Textures PBR : sol '{ground}' + roche, 512x512, mode {mode}")
    return manifest


if __name__ == "__main__":
    import sys

    generate(pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "."),
             json.loads(sys.argv[2]) if len(sys.argv) > 2 else {})
