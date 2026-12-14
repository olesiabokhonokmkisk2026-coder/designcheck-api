"""Автоматичні тести: перевіряють усі вимоги курсової і логіку сервісу.

Запуск: pytest -v
"""

import asyncio

import httpx
import pytest

from app import color_math as cm
from app import palette as pal
from app.audit import fetcher
from app.audit.rules import run_audit
from app.config import settings
from app.external import colors as ext_colors


def h(key):
    return {"X-API-Key": key}


# ---------------------------------------------------------------- службові

def test_service_endpoints_are_public(client):
    for path in ["/", "/version", "/health", "/endpoints", "/openapi.json"]:
        assert client.get(path).status_code == 200, path


def test_version_has_static_and_git(client):
    data = client.get("/version").json()
    assert data["version"] == "1.0.0"
    assert "commit" in data["git"] and "source" in data["git"]


def test_endpoint_map_has_at_least_10_main(client):
    assert client.get("/endpoints").json()["main_endpoints"] >= 10


# ---------------------------------------------------------------- автентифікація

def test_no_key_gives_401(client):
    assert client.get("/projects").status_code == 401


def test_wrong_key_gives_401(client):
    assert client.get("/projects", headers=h("sk_wrong")).status_code == 401


def test_user_cannot_use_admin(client, user_key):
    assert client.get("/admin/keys", headers=h(user_key)).status_code == 403


# ---------------------------------------------------------------- колірна математика

@pytest.mark.parametrize("fg,bg,expected", [
    ("#000000", "#FFFFFF", 21.0),       # максимальний контраст
    ("#FFFFFF", "#FFFFFF", 1.0),        # мінімальний
    ("#767676", "#FFFFFF", 4.54),       # відомий «найсвітліший сірий, що проходить AA»
])
def test_contrast_ratio_reference_values(fg, bg, expected):
    assert round(cm.contrast_ratio(cm.hex_to_rgb(fg), cm.hex_to_rgb(bg)), 2) == expected


def test_normalize_hex():
    assert cm.normalize_hex("abc") == "#AABBCC"
    with pytest.raises(cm.ColorError):
        cm.normalize_hex("#12345")


def test_shades_scale():
    scale = cm.shades("#2563EB")
    assert [s["step"] for s in scale][:3] == [50, 100, 200]
    assert next(s for s in scale if s["step"] == 500)["hex"] == "#2563EB"


# ---------------------------------------------------------------- CRUD проєктів і кольорів

def test_project_and_colors_crud(client, user_key, other_key, admin_key):
    r = client.post("/projects", json={"name": "Тестова система", "body_font": "Inter"}, headers=h(user_key))
    assert r.status_code == 201
    pid = r.json()["id"]

    # чужий ключ проєкт не бачить
    assert client.get(f"/projects/{pid}", headers=h(other_key)).status_code == 404

    for token, hex_value, role in [("text", "#111827", "text"), ("muted", "#9CA3AF", "text-muted"),
                                   ("bg", "#ffffff", "background")]:
        r = client.post(f"/projects/{pid}/colors", json={"token": token, "hex": hex_value, "role": role},
                        headers=h(user_key))
        assert r.status_code == 201
    assert r.json()["hex"] == "#FFFFFF"           # нормалізація HEX
    # повторний токен -> 409
    assert client.post(f"/projects/{pid}/colors", json={"token": "bg", "hex": "#000", "role": "background"},
                       headers=h(user_key)).status_code == 409

    colors = client.get(f"/projects/{pid}/colors", headers=h(user_key)).json()
    muted = next(c for c in colors if c["token"] == "muted")

    matrix = client.get(f"/projects/{pid}/contrast", headers=h(user_key)).json()
    assert matrix["pairs_checked"] == 2 and matrix["fail_aa"] == 1   # сірий на білому не проходить

    r = client.patch(f"/colors/{muted['id']}", json={"hex": "#4B5563"}, headers=h(user_key))
    assert r.status_code == 200
    assert client.get(f"/projects/{pid}/contrast", headers=h(user_key)).json()["fail_aa"] == 0

    css = client.get(f"/projects/{pid}/export?format=css", headers=h(user_key)).text
    assert "--color-text: #111827;" in css and "--font-body" in css
    tokens = client.get(f"/projects/{pid}/export?format=json&shades_for=all", headers=h(user_key)).json()
    assert tokens["color"]["text-500"]["$value"] == "#111827"
    assert "module.exports" in client.get(f"/projects/{pid}/export?format=tailwind", headers=h(user_key)).text

    assert client.patch(f"/projects/{pid}", json={"name": "Нова назва"}, headers=h(user_key)).json()["name"] == "Нова назва"
    assert client.delete(f"/colors/{muted['id']}", headers=h(user_key)).status_code == 204
    assert client.delete(f"/projects/{pid}", headers=h(admin_key)).status_code == 204  # адмін може все
    assert client.get(f"/projects/{pid}", headers=h(user_key)).status_code == 404


