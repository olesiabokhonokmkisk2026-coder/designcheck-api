"""Правила аудиту доступності за WCAG 2.2.

Кожне правило отримує розібрану сторінку (BeautifulSoup) і повертає
список проблемних елементів. Підсумкова оцінка: 100 мінус штрафи за
порушені правила (залежно від серйозності). Це спрощена автоматична
перевірка: вона знаходить типові помилки розмітки, але не замінює
ручного тестування з екранним читачем.

Для кожного правила є пояснення простими словами: що не так, кому це
заважає, як виправити (з прикладом коду «було / стало») і посилання на
пояснення критерію WCAG на сайті W3C.
"""

import re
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
    problems = []
    for a in soup.find_all("a", href=True):
        if _has_accessible_name(a, soup):
            continue
        # aria-hidden + tabindex="-1" — посилання повністю сховане і від читача, і від клавіатури
        if a.get("aria-hidden") == "true" and a.get("tabindex") == "-1":
            continue
        problems.append(_snippet(a))
    return problems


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


OUTLINE_OFF = re.compile(r"outline\s*:\s*(none|0)(?![\d.])", re.I)
CSS_RULE = re.compile(r"([^{}]+)\{([^{}]*)\}")
FOCUS_REPLACEMENT = re.compile(r"(box-shadow|border(-color)?|text-decoration|background)\s*:", re.I)
INTERACTIVE_SELECTOR = re.compile(r"(:focus|^\s*\*\s*$|\b(a|button|input|select|textarea)\b)", re.I)


def rule_focus_outline(soup):
    """Прибраний контур фокусу у вбудованих стилях сторінки.

    Перевіряються лише <style> і атрибути style в самому HTML; зовнішні файли CSS
    не завантажуються, тому відсутність помилки не гарантує видимого фокусу."""
    problems = []
    for style in soup.find_all("style"):
        css = re.sub(r"/\*.*?\*/", "", style.get_text(), flags=re.S)
        for selector, body in CSS_RULE.findall(css):
            if OUTLINE_OFF.search(body) and INTERACTIVE_SELECTOR.search(selector) \
                    and ":focus-visible" not in selector and not FOCUS_REPLACEMENT.search(body):
                problems.append(" ".join(f"{selector.strip()} {{ {body.strip()} }}".split())[:140])
    for el in soup.find_all(["a", "button", "input", "select", "textarea"], style=True):
        if OUTLINE_OFF.search(el["style"]):
            problems.append(_snippet(el))
    return problems


def rule_main_landmark(soup):
    return [] if soup.find("main") or soup.find(attrs={"role": "main"}) else ["немає <main> або role=\"main\""]


WCAG_URL = "https://www.w3.org/WAI/WCAG22/Understanding/{}.html"

SEVERITY_INFO = {
    "critical": "критично: частина людей зовсім не зможе скористатися сторінкою",
    "serious": "серйозно: користуватися можна, але дуже незручно",
    "moderate": "помірно: заважає орієнтуватися на сторінці",
    "minor": "незначно: дрібниця, яку варто виправити",
}

