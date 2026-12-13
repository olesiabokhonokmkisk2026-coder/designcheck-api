"""Правила аудиту доступності за WCAG 2.2.

Кожне правило отримує розібрану сторінку (BeautifulSoup) і повертає
список проблемних елементів. Підсумкова оцінка: 100 мінус штрафи за
порушені правила (залежно від серйозності). Це спрощена автоматична
перевірка: вона знаходить типові помилки розмітки, але не замінює
ручного тестування з екранним читачем.
"""

from collections import Counter

from bs4 import BeautifulSoup, Tag

SEVERITY_PENALTY = {"critical": 15, "serious": 8, "moderate": 4, "minor": 2}

GENERIC_LINK_TEXT = {
    "тут", "сюди", "детальніше", "докладніше", "читати далі", "більше", "посилання", "клікніть тут",
    "here", "click here", "read more", "more", "link", "learn more", "подробнее", "здесь",
}

NON_LABELABLE_INPUTS = {"hidden", "submit", "button", "reset", "image"}


def _snippet(el: Tag) -> str:
    """Короткий фрагмент HTML елемента для звіту."""
    s = str(el)
    s = " ".join(s.split())
    return s[:140] + ("…" if len(s) > 140 else "")


def _text(el: Tag) -> str:
    return " ".join(el.get_text(" ", strip=True).split())


def _has_accessible_name(el: Tag, soup: BeautifulSoup) -> bool:
    if el.get("aria-label", "").strip() or el.get("title", "").strip():
        return True
    labelledby = el.get("aria-labelledby", "").split()
    if any(soup.find(id=i) for i in labelledby):
        return True
    if _text(el):
        return True
    # кнопка чи посилання з картинкою всередині: ім'я береться з alt
    return any(img.get("alt", "").strip() for img in el.find_all("img"))


# ---------------------------------------------------------------- правила

def rule_html_lang(soup):
    html = soup.find("html")
    return [] if html is not None and html.get("lang", "").strip() else ["<html> без атрибута lang"]


def rule_title(soup):
    t = soup.find("title")
    return [] if t is not None and _text(t) else ["<title> відсутній або порожній"]


def rule_viewport_zoom(soup):
    meta = soup.find("meta", attrs={"name": "viewport"})
    if meta is None:
        return []
    content = meta.get("content", "").replace(" ", "").lower()
    bad = "user-scalable=no" in content or "user-scalable=0" in content
    for part in content.split(","):
        if part.startswith("maximum-scale="):
            try:
                bad = bad or float(part.split("=")[1]) < 2
            except ValueError:
                pass
    return [_snippet(meta)] if bad else []


def rule_img_alt(soup):
    # alt="" — коректно для декоративних зображень; проблема — відсутній атрибут
    return [_snippet(img) for img in soup.find_all("img") if not img.has_attr("alt")]


def rule_single_h1(soup):
    count = len(soup.find_all("h1"))
    if count == 1:
        return []
    return ["на сторінці немає <h1>"] if count == 0 else [f"на сторінці {count} заголовки <h1>"]


def rule_heading_order(soup):
    problems, prev = [], 0
    for h in soup.find_all(["h1", "h2", "h3", "h4", "h5", "h6"]):
        level = int(h.name[1])
        if prev and level > prev + 1:
            problems.append(f"після <h{prev}> одразу <h{level}>: «{_text(h)[:60]}»")
        prev = level
    return problems


def rule_form_labels(soup):
    labelled_ids = {lab.get("for") for lab in soup.find_all("label") if lab.get("for")}
    problems = []
    for el in soup.find_all(["input", "select", "textarea"]):
        if el.name == "input" and el.get("type", "text").lower() in NON_LABELABLE_INPUTS:
            continue
        ok = (
            (el.get("id") and el.get("id") in labelled_ids)
            or el.find_parent("label") is not None
            or el.get("aria-label", "").strip()
            or el.get("aria-labelledby", "").strip()
            or el.get("title", "").strip()
        )
        if not ok:
            problems.append(_snippet(el))
    return problems


def rule_button_name(soup):
    buttons = soup.find_all("button") + soup.find_all(attrs={"role": "button"})
    return [_snippet(b) for b in buttons if not _has_accessible_name(b, soup)]


def rule_link_name(soup):
    return [_snippet(a) for a in soup.find_all("a", href=True) if not _has_accessible_name(a, soup)]


def rule_generic_links(soup):
    return [_snippet(a) for a in soup.find_all("a", href=True) if _text(a).lower().strip(" .…→»") in GENERIC_LINK_TEXT]