def test_validation_422(client, user_key):
    r = client.post("/projects", json={"name": "x"}, headers=h(user_key))
    assert r.status_code == 422
    r = client.get("/tools/contrast", params={"fg": "zzz", "bg": "fff"}, headers=h(user_key))
    assert r.status_code == 422


# ---------------------------------------------------------------- інструменти

def test_contrast_tool_and_suggestion(client, user_key):
    data = client.get("/tools/contrast", params={"fg": "9CA3AF", "bg": "FFFFFF"}, headers=h(user_key)).json()
    assert data["normal_text"]["AA"] is False
    assert data["suggested_foreground"]["ratio"] >= 4.5


def test_color_info_works_without_external(client, user_key):
    data = client.get("/tools/colors/2563eb", headers=h(user_key)).json()
    assert data["hex"] == "#2563EB" and data["name"] is None and data["name_source"] == "unavailable"


def test_palette_falls_back_to_local(client, user_key):
    data = client.post("/tools/palette", json={"seed": ["#2563EB"]}, headers=h(user_key)).json()
    assert data["source"] == "local" and len(data["colors"]) == 5
    assert data["colors"][0]["hex"] == "#2563EB"


def test_palette_uses_colormind_when_available(monkeypatch):
    def handler(request):
        return httpx.Response(200, json={"result": [[37, 99, 235], [10, 20, 30], [200, 200, 200], [1, 2, 3], [9, 9, 9]]})

    monkeypatch.setattr(settings, "EXTERNAL_ENABLED", True)
    real_client = httpx.AsyncClient
    monkeypatch.setattr(ext_colors, "_client", lambda: real_client(transport=httpx.MockTransport(handler)))
    colors, source = asyncio.run(ext_colors.generate_palette(["#2563EB"]))
    assert source == "colormind" and colors[0] == "#2563EB" and len(colors) == 5


def test_fonts_builtin_and_pairs(client, user_key):
    data = client.get("/fonts", params={"category": "serif"}, headers=h(user_key)).json()
    assert data["source"] == "builtin" and all(f["category"] == "serif" for f in data["items"])
    pairs = client.get("/fonts/pairs", params={"heading": "Playfair Display"}, headers=h(user_key)).json()
    assert pairs["pairs"] and all(p["category"] == "sans-serif" for p in pairs["pairs"])


# ---------------------------------------------------------------- аудит доступності

BAD_PAGE = """<!doctype html><html><head>
<meta name="viewport" content="width=device-width, user-scalable=no"></head>
<body><h1>Привіт</h1><h3>Пропуск рівня</h3><img src="a.png">
<form><input type="text" name="q"><button></button></form>
<a href="/x">тут</a><div id="a"></div><div id="a"></div></body></html>"""

GOOD_PAGE = """<!doctype html><html lang="uk"><head><title>Сторінка</title></head>
<body><main><h1>Заголовок</h1><h2>Розділ</h2><img src="a.png" alt="Схема роботи">
<label for="q">Пошук</label><input id="q" type="search"><button>Знайти</button>
<a href="/about">Про нас</a></main></body></html>"""


def test_audit_rules():
    bad, good = run_audit(BAD_PAGE), run_audit(GOOD_PAGE)
    rules = {i["rule"] for i in bad["issues"]}
    assert {"html-lang", "document-title", "viewport-zoom", "image-alt", "heading-order",
            "form-label", "button-name", "link-purpose", "duplicate-id", "main-landmark"} <= rules
    assert good["issues"] == [] and good["score"] == 100
    assert bad["score"] < 50