# Кожне правило: id, функція перевірки, серйозність, критерії WCAG, назва,
# що не так, кому заважає, як виправити, приклад «було», приклад «стало», сторінка W3C.
RULES = [
    dict(id="html-lang", fn=rule_html_lang, severity="serious", wcag="3.1.1",
         title="Не вказано мову сторінки",
         problem="У коді сторінки не написано, якою мовою вона створена.",
         who="Незрячим людям: програма екранного читання вголос читатиме український текст з англійською вимовою, і його буде важко зрозуміти.",
         fix="Додайте атрибут lang з кодом мови до тегу <html>.",
         before="<html>", after='<html lang="uk">', wcag_page="language-of-page"),
    dict(id="document-title", fn=rule_title, severity="serious", wcag="2.4.2",
         title="Немає заголовка сторінки",
         problem="У сторінки немає назви в тезі <title> (вона показується на вкладці браузера).",
         who="Незрячим людям: назву сторінки екранний читач промовляє першою. Усім, хто має багато вкладок: їх неможливо розрізнити.",
         fix="Додайте змістовну назву: спочатку про що сторінка, потім назва сайту.",
         before="<title></title>", after="<title>Вступ 2027 | Львівська політехніка</title>", wcag_page="page-titled"),
    dict(id="viewport-zoom", fn=rule_viewport_zoom, severity="critical", wcag="1.4.4",
         title="Заборонено збільшувати сторінку",
         problem="Сторінка не дає збільшити себе пальцями на телефоні.",
         who="Людям зі слабким зором: вони не зможуть збільшити дрібний текст, щоб його прочитати.",
         fix="Приберіть user-scalable=no і maximum-scale менше 2 з тегу viewport.",
         before='<meta name="viewport" content="width=device-width, user-scalable=no">',
         after='<meta name="viewport" content="width=device-width, initial-scale=1">', wcag_page="resize-text"),
    dict(id="image-alt", fn=rule_img_alt, severity="critical", wcag="1.1.1",
         title="Зображення без опису",
         problem="У картинки немає атрибута alt, тобто текстового опису того, що на ній.",
         who="Незрячим людям: екранний читач скаже лише «зображення» або прочитає назву файлу, і зміст картинки загубиться.",
         fix="Опишіть у alt, що зображено і навіщо. Якщо картинка лише для краси, залиште alt порожнім (alt=\"\"), тоді читач її пропустить.",
         before='<img src="rector.jpg">', after='<img src="rector.jpg" alt="Ректор вручає дипломи випускникам">',
         wcag_page="non-text-content"),
    dict(id="single-h1", fn=rule_single_h1, severity="moderate", wcag="1.3.1",
         title="Немає одного головного заголовка",
         problem="На сторінці має бути рівно один заголовок першого рівня <h1>, а тут його немає або їх кілька.",
         who="Незрячим людям: вони часто переходять одразу до <h1>, щоб зрозуміти, про що сторінка.",
         fix="Залиште один <h1> з головною темою сторінки, решту заголовків зробіть <h2>, <h3>…",
         before="<h1>Новини</h1> … <h1>Події</h1>", after="<h1>Новини і події</h1> … <h2>Події</h2>",
         wcag_page="info-and-relationships"),
    dict(id="heading-order", fn=rule_heading_order, severity="moderate", wcag="1.3.1",
         title="Пропущено рівні заголовків",
         problem="Після заголовка одного рівня одразу йде заголовок на два рівні нижчий, наприклад після <h2> одразу <h4>.",
         who="Незрячим людям: заголовки для них як зміст книжки. Пропущений рівень схожий на зміст, де після «Розділ 2» одразу «2.1.1».",
         fix="Не перестрибуйте рівні. Якщо потрібен менший шрифт, змініть розмір у CSS, а не рівень заголовка.",
         before="<h2>Розклад</h2> <h4>Понеділок</h4>", after="<h2>Розклад</h2> <h3>Понеділок</h3>",
         wcag_page="info-and-relationships"),
    dict(id="form-label", fn=rule_form_labels, severity="critical", wcag="1.3.1 / 4.1.2",
         title="Поля форми без підпису",
         problem="Поле для введення не має підпису, пов'язаного з ним у коді. Сірий текст-підказка (placeholder) підписом не вважається: він зникає, щойно почнеш вводити.",
         who="Незрячим людям: читач скаже «поле редагування», але не скаже, що в нього вводити. Також людям із порушеннями пам'яті.",
         fix="Додайте <label for=\"…\"> з тим самим значенням, що й id поля, або атрибут aria-label.",
         before='<input id="email" placeholder="Пошта">',
         after='<label for="email">Електронна пошта</label> <input id="email">', wcag_page="info-and-relationships"),
    dict(id="button-name", fn=rule_button_name, severity="critical", wcag="4.1.2",
         title="Кнопки без назви",
         problem="Кнопка не має тексту, який можна прочитати. Найчастіше це кнопка лише з іконкою.",
         who="Незрячим людям і тим, хто керує комп'ютером голосом: читач скаже просто «кнопка», і незрозуміло, що вона робить.",
         fix="Додайте до кнопки-іконки атрибут aria-label з описом дії.",
         before='<button><svg>…</svg></button>', after='<button aria-label="Закрити меню"><svg>…</svg></button>',
         wcag_page="name-role-value"),
    dict(id="link-name", fn=rule_link_name, severity="serious", wcag="2.4.4 / 4.1.2",
         title="Посилання без назви",
         problem="Посилання не має тексту, тому незрозуміло, куди воно веде. Окремий випадок: посилання сховане від екранного читача (aria-hidden=\"true\"), але на нього все одно можна перейти клавішею Tab, і людина потрапляє на «порожнє місце».",
         who="Незрячим людям і тим, хто користується лише клавіатурою.",
         fix="Додайте до посилання текст або aria-label. Якщо посилання справді має бути сховане, додайте ще й tabindex=\"-1\", щоб на нього не можна було перейти клавішею Tab.",
         before='<a href="/facebook"><svg>…</svg></a>', after='<a href="/facebook" aria-label="Ми у Facebook"><svg>…</svg></a>',
         wcag_page="link-purpose-in-context"),
    dict(id="link-purpose", fn=rule_generic_links, severity="minor", wcag="2.4.4",
         title="Посилання з текстом «тут» чи «детальніше»",
         problem="Текст посилання нічого не каже про те, куди воно веде.",
         who="Незрячим людям: вони часто переглядають список усіх посилань сторінки, і там буде десять однакових «детальніше».",
         fix="Напишіть у посиланні, що саме відкриється.",
         before='<a href="/vstup">Детальніше</a>', after='<a href="/vstup">Правила вступу 2027</a>',
         wcag_page="link-purpose-in-context"),
    dict(id="duplicate-id", fn=rule_duplicate_ids, severity="minor", wcag="1.3.1",
         title="Повторювані ідентифікатори (id)",
         problem="Кілька елементів мають однаковий id, хоча він має бути унікальним.",
         who="Незрячим людям: підпис поля або опис елемента може «прив'язатися» не до того елемента.",
         fix="Дайте кожному елементу свій id.",
         before='<input id="name"> … <input id="name">', after='<input id="first-name"> … <input id="last-name">',
         wcag_page="info-and-relationships"),
    dict(id="tabindex-positive", fn=rule_positive_tabindex, severity="serious", wcag="2.4.3",
         title="Змінено порядок переходу клавішею Tab",
         problem="Елементу задано tabindex більший за 0, і клавіша Tab перестрибує на нього не в тому порядку, в якому елементи йдуть на сторінці.",
         who="Людям, які користуються лише клавіатурою: фокус «скаче» сторінкою, і вони губляться.",
         fix="Використовуйте tabindex=\"0\" (звичайний порядок) або tabindex=\"-1\" (не переходити клавішею).",
         before='<input tabindex="3">', after='<input>', wcag_page="focus-order"),
    dict(id="focus-outline", fn=rule_focus_outline, severity="serious", wcag="2.4.7",
         title="Прибрано контур фокусу",
         problem="У стилях сторінки для посилань, кнопок чи полів прибрано рамку фокусу (outline: none) і нічим її не замінено. Коли людина переходить клавішею Tab, не видно, де вона зараз.",
         who="Людям, які користуються лише клавіатурою: без видимого фокусу вони не знають, яку кнопку натиснуть.",
         fix="Не прибирайте outline або замініть його іншим помітним виділенням лише для клавіатури через :focus-visible.",
         before="button:focus { outline: none; }",
         after="button:focus-visible { outline: 3px solid #C8195F; outline-offset: 2px; }", wcag_page="focus-visible"),
    dict(id="main-landmark", fn=rule_main_landmark, severity="minor", wcag="1.3.1 / 2.4.1",
         title="Немає позначки основного вмісту <main>",
         problem="Головна частина сторінки не позначена тегом <main>.",
         who="Незрячим людям і тим, хто користується клавіатурою: з <main> можна одразу перейти до вмісту, а не слухати щоразу все меню.",
         fix="Обгорніть основний вміст сторінки (без шапки, меню і підвалу) тегом <main>.",
         before='<div class="content">…</div>', after='<main class="content">…</main>', wcag_page="bypass-blocks"),
]