def rule_duplicate_ids(soup):
    counts = Counter(el["id"] for el in soup.find_all(id=True))
    return [f'id="{i}" трапляється {n} рази' for i, n in counts.items() if n > 1]


def rule_positive_tabindex(soup):
    result = []
    for el in soup.find_all(attrs={"tabindex": True}):
        try:
            if int(el["tabindex"]) > 0:
                result.append(_snippet(el))
        except ValueError:
            pass
    return result


def rule_main_landmark(soup):
    return [] if soup.find("main") or soup.find(attrs={"role": "main"}) else ["немає <main> або role=\"main\""]


RULES = [
    # id, функція, серйозність, критерій WCAG, назва, порада
    ("html-lang", rule_html_lang, "serious", "3.1.1",
     "Не вказано мову сторінки",
     "Додайте <html lang=\"uk\">, щоб екранний читач вимовляв текст правильною мовою."),
    ("document-title", rule_title, "serious", "2.4.2",
     "Немає заголовка сторінки",
     "Додайте змістовний <title>: його першим чує користувач екранного читача і бачить у вкладці."),
    ("viewport-zoom", rule_viewport_zoom, "critical", "1.4.4",
     "Заборонено масштабування",
     "Приберіть user-scalable=no і maximum-scale < 2 з <meta name=\"viewport\">."),
    ("image-alt", rule_img_alt, "critical", "1.1.1",
     "Зображення без альтернативного тексту",
     "Додайте alt з описом змісту; для декоративних зображень — alt=\"\"."),
    ("single-h1", rule_single_h1, "moderate", "1.3.1",
     "Немає одного головного заголовка",
     "Сторінка має містити рівно один <h1>, що описує її зміст."),
    ("heading-order", rule_heading_order, "moderate", "1.3.1",
     "Пропущено рівні заголовків",
     "Не перестрибуйте рівні (h2 → h4): структура заголовків — це «зміст» для навігації."),
    ("form-label", rule_form_labels, "critical", "1.3.1 / 4.1.2",
     "Поля форми без підпису",
     "Зв'яжіть поле з <label for=\"…\"> або додайте aria-label. Placeholder не є підписом."),
    ("button-name", rule_button_name, "critical", "4.1.2",
     "Кнопки без доступної назви",
     "Кнопка-іконка має мати aria-label або прихований текст."),
    ("link-name", rule_link_name, "serious", "2.4.4 / 4.1.2",
     "Порожні посилання",
     "У посилання має бути текст або aria-label; для іконок — alt чи aria-label."),
    ("link-purpose", rule_generic_links, "minor", "2.4.4",
     "Неінформативний текст посилань",
     "Замість «тут» чи «детальніше» опишіть, куди веде посилання."),
    ("duplicate-id", rule_duplicate_ids, "minor", "4.1.1",
     "Повторювані id",
     "id має бути унікальним, інакше label і aria-посилання вказують не туди."),
    ("tabindex-positive", rule_positive_tabindex, "serious", "2.4.3",
     "Додатний tabindex",
     "tabindex > 0 ламає природний порядок фокусу; використовуйте 0 або -1."),
    ("main-landmark", rule_main_landmark, "minor", "1.3.1",
     "Немає основної області <main>",
     "Обгорніть основний вміст у <main>, щоб його можна було швидко знайти."),
]


def run_audit(html: str) -> dict:
    soup = BeautifulSoup(html, "html.parser")
    issues, score = [], 100
    for rule_id, fn, severity, wcag, title, hint in RULES:
        found = fn(soup)
        if not found:
            continue
        # штраф росте з кількістю порушень, але не більше ніж удвічі
        penalty = SEVERITY_PENALTY[severity] * (2 if len(found) >= 5 else 1)
        score -= penalty
        issues.append({
            "rule": rule_id,
            "severity": severity,
            "wcag": wcag,
            "title": title,
            "hint": hint,
            "count": len(found),
            "examples": found[:5],
        })
    order = list(SEVERITY_PENALTY)
    issues.sort(key=lambda i: (order.index(i["severity"]), -i["count"]))
    title = soup.find("title")
    stats = {
        "images": len(soup.find_all("img")),
        "links": len(soup.find_all("a", href=True)),
        "headings": len(soup.find_all(["h1", "h2", "h3", "h4", "h5", "h6"])),
        "form_fields": len(soup.find_all(["input", "select", "textarea"])),
        "buttons": len(soup.find_all("button")),
        "rules_checked": len(RULES),
        "rules_failed": len(issues),
    }
    return {
        "score": max(0, score),
        "page_title": _text(title)[:200] if title else None,
        "issues": issues,
        "stats": stats,
    }