def test_audit_endpoint(client, user_key, monkeypatch):
    async def fake_fetch(url):
        return {"final_url": url, "status": 200, "html": BAD_PAGE, "bytes": len(BAD_PAGE)}

    monkeypatch.setattr("app.routers.audits.fetch_html", fake_fetch)
    r = client.post("/audits", json={"url": "https://example.com"}, headers=h(user_key))
    assert r.status_code == 201
    aid = r.json()["id"]
    assert client.get("/audits", headers=h(user_key)).json()[0]["id"] == aid
    assert client.get(f"/audits/{aid}", headers=h(user_key)).json()["issues"]
    assert client.delete(f"/audits/{aid}", headers=h(user_key)).status_code == 204


def test_audit_rejects_error_pages(client, user_key, monkeypatch):
    # напр. Cloudflare віддає 403 і сторінку «Just a moment...» замість сайту
    async def fake_fetch(url):
        page = "<html><head><title>Just a moment...</title></head><body></body></html>"
        return {"final_url": url, "status": 403, "html": page, "bytes": len(page)}

    monkeypatch.setattr("app.routers.audits.fetch_html", fake_fetch)
    before = len(client.get("/audits", headers=h(user_key)).json())
    r = client.post("/audits", json={"url": "https://example.com"}, headers=h(user_key))
    assert r.status_code == 502 and "403" in r.json()["detail"]
    assert len(client.get("/audits", headers=h(user_key)).json()) == before


@pytest.mark.parametrize("url", ["http://127.0.0.1/", "http://localhost:8000/admin", "http://10.0.0.5/",
                                 "ftp://example.com/", "http://169.254.169.254/latest/meta-data/"])
def test_audit_blocks_ssrf(url):
    with pytest.raises(fetcher.FetchError):
        asyncio.run(fetcher.validate_url(url))


# ---------------------------------------------------------------- rate limit і логування

def test_rate_limit_429(client, make_key):
    key = make_key(rate_limit=3)
    codes = [client.get("/me", headers=h(key)).status_code for _ in range(4)]
    assert codes == [200, 200, 200, 429]


def test_requests_are_logged(client, user_key, admin_key):
    client.get("/stats", headers=h(user_key))
    logs = client.get("/admin/logs", params={"path": "/stats"}, headers=h(admin_key)).json()
    assert logs and logs[0]["key_prefix"] == user_key[:10]


# ---------------------------------------------------------------- нові можливості

def test_project_duplicate_sort_and_scss(client, user_key):
    pid = client.post("/projects", json={"name": "Альфа", "heading_font": "Lora"}, headers=h(user_key)).json()["id"]
    client.post(f"/projects/{pid}/colors", json={"token": "primary", "hex": "#2563EB", "role": "brand"}, headers=h(user_key))
    r = client.post(f"/projects/{pid}/duplicate", headers=h(user_key))
    assert r.status_code == 201
    copy = r.json()
    assert copy["name"] == "Альфа (копія)" and copy["colors_count"] == 1 and copy["heading_font"] == "Lora"
    names = [p["name"] for p in client.get("/projects?sort=name&limit=100", headers=h(user_key)).json()["items"]]
    assert names == sorted(names, key=str.lower)
    found = client.get("/projects?q=а", headers=h(user_key)).json()["items"]
    assert any(p["id"] == copy["id"] for p in found)
    scss = client.get(f"/projects/{pid}/export?format=scss", headers=h(user_key)).text
    assert "$color-primary: #2563EB;" in scss and '$font-heading: "Lora"' in scss


def test_duplicate_foreign_project_404(client, user_key, other_key):
    pid = client.post("/projects", json={"name": "Чужий"}, headers=h(other_key)).json()["id"]
    assert client.post(f"/projects/{pid}/duplicate", headers=h(user_key)).status_code == 404


def test_shades_custom_count(client, user_key):
    data = client.get("/tools/colors/2563EB/shades?count=7", headers=h(user_key)).json()
    assert data["count"] == 7 and len(data["shades"]) == 7
    assert data["shades"][3]["hex"] == "#2563EB"          # базовий колір посередині
    lum = [cm.relative_luminance(cm.hex_to_rgb(s["hex"])) for s in data["shades"]]
    assert lum == sorted(lum, reverse=True)                # від світлого до темного
    assert client.get("/tools/colors/2563EB/shades?count=30", headers=h(user_key)).status_code == 422