RULES_BY_ID = {r["id"]: r for r in RULES}


def describe_issue(issue: dict) -> dict:
    """Додає до знайденої проблеми пояснення правила. Працює і для старих
    аудитів у базі, де збережено лише id правила, назву і приклади."""
    rule = RULES_BY_ID.get(issue.get("rule"))
    if rule is None:
        return issue
    return {
        **issue,
        "title": rule["title"],
        "severity_text": SEVERITY_INFO[rule["severity"]],
        "problem": rule["problem"],
        "who": rule["who"],
        "hint": rule["fix"],
        "fix_before": rule["before"],
        "fix_after": rule["after"],
        "wcag_url": WCAG_URL.format(rule["wcag_page"]),
    }


def run_audit(html: str) -> dict:
    soup = BeautifulSoup(html, "html.parser")
    issues, passed, score = [], [], 100
    for rule in RULES:
        found = rule["fn"](soup)
        if not found:
            passed.append({"rule": rule["id"], "title": rule["title"], "wcag": rule["wcag"]})
            continue
        # штраф росте з кількістю порушень, але не більше ніж удвічі
        penalty = SEVERITY_PENALTY[rule["severity"]] * (2 if len(found) >= 5 else 1)
        score -= penalty
        issues.append(describe_issue({
            "rule": rule["id"],
            "severity": rule["severity"],
            "wcag": rule["wcag"],
            "count": len(found),
            "penalty": penalty,
            "examples": found[:5],
        }))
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
        "passed_rules": passed,
    }
    return {
        "score": max(0, score),
        "page_title": _text(title)[:200] if title else None,
        "issues": issues,
        "stats": stats,
    }