def test_palette_locked_positions_local(client, user_key):
    locked = ["#111827", None, "#2563EB", None, None]
    data = client.post("/tools/palette", json={"locked": locked}, headers=h(user_key)).json()
    hexes = [c["hex"] for c in data["colors"]]
    assert data["source"] == "local" and len(hexes) == 5
    assert hexes[0] == "#111827" and hexes[2] == "#2563EB"
    assert len(set(hexes)) == 5


def _hsv(hex_value):
    return pal._hex_hsv(hex_value)


def test_palette_vivid_style_for_colormind():
    """Приглушені кольори Colormind стають яскравими; фон, текст і закріплений не змінюються."""
    dull = ["#FF0000", "#1EB894", "#BABD1F", "#B86B1E", "#111E2C"]
    locked = ["#FF0000", None, None, None, None]
    out = pal.apply_style(dull, locked, "vivid")
    assert out[0] == "#FF0000" and out[4] == "#111E2C" or cm.rgb_to_hsl(cm.hex_to_rgb(out[4]))[2] <= 14
    for c in out[1:4]:
        h, s, v = _hsv(c)
        assert s >= 85 and v >= 58                     # чисті насичені кольори, без оливкового й коричневого
    assert pal.apply_style(dull, locked, "balanced") == dull


def test_harmony_complementary_on_itten_wheel():
    """На колі Іттена до червоного доповнювальний — зелений, до синього — помаранчевий."""
    red = pal.harmony_palette(["#FF0000", None, None, None, None], "complementary", "vivid")
    assert red[0] == "#FF0000" and len(red) == 5
    assert 95 <= _hsv(red[1])[0] <= 150                # зелений
    blue = pal.harmony_palette(["#0057FF", None, None, None, None], "complementary", "vivid")
    assert 15 <= _hsv(blue[1])[0] <= 45                 # помаранчевий


def test_harmony_rules_and_styles(client, user_key):
    for rule in ("complementary", "split-complementary", "analogous", "triadic", "tetradic", "monochromatic"):
        data = client.post("/tools/palette", json={"rule": rule, "style": "pastel"}, headers=h(user_key)).json()
        assert data["source"] == "harmony" and data["rule"] == rule and len(data["colors"]) == 5
    tri = pal.harmony_palette([None] * 5, "triadic", "vivid")
    hues = [pal.rgb_to_ryb_hue(_hsv(c)[0]) for c in tri[:3]]
    assert all(100 <= pal.hue_gap(a, b) <= 140 for i, a in enumerate(hues) for b in hues[i + 1:])
    assert client.post("/tools/palette", json={"style": "neon"}, headers=h(user_key)).status_code == 422
    assert client.post("/tools/palette", json={"rule": "rainbow"}, headers=h(user_key)).status_code == 422


def test_colorblind_simulation(client, user_key):
    data = client.post("/tools/colorblind", json={"colors": ["#000000", "#FFFFFF", "#DC2626"]}, headers=h(user_key)).json()
    types = {s["type"]: s["colors"] for s in data["simulations"]}
    assert set(types) == {"protanopia", "deuteranopia", "tritanopia", "achromatopsia"}
    for colors in types.values():
        assert colors[0] == "#000000" and colors[1] == "#FFFFFF"   # чорне і біле не змінюються
    gray = types["achromatopsia"][2]
    assert gray[1:3] == gray[3:5] == gray[5:7]                       # лише відтінок сірого
    assert types["protanopia"][2] != "#DC2626"


def test_focus_outline_rule():
    page = ('<html lang="uk"><head><title>t</title><style>a:focus{outline:none} '
            'button:focus-visible{outline:0;box-shadow:0 0 0 3px red}</style></head>'
            '<body><main><h1>x</h1><a href="/">Головна</a></main></body></html>')
    issues = {i["rule"]: i for i in run_audit(page)["issues"]}
    assert "focus-outline" in issues and issues["focus-outline"]["count"] == 1
    assert issues["focus-outline"]["wcag_url"].endswith("focus-visible.html")
