/*
 * Вебінтерфейс до DesignCheck API.
 *
 * Чистий JavaScript без фреймворків. Сайт складається з «сторінок», які
 * перемикаються за адресою після # (#/projects, #/tools/contrast …), тож
 * сторінка браузера не перезавантажується. Уся основна логіка (контраст,
 * експорт, аудит, палітри, симуляція дальтонізму) працює на сервері; сайт
 * лише надсилає запити до API і показує відповіді.
 */

"use strict";

// ================================================================ адреса API
// olesia-bokhonok.<домен>  -> api.olesia-bokhonok.<домен>
// api.<…>/app/             -> той самий домен
// локально                 -> http://127.0.0.1:8000
const API_BASE = (() => {
  const host = location.hostname;
  if (host === "localhost" || host === "127.0.0.1" || location.protocol === "file:") return "http://127.0.0.1:8000";
  if (host.startsWith("api.")) return location.origin;
  return `${location.protocol}//api.${host}`;
})();

const ROLES = {
  brand: "Бренд", text: "Текст", "text-muted": "Другорядний текст", background: "Фон", surface: "Поверхня",
  border: "Рамка", success: "Успіх", warning: "Попередження", error: "Помилка", info: "Інформація", accent: "Акцент",
};
const SEVERITY = { critical: "критично", serious: "серйозно", moderate: "помірно", minor: "незначно" };
const SEVERITY_TEXT = {
  critical: "частина людей зовсім не зможе скористатися сторінкою",
  serious: "користуватися можна, але дуже незручно",
  moderate: "заважає орієнтуватися на сторінці",
  minor: "дрібниця, яку варто виправити",
};
const FIELD_NAMES = { name: "Назва", hex: "Колір", token: "Назва токена", url: "Адреса", role: "Роль", description: "Опис", colors: "Кольори", locked: "Кольори палітри" };

const state = {
  key: null,
  fonts: null,            // каталог шрифтів (завантажується один раз)
  fontsSource: null,
  loadedFonts: new Set(), // шрифти, підключені для попереднього перегляду
  palettes: [],           // палітри на сторінці генератора
  audit: null,            // відкритий аудит
  auditFilter: "all",
  preview: null,          // стан живого прев'ю
};

// ================================================================ утиліти
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// Екранування HTML: дані від API і від користувача вставляються в сторінку тільки
// через цю функцію, щоб текст на кшталт <script> не виконався (захист від XSS).
function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function fmtDate(iso, withYear = false) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso);
  return d.toLocaleString("uk-UA", { day: "2-digit", month: "2-digit", ...(withYear ? { year: "numeric" } : {}), hour: "2-digit", minute: "2-digit" });
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}

const store = {
  get(k, fallback = null) { try { const v = localStorage.getItem(k); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* приватний режим — не зберігаємо */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ігноруємо */ } },
};

function debounce(fn, ms = 300) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// ---------- колір (лише для відображення; остаточні розрахунки робить сервер)
function cleanHex(v) {
  const m = String(v).trim().replace(/^#/, "").match(/^([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
  return "#" + h.toUpperCase();
}
const toHex = (r, g, b) => "#" + [r, g, b].map((x) => Math.round(Math.min(255, Math.max(0, x))).toString(16).padStart(2, "0")).join("").toUpperCase();
function hexToRgb(hex) { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}
function hslToRgb(h, s, l) {
  s /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}
// Приймає HEX (#2563EB, 2563eb, #26e), RGB (rgb(37, 99, 235) або 37,99,235) чи HSL (hsl(221, 83%, 53%))
function parseColor(input) {
  const v = String(input).trim().toLowerCase();
  const hex = cleanHex(v);
  if (hex) return hex;
  let m = v.match(/^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})/) || v.match(/^(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})$/);
  if (m) { const c = m.slice(1, 4).map(Number); return c.every((x) => x <= 255) ? toHex(...c) : null; }
  m = v.match(/^hsla?\(\s*(\d{1,3}(?:\.\d+)?)\s*[, ]\s*(\d{1,3}(?:\.\d+)?)%?\s*[, ]\s*(\d{1,3}(?:\.\d+)?)%?/);
  if (m) { const [h, s, l] = m.slice(1, 4).map(Number); return s <= 100 && l <= 100 ? toHex(...hslToRgb(h % 360, s, l)) : null; }
  return null;
}
const rgbText = (hex) => `rgb(${hexToRgb(hex).join(", ")})`;
const hslText = (hex) => { const [h, s, l] = rgbToHsl(hexToRgb(hex)); return `hsl(${h}, ${s}%, ${l}%)`; };
function luminance(hex) {
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const [r, g, b] = hexToRgb(hex).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); }
const inkOn = (hex) => (contrast(hex, "#FFFFFF") >= contrast(hex, "#1A1C23") ? "#FFFFFF" : "#1A1C23");

// ---------- сповіщення, копіювання, стани кнопок
function toast(message, kind = "info") {
  const t = $("#toast");
  t.textContent = message;
  t.className = `toast show ${kind}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = "toast"), kind === "error" ? 5000 : 3000);
}

async function copyText(text, label = text) {
  try { await navigator.clipboard.writeText(text); toast(`Скопійовано: ${label}`, "success"); }
  catch { toast("Не вдалося скопіювати. Виділіть текст і натисніть Ctrl+C.", "error"); }
}

function download(filename, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
  toast(`Файл ${filename} завантажено`, "success");
}

// Кнопка показує, що дія виконується, і не дає натиснути вдруге
async function withBusy(btn, label, fn) {
  const text = btn.textContent;
  btn.setAttribute("aria-busy", "true"); btn.disabled = true; btn.textContent = label;
  try { return await fn(); } finally { btn.removeAttribute("aria-busy"); btn.disabled = false; btn.textContent = text; }
}

const loadingHtml = (text) => `<div class="card loading" role="status"><span class="spinner" aria-hidden="true"></span> ${esc(text)}</div>`;

// ================================================================ запит до API
// Повертає дані або кидає Error з поясненням людською мовою.
async function api(path, { method = "GET", body, auth = true, raw = false, key } = {}) {
  const headers = {};
  if (auth) {
    const k = key ?? state.key;
    if (!k) { const e = new Error("Спершу введіть ключ API у налаштуваннях."); e.status = 401; throw e; }
    headers["X-API-Key"] = k;
  }
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let res;
  try {
    res = await fetch(API_BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error("Немає з'єднання з API. Перевірте інтернет і спробуйте ще раз.");
  }
  if (auth && key === undefined) {
    if (res.status === 401) setKeyStatus(false);
    else if (res.status < 500) setKeyStatus(true, res.headers.get("X-RateLimit-Remaining"), res.headers.get("X-RateLimit-Limit"));
  }
  if (res.status === 204) return null;
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const err = new Error(humanError(res, data));
    err.status = res.status;
    throw err;
  }
  return raw ? res.text() : res.json();
}

function humanError(res, data) {
  const d = data.detail;
  if (res.status === 422 && Array.isArray(d)) {
    return "Перевірте дані: " + d.map((e) => {
      const field = FIELD_NAMES[e.loc?.[e.loc.length - 1]] || e.loc?.[e.loc.length - 1] || "поле";
      const msg = String(e.msg || "").replace(/^Value error, /, "");
      return `${field} — ${msg}`;
    }).join("; ");
  }
  if (res.status === 401) return "Ключ API не прийнято. Перевірте його в налаштуваннях.";
  if (res.status === 403) return "Для цієї дії потрібен ключ адміністратора.";
  if (res.status === 429) return `Забагато запитів за хвилину. Спробуйте через ${res.headers.get("Retry-After") || 60} с.`;
  if (typeof d === "string") return d;
  if (res.status >= 500) return "Сервер не зміг виконати запит. Спробуйте ще раз за хвилину.";
  return `Помилка ${res.status}`;
}

// ================================================================ тема
function applyTheme(pref) {
  const dark = pref === "dark" || (pref === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $("#themeToggle").setAttribute("aria-pressed", String(dark));
  $("#themeLabel").textContent = dark ? "Увімкнути світлу тему" : "Увімкнути темну тему";
  $("#themeToggle").title = $("#themeLabel").textContent;
}
function themePref() { try { return localStorage.getItem("theme") || "light"; } catch { return "light"; } }
function setThemePref(pref) { try { localStorage.setItem("theme", pref); } catch { /* ігноруємо */ } applyTheme(pref); }
$("#themeToggle").addEventListener("click", () => setThemePref(document.documentElement.dataset.theme === "dark" ? "light" : "dark"));
applyTheme(themePref());

// ================================================================ контрольна шкала
// Смужка під шапкою показує кольори відкритого проєкту, як контрольна шкала
// на друкованому відбитку. Без проєкту — кольори тріадного друку (CMYK).
const PROCESS_COLORS = ["#00A3E0", "#C8195F", "#FFD400", "#1A1C23", "#8A8F9C", "#DCDFE5"];
function setProofStrip(colors) {
  const list = colors && colors.length ? colors : PROCESS_COLORS;
  $("#proofStrip").innerHTML = list.map((c) => `<span style="background:${esc(c)}"></span>`).join("");
}

// ================================================================ ключ API
function loadKey() { try { return localStorage.getItem("apiKey"); } catch { return null; } }
function saveKey(k) { try { k ? localStorage.setItem("apiKey", k) : localStorage.removeItem("apiKey"); } catch { /* ігноруємо */ } }

// Кнопка ключа показує префікс ключа і скільки запитів ще можна зробити цієї хвилини
function setKeyStatus(ok, remaining, limit) {
  $("#keyDot").className = "dot " + (ok === true ? "ok" : ok === false ? "bad" : "");
  const btn = $("#keyButton");
  if (!state.key) { $("#keyLabel").textContent = "Ключ не задано"; btn.title = "Ввести ключ API"; return; }
  if (ok === false) { $("#keyLabel").textContent = "Ключ недійсний"; btn.title = "Ключ не прийнято. Введіть інший"; return; }
  const quota = remaining != null && limit != null ? `, ${remaining} з ${limit}` : "";
  $("#keyLabel").textContent = `${state.key.slice(0, 10)}…${quota}`;
  btn.title = quota ? `Цієї хвилини ще можна зробити ${remaining} запитів із ${limit}` : `Ключ ${state.key.slice(0, 10)}…`;
}

function openKeyDialog() {
  $("#keyInput").value = state.key || "";
  $("#keyError").textContent = "";
  $("#keyDialog").showModal();
}
$("#keyButton").addEventListener("click", () => { location.hash = "#/settings"; });

// Ключ перевіряється запитом /me до збереження
async function verifyAndSaveKey(raw, errorEl, btn) {
  const k = raw.trim();
  if (!/^sk_[\w-]{20,}$/.test(k)) { errorEl.textContent = "Ключ має починатися з sk_ і містити щонайменше 20 символів після префікса."; return false; }
  return withBusy(btn, "Перевіряю…", async () => {
    try {
      const me = await api("/me", { key: k });
      state.key = k; saveKey(k); setKeyStatus(true);
      toast(`Ключ прийнято: ${me.name}`, "success");
      return true;
    } catch (e) {
      errorEl.textContent = e.status === 401 ? "Сервер не прийняв цей ключ: він неправильний або відкликаний." : e.message;
      return false;
    }
  });
}
$("#keyForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (await verifyAndSaveKey($("#keyInput").value, $("#keyError"), $("#keySave"))) { $("#keyDialog").close(); render(); }
});

// показати / сховати значення секретного поля
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-toggle-secret]");
  if (!b) return;
  const input = document.getElementById(b.dataset.toggleSecret);
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  b.textContent = show ? "Сховати" : "Показати";
});
$$("[data-close]").forEach((b) => b.addEventListener("click", () => b.closest("dialog").close()));

// ================================================================ підтвердження
function confirmAction(title, text, okLabel = "Видалити") {
  const d = $("#confirmDialog");
  $("#confirmTitle").textContent = title;
  $("#confirmText").textContent = text;
  $("#confirmOk").textContent = okLabel;
  d.returnValue = "";
  d.showModal();
  return new Promise((resolve) => d.addEventListener("close", () => resolve(d.returnValue === "ok"), { once: true }));
}

// ================================================================ спільні дані
async function getProjects(params = "") {
  const data = await api(`/projects?limit=100${params}`);
  return data.items;
}

async function ensureFonts() {
  if (state.fonts) return state.fonts;
  const data = await api("/fonts?limit=200&cyrillic=true");
  state.fonts = data.items;
  state.fontsSource = data.source;
  return state.fonts;
}

// Підвантажує шрифт з Google Fonts лише для попереднього перегляду
function loadFontCss(family) {
  if (!family || state.loadedFonts.has(family)) return;
  state.loadedFonts.add(family);
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}:wght@400;500;600;700;800&display=swap`;
  document.head.append(link);
}

function projectOptions(projects, selected, empty = "Оберіть проєкт") {
  return `<option value="">${esc(empty)}</option>` + projects.map((p) => `<option value="${p.id}" ${String(p.id) === String(selected) ? "selected" : ""}>${esc(p.name)}</option>`).join("");
}

const scoreColor = (s) => (s >= 90 ? "var(--pass)" : s >= 60 ? "var(--warm)" : "var(--fail)");
const scoreStatus = (s) => (s >= 90 ? ["pass", "Добре"] : s >= 60 ? ["warn", "Є проблеми"] : ["fail", "Серйозні проблеми"]);

// Додає колір у проєкт; якщо така назва токена вже є — додає до неї номер
async function addColorSafe(projectId, token, hex, role) {
  for (let i = 0; i < 20; i++) {
    const name = i === 0 ? token : `${token}-${i + 1}`;
    try { return await api(`/projects/${projectId}/colors`, { method: "POST", body: { token: name, hex, role } }); }
    catch (e) { if (e.status !== 409) throw e; }
  }
  throw new Error(`Не вдалося підібрати вільну назву для токена ${token}`);
}

const slug = (s) => String(s).toLowerCase().trim().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").replace(/^(\d)/, "c$1").slice(0, 30) || "color";

// ================================================================ маршрутизація
const view = () => $("#view");

const ROUTES = [
  [/^$/, "home", "Головна", pageHome],
  [/^projects$/, "projects", "Мої проєкти", pageProjects],
  [/^projects\/(\d+)$/, "projects", "Проєкт", pageProject],
  [/^tools\/contrast$/, "tools/contrast", "Контраст WCAG", pageContrast],
  [/^tools\/palette$/, "tools/palette", "Генератор палітр", pagePalette],
  [/^tools\/shades$/, "tools/shades", "Шкала відтінків", pageShades],
  [/^tools\/fonts$/, "tools/fonts", "Шрифтові пари", pageFonts],
  [/^tools\/colorblind$/, "tools/colorblind", "Симулятор дальтонізму", pageColorblind],
  [/^audit$/, "audit", "Аудит доступності", pageAudit],
  [/^audit\/(\d+)$/, "audit", "Аудит доступності", pageAudit],
  [/^history$/, "history", "Історія перевірок", pageHistory],
  [/^export$/, "export", "Експорт токенів", pageExport],
  [/^export\/(\d+)$/, "export", "Експорт токенів", pageExport],
  [/^preview$/, "preview", "Живе прев'ю", pagePreview],
  [/^preview\/(\d+)$/, "preview", "Живе прев'ю", pagePreview],
  [/^settings$/, "settings", "Налаштування", pageSettings],
];

function parseHash() {
  const [path, query = ""] = location.hash.replace(/^#\/?/, "").split("?");
  return { path: path.replace(/\/$/, ""), params: new URLSearchParams(query) };
}

let renderToken = 0;
async function render() {
  const { path, params } = parseHash();
  const match = ROUTES.find(([re]) => re.test(path));
  const token = ++renderToken;
  closeMenu();
  setProofStrip();
  view().onclick = null;   // обробник кліків попередньої сторінки не має спрацьовувати на новій
  if (!match) {
    document.title = "Сторінку не знайдено — DesignCheck";
    view().innerHTML = `<div class="card empty"><h1>Такої сторінки немає</h1><p>Можливо, посилання застаріло.</p><a class="btn primary" href="#/">На головну</a></div>`;
    return;
  }
  const [re, route, title, page] = match;
  document.title = `${title} — DesignCheck`;
  $$(".nav a").forEach((a) => (a.dataset.route === route ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  const args = path.match(re).slice(1);
  try {
    await page(...args, params, () => token === renderToken);
  } catch (e) {
    if (token !== renderToken) return;
    view().innerHTML = `<div class="card empty"><h1>Не вдалося завантажити сторінку</h1><p>${esc(e.message)}</p>
      ${e.status === 401 ? `<a class="btn primary" href="#/settings">Відкрити налаштування ключа</a>` : `<button class="btn primary" type="button" onclick="render()">Спробувати ще раз</button>`}</div>`;
  }
}
window.addEventListener("hashchange", () => { render(); $("#main").focus({ preventScroll: true }); window.scrollTo(0, 0); });

// Сторінки, яким потрібен ключ, показують підказку замість помилки
function needKey(title) {
  if (state.key) return false;
  view().innerHTML = `<div class="page-head"><div><h1>${esc(title)}</h1></div></div>
    <div class="card empty"><h2>Потрібен ключ доступу</h2><p>Цей розділ працює з API, тому спершу введіть ключ, який видав адміністратор сервісу.</p>
    <button class="btn primary" type="button" id="needKeyBtn">Ввести ключ</button></div>`;
  $("#needKeyBtn").addEventListener("click", openKeyDialog);
  return true;
}

// ---------- мобільне меню
function closeMenu() {
  $("#sidenav").classList.remove("open");
  $("#scrim").hidden = true;
  $("#menuButton").setAttribute("aria-expanded", "false");
}
$("#menuButton").addEventListener("click", () => {
  const open = !$("#sidenav").classList.contains("open");
  $("#sidenav").classList.toggle("open", open);
  $("#scrim").hidden = !open;
  $("#menuButton").setAttribute("aria-expanded", String(open));
  if (open) $(".nav a").focus();
});
$("#scrim").addEventListener("click", closeMenu);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("#sidenav").classList.contains("open")) { closeMenu(); $("#menuButton").focus(); } });

// ================================================================ ГОЛОВНА
const TOOL_CARDS = [
  ["#/projects", "Мої проєкти", "Дизайн-системи: кольори, шрифти, матриця контрастів.", "M4 6h16M4 12h16M4 18h10"],
  ["#/tools/contrast", "Контраст WCAG", "Чи прочитають текст на цьому фоні: AA, AAA, поради.", "M12 3a9 9 0 1 0 0 18V3Z"],
  ["#/tools/palette", "Генератор палітр", "Гармонійні палітри Colormind з закріпленням кольорів.", "M4 4h4v16H4zM10 4h4v16h-4zM16 4h4v16h-4z"],
  ["#/tools/shades", "Шкала відтінків", "Від найсвітлішого до найтемнішого, з HEX, RGB, HSL.", "M3 12h18M3 6h18M3 18h18"],
  ["#/tools/fonts", "Шрифтові пари", "Шрифт для тексту до заголовка, з кирилицею і CSS.", "M5 19 11 5l6 14M7.5 14h7"],
  ["#/tools/colorblind", "Симулятор дальтонізму", "Як вашу палітру бачать люди з порушенням кольоросприйняття.", "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"],
  ["#/audit", "Аудит доступності", "Перевірка сайту за правилами WCAG 2.2 з поясненнями.", "m5 12 4 4 10-10"],
  ["#/export", "Експорт токенів", "CSS, SCSS, JSON (W3C) і Tailwind для розробників.", "M12 3v12m0 0 4-4m-4 4-4-4M4 21h16"],
  ["#/preview", "Живе прев'ю", "Кнопки, форми й картки у кольорах вашого проєкту.", "M3 5h18v14H3zM3 9h18"],
];

async function pageHome(params, alive) {
  view().innerHTML = `
    <section class="home-hero">
      <div>
        <h1>Дизайн-система, яку зможе прочитати кожен</h1>
        <p class="lead">Збирайте кольори й шрифти продукту, перевіряйте контраст за WCAG, генеруйте палітри та перевіряйте доступність сайтів. Усе в одному місці.</p>
        <div class="row">
          <a class="btn primary" href="#/projects">Мої проєкти</a>
          <a class="btn" href="#/audit">Перевірити сайт</a>
        </div>
      </div>
      <div class="quick-stats" id="homeStats" aria-label="Коротка статистика">
        <div><b>—</b><span>проєктів</span></div><div><b>—</b><span>кольорів</span></div><div><b>—</b><span>середня оцінка аудитів</span></div>
      </div>
    </section>
    <h2 class="sr-only">Інструменти</h2>
    <div class="tool-cards">
      ${TOOL_CARDS.map(([href, title, text, icon]) => `
        <a class="tool-card" href="${href}">
          <span class="tool-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22"><path d="${icon}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
          <h3>${title}</h3><p>${text}</p>
        </a>`).join("")}
    </div>
    <div class="grid-2 home-lists" id="homeLists"></div>`;
  if (!state.key) {
    $("#homeLists").innerHTML = `<div class="card"><h2>Почніть з ключа</h2><p class="muted" style="margin:8px 0 16px">Щоб зберігати проєкти й запускати перевірки, введіть ключ доступу до API.</p><button class="btn primary" type="button" id="homeKey">Ввести ключ</button></div>`;
    $("#homeKey").addEventListener("click", openKeyDialog);
    return;
  }
  const [stats, projects, audits] = await Promise.all([api("/stats"), getProjects("&limit=5"), api("/audits?limit=5")]);
  if (!alive()) return;
  $("#homeStats").innerHTML = `
    <div><b>${stats.projects}</b><span>${plural(stats.projects, "проєкт", "проєкти", "проєктів")}</span></div>
    <div><b>${stats.colors}</b><span>${plural(stats.colors, "колір", "кольори", "кольорів")} у токенах</span></div>
    <div><b>${stats.audit_score_avg ?? "—"}</b><span>середня оцінка ${stats.audits} ${plural(stats.audits, "аудиту", "аудитів", "аудитів")}</span></div>`;
  $("#homeLists").innerHTML = `
    <div class="card"><div class="card-head"><h2>Останні проєкти</h2><a href="#/projects" class="small">Усі проєкти</a></div>
      ${projects.length ? `<ul class="mini-list">${projects.slice(0, 5).map((p) => `<li><span class="chip-swatch" style="background:${esc(p.palette[0] || "var(--line)")}"></span><a href="#/projects/${p.id}">${esc(p.name)}</a><span class="spacer"></span><span class="muted small">${fmtDate(p.updated_at)}</span></li>`).join("")}</ul>`
        : `<p class="muted">Проєктів ще немає. <a href="#/projects">Створіть перший</a>.</p>`}</div>
    <div class="card"><div class="card-head"><h2>Останні перевірки сайтів</h2><a href="#/history" class="small">Уся історія</a></div>
      ${audits.length ? `<ul class="mini-list">${audits.map((a) => `<li><span class="score-pill" style="color:${scoreColor(a.score)}">${a.score}</span><a href="#/audit/${a.id}">${esc(a.url.replace(/^https?:\/\//, ""))}</a><span class="spacer"></span><span class="muted small">${fmtDate(a.created_at)}</span></li>`).join("")}</ul>`
        : `<p class="muted">Перевірок ще не було. <a href="#/audit">Перевірте перший сайт</a>.</p>`}</div>`;
}

// ================================================================ ПРОЄКТИ
async function pageProjects(params, alive) {
  if (needKey("Мої проєкти")) return;
  const sort = store.get("projectsSort", "updated");
  view().innerHTML = `
    <div class="page-head"><div><h1>Мої проєкти</h1><p>Проєкт — це кольори та шрифти однієї дизайн-системи. Сервіс перевіряє їхній контраст і готує код для розробників.</p></div>
      <button class="btn primary" type="button" id="newProject">Новий проєкт</button></div>
    <div class="toolbar">
      <label class="sr-only" for="projectSearch">Пошук проєкту</label>
      <input type="search" id="projectSearch" placeholder="Пошук за назвою" value="${esc(params.get("q") || "")}">
      <label class="sr-only" for="projectSort">Сортування</label>
      <select id="projectSort">
        <option value="updated" ${sort === "updated" ? "selected" : ""}>Нещодавно змінені</option>
        <option value="created" ${sort === "created" ? "selected" : ""}>Нещодавно створені</option>
        <option value="name" ${sort === "name" ? "selected" : ""}>За назвою (А–Я)</option>
      </select>
    </div>
    <div id="projectGrid">${loadingHtml("Завантажую проєкти…")}</div>`;
  $("#newProject").addEventListener("click", () => openProjectDialog());
  const reload = async () => {
    const q = $("#projectSearch").value.trim();
    const s = $("#projectSort").value;
    store.set("projectsSort", s);
    try {
      const items = await getProjects(`&sort=${s}${q ? `&q=${encodeURIComponent(q)}` : ""}`);
      if (alive()) renderProjectGrid(items, q);
    } catch (e) { toast(e.message, "error"); }
  };
  $("#projectSearch").addEventListener("input", debounce(reload, 350));
  $("#projectSort").addEventListener("change", reload);
  await reload();
}

function renderProjectGrid(items, q) {
  const grid = $("#projectGrid");
  if (!items.length) {
    grid.innerHTML = q
      ? `<div class="card empty"><h2>Нічого не знайдено</h2><p>Немає проєктів, у назві яких є «${esc(q)}».</p></div>`
      : `<div class="card empty"><h2>Тут з'являться ваші дизайн-системи</h2><p>Створіть проєкт, додайте кольори й шрифти, і сервіс покаже, які пари «текст на фоні» читаються погано.</p><button class="btn primary" type="button" data-action="new">Створити перший проєкт</button></div>`;
  } else {
    grid.innerHTML = `<div class="project-grid">${items.map((p) => `
      <article class="project-card">
        <div class="pc-palette" aria-hidden="true">${p.palette.map((c) => `<span style="background:${esc(c)}"></span>`).join("")}</div>
        <div class="pc-body">
          <h2><a href="#/projects/${p.id}">${esc(p.name)}</a></h2>
          ${p.description ? `<p class="pc-desc">${esc(p.description)}</p>` : ""}
          <p class="pc-meta">${p.colors_count} ${plural(p.colors_count, "колір", "кольори", "кольорів")}${p.heading_font || p.body_font ? `, шрифти ${esc([p.heading_font, p.body_font].filter(Boolean).join(" + "))}` : ""}</p>
          <p class="pc-meta">Створено ${fmtDate(p.created_at, true)}, змінено ${fmtDate(p.updated_at)}</p>
        </div>
        <div class="pc-actions">
          <a class="btn small" href="#/projects/${p.id}">Відкрити</a>
          <button class="btn small ghost" type="button" data-action="duplicate" data-id="${p.id}">Дублювати</button>
          <span class="spacer"></span>
          <button class="btn small ghost danger" type="button" data-action="delete" data-id="${p.id}" data-name="${esc(p.name)}">Видалити</button>
        </div>
      </article>`).join("")}</div>`;
  }
  grid.onclick = async (e) => {
    const b = e.target.closest("[data-action]");
    if (!b) return;
    if (b.dataset.action === "new") return openProjectDialog();
    if (b.dataset.action === "duplicate") await duplicateProject(b.dataset.id, b);
    if (b.dataset.action === "delete") await deleteProject(b.dataset.id, b.dataset.name);
  };
}

async function duplicateProject(id, btn) {
  await withBusy(btn, "Копіюю…", async () => {
    try {
      const p = await api(`/projects/${id}/duplicate`, { method: "POST" });
      toast(`Створено копію: ${p.name}`, "success");
      location.hash = `#/projects/${p.id}`;
    } catch (e) { toast(e.message, "error"); }
  });
}

async function deleteProject(id, name) {
  if (!(await confirmAction("Видалити проєкт?", `Проєкт «${name}» буде видалено разом з усіма кольорами. Аудити, прив'язані до нього, залишаться в історії. Цю дію не можна скасувати.`))) return;
  try {
    await api(`/projects/${id}`, { method: "DELETE" });
    toast(`Проєкт «${name}» видалено`, "success");
    if (location.hash === "#/projects") render(); else location.hash = "#/projects";
  } catch (e) { toast(e.message, "error"); }
}

// ---------- діалог проєкту
async function openProjectDialog(project = null, onSaved = null) {
  const form = $("#projectForm");
  form.reset();
  form.dataset.id = project?.id ?? "";
  form.onSaved = onSaved;
  $("#projectTitle").textContent = project ? "Редагувати проєкт" : "Новий проєкт";
  $("#projectError").textContent = "";
  $("#projectDialog").showModal();
  form.elements.name.value = project?.name ?? "";
  form.elements.description.value = project?.description ?? "";
  try {
    const fonts = await ensureFonts();
    const options = `<option value="">Не вибрано</option>` + fonts.map((f) => `<option value="${esc(f.family)}">${esc(f.family)}</option>`).join("");
    for (const k of ["heading_font", "body_font"]) {
      const select = form.elements[k], value = project?.[k] ?? "";
      select.innerHTML = options;
      // шрифт проєкту може бути відсутній у каталозі — додаємо його, щоб не загубити
      if (value && ![...select.options].some((o) => o.value === value)) select.add(new Option(value, value), 1);
      select.value = value;
    }
  } catch { /* без каталогу шрифтів форма теж працює */ }
}

$("#projectForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target, f = form.elements;
  const name = f.name.value.trim();
  if (name.length < 2) { $("#projectError").textContent = "Назва має містити щонайменше 2 символи."; f.name.setAttribute("aria-invalid", "true"); f.name.focus(); return; }
  f.name.removeAttribute("aria-invalid");
  const body = {};
  for (const k of ["name", "description", "heading_font", "body_font"]) body[k] = f[k].value.trim() || null;
  const id = form.dataset.id;
  try {
    const p = id ? await api(`/projects/${id}`, { method: "PATCH", body }) : await api("/projects", { method: "POST", body });
    $("#projectDialog").close();
    toast(id ? "Зміни збережено" : `Проєкт «${p.name}» створено`, "success");
    if (form.onSaved) form.onSaved(p); else if (id) render(); else location.hash = `#/projects/${p.id}`;
  } catch (err) { $("#projectError").textContent = err.message; }
});

// ---------- сторінка проєкту
async function pageProject(id, params, alive) {
  if (needKey("Проєкт")) return;
  view().innerHTML = loadingHtml("Завантажую проєкт…");
  const [p, matrix, audits] = await Promise.all([api(`/projects/${id}`), api(`/projects/${id}/contrast`), api(`/audits?project_id=${id}&limit=10`)]);
  if (!alive()) return;
  setProofStrip(p.colors.map((c) => c.hex));
  loadFontCss(p.heading_font); loadFontCss(p.body_font);
  const roleOptions = Object.entries(ROLES).map(([v, t]) => `<option value="${v}">${t}</option>`).join("");
  view().innerHTML = `
    <a class="back" href="#/projects">← Усі проєкти</a>
    <div class="card">
      <div class="project-head">
        <div>
          <h1>${esc(p.name)}</h1>
          ${p.description ? `<p class="muted" style="margin-top:6px">${esc(p.description)}</p>` : ""}
          <p class="dates">Створено ${fmtDate(p.created_at, true)}, востаннє змінено ${fmtDate(p.updated_at, true)}</p>
          <div class="fonts-line"><span>Заголовки: <b>${esc(p.heading_font || "не вибрано")}</b></span><span>Текст: <b>${esc(p.body_font || "не вибрано")}</b></span></div>
          ${p.heading_font || p.body_font ? `<div class="font-preview">
            <p class="font-preview-h" style="font-family:'${esc(p.heading_font || "")}', var(--font-display)">${esc(p.name)}</p>
            <p class="font-preview-b" style="font-family:'${esc(p.body_font || "")}', var(--font-body)">Так виглядатиме основний текст вашого продукту: спокійний, зручний для читання абзац.</p></div>` : ""}
        </div>
        <div class="row">
          <a class="btn small" href="#/preview/${p.id}">Живе прев'ю</a>
          <a class="btn small" href="#/export/${p.id}">Експорт</a>
          <button class="btn small" data-action="edit" type="button">Редагувати</button>
          <button class="btn small" data-action="duplicate" type="button">Дублювати</button>
          <button class="btn small danger" data-action="delete" type="button">Видалити</button>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h2>Колірні токени (${p.colors.length})</h2></div>
      ${p.colors.length ? `<div class="swatches">${p.colors.map((c) => `
        <div class="swatch">
          <div class="swatch-color" style="background:${c.hex};color:${inkOn(c.hex)}"><span>Aa</span></div>
          <div class="swatch-body">
            <span class="token">${esc(c.token)}</span>
            <span class="hex">${esc(c.hex)}</span>
            <span class="role">${esc(ROLES[c.role] || c.role)}${c.color_name ? `, ${esc(c.color_name)}` : ""}</span>
            <div class="link-actions">
              <button class="link-btn" type="button" data-action="copy" data-hex="${c.hex}">Копіювати</button>
              <button class="link-btn" type="button" data-action="recolor" data-id="${c.id}" data-hex="${c.hex}">Змінити</button>
              <button class="link-btn" type="button" data-action="del-color" data-id="${c.id}" data-token="${esc(c.token)}">Видалити</button>
            </div>
          </div>
        </div>`).join("")}</div>` : `<p class="muted" style="margin-bottom:16px">Кольорів ще немає. Додайте перший нижче або збережіть палітру з генератора.</p>`}
      <form class="add-color" id="addColorForm" novalidate>
        <label class="sr-only" for="newToken">Назва токена</label>
        <input id="newToken" name="token" required placeholder="Назва токена, напр. primary" autocomplete="off">
        <span class="color-field"><input type="color" name="pick" value="#5B57E8" aria-label="Вибір кольору"><input name="hex" value="#5B57E8" maxlength="24" aria-label="Колір: HEX, RGB або HSL"></span>
        <select name="role" aria-label="Роль кольору">${roleOptions}</select>
        <button class="btn primary" type="submit">Додати колір</button>
      </form>
      <p class="form-error" id="colorError" role="alert"></p>
    </div>

    <div class="card">
      <div class="card-head"><div><h2>Матриця контрастів</h2><p>Кожен колір тексту або елемента порівнюється з кожним фоном за WCAG 2.2.</p></div>
        <div class="row"><span class="badge pass">Пройшли: ${matrix.pass_aa}</span><span class="badge fail">Не пройшли: ${matrix.fail_aa}</span></div></div>
      ${matrix.note ? `<p class="muted">${esc(matrix.note)}</p>` : ""}
      ${matrix.pairs.length ? `<div class="table-wrap"><table class="data">
        <thead><tr><th>Зразок</th><th>Текст або елемент</th><th>Фон</th><th>Контраст</th><th>Потрібно</th><th>Результат</th></tr></thead>
        <tbody>${matrix.pairs.map((r) => `<tr>
          <td><span class="sample" style="color:${r.fg_hex};background:${r.bg_hex}">Aa</span></td>
          <td>${esc(r.foreground)} <span class="mono muted">${r.fg_hex}</span></td>
          <td>${esc(r.background)} <span class="mono muted">${r.bg_hex}</span></td>
          <td class="mono"><b>${r.ratio_text}</b></td><td class="mono">${r.required_ratio}:1</td>
          <td>${r.passes ? `<span class="badge pass">PASS, ${esc(r.level)}</span>` : `<span class="badge fail">FAIL</span>`}</td></tr>`).join("")}</tbody></table></div>` : ""}
    </div>

    <div class="card">
      <div class="card-head"><div><h2>Перевірки доступності сайту</h2><p>Аудити, під час яких ви вибрали цей проєкт. Видно, як змінюється оцінка сайту після виправлень.</p></div>
        <a class="btn small" href="#/audit?project=${p.id}">Перевірити сайт</a></div>
      ${audits.length ? `<ul class="mini-list">${audits.map((a) => `<li><span class="score-pill" style="color:${scoreColor(a.score)}">${a.score}</span><a href="#/audit/${a.id}">${esc(a.url.replace(/^https?:\/\//, ""))}</a><span class="spacer"></span><span class="muted small">${a.issues_count} ${plural(a.issues_count, "проблема", "проблеми", "проблем")}, ${fmtDate(a.created_at)}</span></li>`).join("")}</ul>`
        : `<p class="muted">Ще немає. На сторінці аудиту виберіть цей проєкт перед перевіркою.</p>`}
    </div>`;

  const form = $("#addColorForm");
  linkColorInputs(form.elements.pick, form.elements.hex);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = form.elements, err = $("#colorError");
    const token = f.token.value.trim().toLowerCase();
    const hex = parseColor(f.hex.value);
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(token)) { err.textContent = "Назва токена: латинські літери, цифри й дефіс, починається з літери (наприклад, primary або text-muted)."; f.token.focus(); return; }
    if (!hex) { err.textContent = "Колір не розпізнано. Введіть HEX (#2563EB), RGB (37, 99, 235) або HSL (hsl(221, 83%, 53%))."; f.hex.focus(); return; }
    err.textContent = "";
    try {
      const c = await api(`/projects/${p.id}/colors`, { method: "POST", body: { token, hex, role: f.role.value } });
      toast(c.color_name ? `Колір додано: ${c.color_name}` : "Колір додано", "success");
      render();
    } catch (e2) { err.textContent = e2.message; }
  });

  view().onclick = async (e) => {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;
    const a = btn.dataset.action;
    try {
      if (a === "edit") openProjectDialog(p);
      if (a === "duplicate") await duplicateProject(p.id, btn);
      if (a === "delete") await deleteProject(p.id, p.name);
      if (a === "copy") copyText(btn.dataset.hex);
      if (a === "del-color" && await confirmAction("Видалити колір?", `Токен «${btn.dataset.token}» буде видалено з проєкту.`)) {
        await api(`/colors/${btn.dataset.id}`, { method: "DELETE" });
        toast("Колір видалено", "success"); render();
      }
      if (a === "recolor") {
        const color = p.colors.find((c) => String(c.id) === btn.dataset.id);
        if (color) openColorDialog(color);
      }
    } catch (err) { toast(err.message, "error"); }
  };
}

// Вікно зміни кольору: великий зразок, живий контраст, назва токена і роль
function openColorDialog(color) {
  const d = $("#colorDialog"), form = $("#colorForm"), f = form.elements, err = $("#colorDialogError");
  // нові слухачі щоразу: замінюємо поля їхніми копіями, щоб старі обробники не накопичувались
  for (const name of ["pick", "hex"]) { const el = f[name]; el.replaceWith(el.cloneNode(true)); }
  f.token.value = color.token;
  f.hex.value = color.hex;
  f.pick.value = color.hex.toLowerCase();
  f.hex.removeAttribute("aria-invalid");
  f.role.innerHTML = Object.entries(ROLES).map(([v, t]) => `<option value="${v}" ${v === color.role ? "selected" : ""}>${t}</option>`).join("");
  err.textContent = "";

  const preview = () => {
    const hex = parseColor(f.hex.value) || color.hex;
    const box = $("#cdPreview");
    box.style.background = hex;
    box.style.color = inkOn(hex);
    $("#cdHex").textContent = hex;
    const w = contrast(hex, "#FFFFFF"), k = contrast(hex, "#000000");
    const mark = (r) => (r >= 4.5 ? '<span class="badge pass">AA</span>' : r >= 3 ? '<span class="badge warn">лише великий текст</span>' : '<span class="badge fail">FAIL</span>');
    $("#cdContrast").innerHTML = `На білому <b>${w.toFixed(2)}:1</b> ${mark(w)} &nbsp; На чорному <b>${k.toFixed(2)}:1</b> ${mark(k)}`;
  };
  linkColorInputs(f.pick, f.hex, preview);
  preview();

  form.onsubmit = async (e) => {
    e.preventDefault();
    const token = f.token.value.trim().toLowerCase();
    const hex = parseColor(f.hex.value);
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(token)) { err.textContent = "Назва токена: латинські літери, цифри й дефіс, починається з літери."; f.token.focus(); return; }
    if (!hex) { err.textContent = "Колір не розпізнано. Введіть HEX (#2563EB), RGB (37, 99, 235) або HSL (hsl(221, 83%, 53%))."; f.hex.focus(); return; }
    const body = {};
    if (token !== color.token) body.token = token;
    if (hex !== color.hex) body.hex = hex;
    if (f.role.value !== color.role) body.role = f.role.value;
    if (!Object.keys(body).length) { d.close(); return; }
    const submit = form.querySelector("[type=submit]");
    await withBusy(submit, "Зберігаю…", async () => {
      try {
        await api(`/colors/${color.id}`, { method: "PATCH", body });
        d.close();
        toast("Колір змінено", "success");
        render();
      } catch (e2) { err.textContent = e2.message; }
    });
  };
  d.showModal();
  f.hex.focus();
  f.hex.select();
}

function linkColorInputs(pick, text, onChange) {
  pick.addEventListener("input", () => { text.value = pick.value.toUpperCase(); text.removeAttribute("aria-invalid"); onChange?.(); });
  text.addEventListener("input", () => {
    const h = parseColor(text.value);
    text.setAttribute("aria-invalid", String(!h && text.value.trim() !== ""));
    if (h) { pick.value = h.toLowerCase(); onChange?.(); }
  });
}

// ================================================================ ІНСТРУМЕНТИ
const toolsNav = (active) => `<nav class="subnav" aria-label="Дизайн-інструменти">
  ${[["contrast", "Контраст WCAG"], ["palette", "Палітри"], ["shades", "Відтінки"], ["fonts", "Шрифти"], ["colorblind", "Дальтонізм"]]
    .map(([k, t]) => `<a href="#/tools/${k}" ${k === active ? 'aria-current="page"' : ""}>${t}</a>`).join("")}</nav>`;

const colorField = (id, value, label) => `
  <span class="color-field wide"><input type="color" id="${id}Pick" value="${value.toLowerCase()}" aria-label="${esc(label)}: палітра"><input id="${id}" value="${value}" maxlength="24" spellcheck="false" aria-label="${esc(label)}: HEX, RGB або HSL"></span>`;

const copyChips = (hex) => `<button class="copy-chip" type="button" data-copy="${hex}">${hex}</button><button class="copy-chip" type="button" data-copy="${rgbText(hex)}">${rgbText(hex)}</button><button class="copy-chip" type="button" data-copy="${hslText(hex)}">${hslText(hex)}</button>`;

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-copy]");
  if (b) copyText(b.dataset.copy);
});

// ---------- контраст
async function pageContrast(params) {
  if (needKey("Контраст WCAG")) return;
  const fg0 = parseColor(params.get("fg") || "") || store.get("contrastLast", {}).fg || "#6B7280";
  const bg0 = parseColor(params.get("bg") || "") || store.get("contrastLast", {}).bg || "#FFFFFF";
  view().innerHTML = `
    <div class="page-head"><div><h1>Перевірка контрасту WCAG</h1><p>Чи зможуть люди зі слабким зором прочитати текст на цьому фоні. Колір можна ввести як HEX, RGB або HSL.</p></div></div>
    ${toolsNav("contrast")}
    <article class="contrast-lab">
      <div class="preview" id="contrastPreview">
        <p class="preview-large">Аа Бб Її</p>
        <p class="preview-mid">Великий текст, 24 пікселі</p>
        <p class="preview-normal">Звичайний текст інтерфейсу, 16 пікселів. Чи зручно його читати людині зі слабким зором?</p>
        <div class="preview-ui"><span>Кнопка</span><span>Рамка поля</span></div>
      </div>
      <div class="contrast-controls">
        <div class="color-input-group"><label class="field" for="cFg">Колір тексту</label>${colorField("cFg", fg0, "Колір тексту")}<div class="color-meta" id="fgMeta"></div></div>
        <div><button class="btn small" id="swapColors" type="button">Поміняти текст і фон місцями</button></div>
        <div class="color-input-group"><label class="field" for="cBg">Колір фону</label>${colorField("cBg", bg0, "Колір фону")}<div class="color-meta" id="bgMeta"></div></div>
        <div aria-live="polite">
          <div class="ratio" id="ratioValue">—</div>
          <p class="verdict-big" id="ratioVerdict"></p>
        </div>
        <table class="results" id="ratioTable" aria-label="Результати перевірки"></table>
        <p class="suggestion" id="ratioSuggestion"></p>
      </div>
    </article>
    <div class="card" style="margin-top:20px">
      <div class="card-head"><div><h2>Останні перевірки</h2><p>Зберігаються лише в цьому браузері.</p></div><button class="btn small ghost" id="clearContrastHistory" type="button">Очистити</button></div>
      <ul class="history-list" id="contrastHistory"></ul>
    </div>`;
  const fg = $("#cFg"), bg = $("#cBg");
  const check = debounce(async () => {
    const f = parseColor(fg.value), b = parseColor(bg.value);
    if (!f || !b) { $("#ratioVerdict").textContent = "Колір не розпізнано. Приклади: #2563EB, 37, 99, 235 або hsl(221, 83%, 53%)."; return; }
    $("#fgMeta").innerHTML = copyChips(f); $("#bgMeta").innerHTML = copyChips(b);
    $("#contrastPreview").style.cssText = `color:${f};background:${b}`;
    try {
      const r = await api(`/tools/contrast?fg=${f.slice(1)}&bg=${b.slice(1)}`);
      $("#ratioValue").textContent = r.ratio_text;
      $("#ratioVerdict").textContent = r.normal_text.AA ? "PASS: звичайний текст читається добре." : r.large_text.AA ? "Частково: годиться лише для великого тексту." : "FAIL: текст на цьому фоні читається погано.";
      $("#ratioVerdict").style.color = r.normal_text.AA ? "var(--pass)" : r.large_text.AA ? "var(--warm)" : "var(--fail)";
      const row = (label, need, ok) => `<tr><td>${label}<br><span class="muted small">потрібно ${need}</span></td><td><span class="badge ${ok ? "pass" : "fail"}">${ok ? "PASS" : "FAIL"}</span></td></tr>`;
      $("#ratioTable").innerHTML = row("Звичайний текст, AA", "4.5:1", r.normal_text.AA) + row("Звичайний текст, AAA", "7:1", r.normal_text.AAA)
        + row("Великий текст, AA", "3:1", r.large_text.AA) + row("Великий текст, AAA", "4.5:1", r.large_text.AAA) + row("Кнопки, рамки, іконки", "3:1", r.ui_components.AA);
      $("#ratioSuggestion").innerHTML = r.suggested_foreground
        ? `Порада: відтінок тексту <button class="copy-chip" type="button" data-use-fg="${r.suggested_foreground.hex}">${r.suggested_foreground.hex}</button> з тієї самої шкали дає ${r.suggested_foreground.ratio}:1 і проходить AA. Натисніть, щоб застосувати.`
        : r.normal_text.AA ? "" : "Порада: змініть фон на світліший або темніший, щоб збільшити різницю яскравості.";
      saveContrastHistory(f, b, r.ratio, r.normal_text.AA);
    } catch (e) { toast(e.message, "error"); }
  }, 350);
  linkColorInputs($("#cFgPick"), fg, check);
  linkColorInputs($("#cBgPick"), bg, check);
  $("#swapColors").addEventListener("click", () => {
    [fg.value, bg.value] = [bg.value, fg.value];
    $("#cFgPick").value = (parseColor(fg.value) || "#000000").toLowerCase(); $("#cBgPick").value = (parseColor(bg.value) || "#ffffff").toLowerCase();
    check();
  });
  $("#ratioSuggestion").addEventListener("click", (e) => {
    const h = e.target.dataset.useFg;
    if (h) { e.stopPropagation(); fg.value = h; $("#cFgPick").value = h.toLowerCase(); check(); }
  });
  $("#clearContrastHistory").addEventListener("click", () => { store.del("contrastHistory"); renderContrastHistory(); toast("Історію очищено", "success"); });
  $("#contrastHistory").addEventListener("click", (e) => {
    const b = e.target.closest("[data-fg]");
    if (b) { fg.value = b.dataset.fg; bg.value = b.dataset.bg; $("#cFgPick").value = b.dataset.fg.toLowerCase(); $("#cBgPick").value = b.dataset.bg.toLowerCase(); check(); }
  });
  renderContrastHistory();
  check();
}

function saveContrastHistory(fg, bg, ratio, pass) {
  store.set("contrastLast", { fg, bg });
  const list = store.get("contrastHistory", []).filter((h) => !(h.fg === fg && h.bg === bg));
  list.unshift({ fg, bg, ratio: Math.round(ratio * 100) / 100, pass, at: new Date().toISOString() });
  store.set("contrastHistory", list.slice(0, 20));
  renderContrastHistory();
}

function renderContrastHistory() {
  const el = $("#contrastHistory");
  if (!el) return;
  const list = store.get("contrastHistory", []).slice(0, 10);
  el.innerHTML = list.length ? list.map((h) => `<li><button type="button" data-fg="${esc(h.fg)}" data-bg="${esc(h.bg)}" title="Відкрити цю пару">
      <span class="hist-pair" style="color:${esc(h.fg)};background:${esc(h.bg)}">Aa</span>${esc(h.fg)} на ${esc(h.bg)}, ${h.ratio}:1
      <span class="badge ${h.pass ? "pass" : "fail"}">${h.pass ? "PASS" : "FAIL"}</span></button></li>`).join("")
    : `<li class="muted small">Тут з'являтимуться пари кольорів, які ви перевіряли.</li>`;
}

// ---------- палітри
const LOCK_ICON = `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2"/></svg>`;
const COPY_ICON = `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" fill="none" stroke="currentColor" stroke-width="2"/></svg>`;

async function pagePalette(params, alive) {
  if (needKey("Генератор палітр")) return;
  const projects = await getProjects();
  if (!alive()) return;
  view().innerHTML = `
    <div class="page-head"><div><h1>Генератор кольорових палітр</h1><p>Палітра будується за правилом гармонії на колірному колі Іттена або нейромережею Colormind. Стиль задає настрій: яскрава, природна, пастельна чи глибока. Закріпіть кольори, які подобаються, і згенеруйте решту ще раз.</p></div></div>
    ${toolsNav("palette")}
    <div class="card">
      <div class="row end">
        <label class="field">Основний колір${colorField("seedHex", "#0B6E91", "Основний колір")}</label>
        <label class="switch"><input type="checkbox" id="useSeed" checked> Закріпити основний колір першим</label>
        <label class="field">Правило<select id="paletteRule">${Object.entries(RULE_INFO).map(([v, [t]]) => `<option value="${v}" ${v === "complementary" ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label class="field">Стиль<select id="paletteStyle">${Object.entries(STYLE_NAMES).map(([v, t]) => `<option value="${v}" ${v === "vivid" ? "selected" : ""}>${t[0].toUpperCase() + t.slice(1)}</option>`).join("")}</select></label>
        <label class="field">Скільки палітр<select id="paletteCount"><option>1</option><option selected>2</option><option>3</option></select></label>
        <button class="btn primary" id="paletteBtn" type="button">Згенерувати</button>
      </div>
      <div class="rule-hint">${ittenWheel([], "")}<p class="form-hint" id="ruleHint" aria-live="polite"></p></div>
    </div>
    <div class="palettes" id="palettesOut" style="margin-top:20px"></div>
    <template id="projectOptionsTpl">${projectOptions(projects, "")}</template>`;
  linkColorInputs($("#seedHexPick"), $("#seedHex"));
  const showRule = () => {
    const rule = $("#paletteRule").value;
    $("#ruleHint").textContent = RULE_INFO[rule][1];
    const base = $("#useSeed").checked ? parseColor($("#seedHex").value) : null;
    const hue = base ? rybHueOf(base) : 120;
    const marks = rule === "colormind" ? [] : RULE_OFFSETS[rule].map((o) => ({ ryb: hue + o, color: null }));
    $(".rule-hint svg").outerHTML = ittenWheel(marks, "Колірне коло Іттена з позначеними кольорами правила");
  };
  ["#paletteRule", "#useSeed", "#seedHex", "#seedHexPick"].forEach((sel) => $(sel).addEventListener("input", showRule));
  $("#paletteRule").addEventListener("change", showRule);
  showRule();
  $("#paletteBtn").addEventListener("click", async (e) => {
    const base = parseColor($("#seedHex").value);
    if ($("#useSeed").checked && !base) return toast("Основний колір не розпізнано", "error");
    const n = Number($("#paletteCount").value);
    const style = $("#paletteStyle").value, rule = $("#paletteRule").value;
    await withBusy(e.currentTarget, "Генерую…", async () => {
      try {
        const locked = $("#useSeed").checked ? [base, null, null, null, null] : [null, null, null, null, null];
        state.palettes = [];
        for (let i = 0; i < n; i++) state.palettes.push(await fetchPalette(locked, style, rule));
        renderPalettes();
      } catch (err) { toast(err.message, "error"); }
    });
  });
  if (state.palettes.length) renderPalettes();
  $("#palettesOut").addEventListener("click", onPaletteClick);
}

const STYLE_NAMES = { vivid: "яскрава", balanced: "природна", pastel: "пастельна", deep: "глибока" };
const RULE_INFO = {
  complementary: ["Доповнювальні", "Два кольори навпроти один одного на колі (червоний і зелений, синій і помаранчевий). Найсильніший контраст: добре для акцентів і кнопок."],
  "split-complementary": ["Розщеплені доповнювальні", "Основний колір і два сусіди його протилежного. Контраст сильний, але м'якший, ніж у доповнювальних."],
  analogous: ["Аналогові", "Сусідні кольори на колі. Спокійна, гармонійна палітра без різких переходів."],
  triadic: ["Тріада", "Три кольори на однаковій відстані, як вершини трикутника (червоний, жовтий, синій). Яскраво й збалансовано."],
  tetradic: ["Тетрада (квадрат)", "Чотири кольори через кожну чверть кола. Найбагатша палітра: один колір головний, решта — акценти."],
  monochromatic: ["Монохромна", "Один відтінок різної світлоти й насиченості. Стримано й акуратно."],
  colormind: ["Нейромережа Colormind", "Зовнішній сервіс Colormind підбирає кольори, навчившись на фотографіях і роботах дизайнерів. Стиль «природна» залишає його кольори без змін."],
};
const RULE_OFFSETS = { complementary: [0, 180], "split-complementary": [0, 150, 210], analogous: [0, 30, -30], triadic: [0, 120, 240], tetradic: [0, 90, 180, 270], monochromatic: [0] };

// Художнє коло RYB (Іттен) ↔ екранне коло RGB: ті самі опорні точки, що й на сервері (app/palette.py)
const RYB_RGB = [[0, 0], [60, 30], [120, 58], [180, 125], [240, 212], [300, 282], [360, 360]];
function interpHue(x, table) {
  x = ((x % 360) + 360) % 360;
  for (let i = 0; i < table.length - 1; i++) {
    const [a1, b1] = table[i], [a2, b2] = table[i + 1];
    if (x >= a1 && x <= a2) return b1 + (b2 - b1) * (x - a1) / (a2 - a1);
  }
  return x;
}
const rybToRgbHue = (h) => interpHue(h, RYB_RGB) % 360;
const rgbToRybHue = (h) => interpHue(h, RYB_RGB.map(([a, b]) => [b, a])) % 360;
function hsvOf(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255), max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [((h * 60) + 360) % 360, max ? d / max : 0, max];
}
const rybHueOf = (hex) => rgbToRybHue(hsvOf(hex)[0]);
function hsvHex(h, s, v) {
  const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return "#" + [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
}

// Коло Іттена: 12 секторів, жовтий угорі, далі за годинниковою стрілкою помаранчевий, червоний, фіолетовий, синій, зелений. marks — точки кольорів палітри на колі.
function ittenWheel(marks, label) {
  const cx = 60, cy = 60, R1 = 56, R0 = 34;
  const pt = (ryb, r) => { const t = ((ryb - 120) * Math.PI) / 180; return [cx - r * Math.sin(t), cy - r * Math.cos(t)]; };
  const vBy = [[0, 1], [30, 1], [58, 1], [90, .84], [125, .68], [175, .68], [205, .82], [230, .8], [270, .66], [300, .76], [330, .88], [360, 1]];
  let svg = "";
  for (let k = 0; k < 12; k++) {
    const a = k * 30 - 15, b = a + 30, rgbH = rybToRgbHue(k * 30);
    const [x1, y1] = pt(a, R1), [x2, y2] = pt(b, R1), [x3, y3] = pt(b, R0), [x4, y4] = pt(a, R0);
    svg += `<path d="M${x1} ${y1}A${R1} ${R1} 0 0 1 ${x2} ${y2}L${x3} ${y3}A${R0} ${R0} 0 0 0 ${x4} ${y4}Z" fill="${hsvHex(rgbH, .95, interpHue(rgbH, vBy))}"/>`;
  }
  const dots = marks.map((m) => pt(m.ryb, (R0 + R1) / 2));
  const ring = marks.map((m) => ((m.ryb % 360) + 360) % 360).sort((a, b) => a - b).map((a) => pt(a, (R0 + R1) / 2));
  if (dots.length > 1) svg += `<polygon points="${ring.map((d) => d.join(",")).join(" ")}" fill="none" stroke="var(--ink)" stroke-width="1.5"/>`;
  svg += dots.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${i === 0 ? 7 : 5.5}" fill="${marks[i].color || "#FFFFFF"}" stroke="var(--ink)" stroke-width="2"/>`).join("");
  return `<svg class="itten" viewBox="0 0 120 120" width="120" height="120" ${label ? `role="img" aria-label="${esc(label)}"` : 'aria-hidden="true"'}>${svg}</svg>`;
}

// Точки палітри на колі: лише помітно кольорові, без майже білих і майже чорних;
// відтінки, ближчі за 10°, показуються однією точкою
function wheelMarks(colors) {
  const marks = [];
  for (const c of colors) {
    const [, sat, val] = hsvOf(c);
    if (sat < 0.12 || val < 0.3) continue;
    const ryb = rybHueOf(c);
    if (marks.some((m) => Math.min(Math.abs(m.ryb - ryb), 360 - Math.abs(m.ryb - ryb)) < 10)) continue;
    marks.push({ ryb, color: c });
  }
  return marks;
}

async function fetchPalette(locked, style = "vivid", rule = "complementary") {
  const p = await api("/tools/palette", { method: "POST", body: { locked, model: "ui", style, rule, mode: rule === "colormind" ? "complementary" : rule } });
  return { colors: p.colors.map((c) => c.hex), info: p.colors, locks: locked.map(Boolean), source: p.source, style, rule };
}

function sourceLabel(p) {
  if (p.source === "colormind") return "Colormind";
  if (p.source === "local") return "Colormind недоступний, локально";
  return RULE_INFO[p.rule]?.[0] || "Колірне коло";
}

function paletteCheck(colors) {
  const sorted = [...colors].sort((a, b) => luminance(a) - luminance(b));
  const dark = sorted[0], light = sorted[sorted.length - 1];
  const darkLight = contrast(dark, light);
  const onWhite = colors.filter((c) => contrast(c, "#FFFFFF") >= 4.5).length;
  const onDark = colors.filter((c) => contrast(c, dark) >= 4.5 && c !== dark).length;
  return { dark, light, darkLight, onWhite, onDark };
}

function renderPalettes() {
  const out = $("#palettesOut");
  if (!out) return;
  out.innerHTML = state.palettes.map((p, i) => {
    const chk = paletteCheck(p.colors);
    const sorted = [...p.colors].sort((a, b) => luminance(b) - luminance(a));
    const [bgc, , mid, , txt] = [sorted[0], sorted[1], sorted[2], sorted[3], sorted[4]];
    const brand = p.colors.find((c) => c !== bgc && c !== txt && contrast(c, bgc) >= 3) || mid;
    return `<section class="card" aria-label="Палітра ${i + 1}">
      <div class="card-head"><h2>Палітра ${i + 1}</h2><span class="badge ${p.source === "colormind" ? "info" : "neutral"}">${esc(sourceLabel(p))} · ${STYLE_NAMES[p.style] || STYLE_NAMES.vivid}</span></div>
      <div class="palette-row">${p.colors.map((c, j) => {
        const ink = inkOn(c);
        return `<div class="pal-slot" style="background:${c};color:${ink};--slot-bg:${c}">
          <div class="pal-top">
            <button class="lock-btn" type="button" data-pal="${i}" data-slot="${j}" data-act="lock" aria-pressed="${p.locks[j]}" aria-label="${p.locks[j] ? "Відкріпити" : "Закріпити"} колір ${c}">${LOCK_ICON}</button>
            <button class="copy-btn" type="button" data-copy="${c}" aria-label="Копіювати ${c}">${COPY_ICON}</button>
          </div>
          <div><div class="pal-hex">${c}</div><div class="pal-info">на білому ${contrast(c, "#FFFFFF").toFixed(2)}:1</div></div>
        </div>`;
      }).join("")}</div>
      <div class="grid-2" style="margin-top:16px">
        <div class="pal-check">
          ${ittenWheel(wheelMarks(p.colors), "Кольори палітри на колі Іттена")}
          <div>
          <h3>Перевірка контрасту</h3>
          <ul class="warn-list small" style="margin-top:6px">
            <li>Найтемніший на найсвітлішому: <b>${chk.darkLight.toFixed(2)}:1</b> ${chk.darkLight >= 4.5 ? '<span class="badge pass">PASS AA</span>' : '<span class="badge fail">FAIL</span>'}</li>
            <li>Годяться для тексту на білому: <b>${chk.onWhite} з 5</b></li>
            <li>Годяться для тексту на найтемнішому: <b>${chk.onDark} з 4</b></li>
          </ul>
          <p class="muted small" style="margin-top:8px">Розрахунок за формулою WCAG 2.2, поріг 4.5:1 для звичайного тексту.</p>
          </div>
        </div>
        <div>
          <h3 style="margin-bottom:6px">На прикладі сторінки</h3>
          <div class="mini-site" style="background:${bgc};color:${txt}">
            <div class="ms-nav" style="background:${brand};color:${inkOn(brand)}"><span>Бренд</span><span>Меню</span></div>
            <div class="ms-body"><b style="font-size:16px">Заголовок сторінки</b><span>Звичайний текст на фоні палітри.</span>
              <span class="ms-btn" style="background:${brand};color:${inkOn(brand)}">Кнопка</span></div>
          </div>
        </div>
      </div>
      <div class="palette-actions">
        <button class="btn small" type="button" data-pal="${i}" data-act="regen">Згенерувати незакріплені</button>
        <span class="spacer"></span>
        <label class="sr-only" for="palProject${i}">Проєкт для збереження</label>
        <select id="palProject${i}">${$("#projectOptionsTpl").innerHTML}</select>
        <button class="btn small primary" type="button" data-pal="${i}" data-act="save">Зберегти в проєкт</button>
      </div>
    </section>`;
  }).join("");
}

async function onPaletteClick(e) {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const i = Number(b.dataset.pal), p = state.palettes[i];
  if (b.dataset.act === "lock") {
    const j = Number(b.dataset.slot);
    p.locks[j] = !p.locks[j];
    b.setAttribute("aria-pressed", String(p.locks[j]));
    b.setAttribute("aria-label", `${p.locks[j] ? "Відкріпити" : "Закріпити"} колір ${p.colors[j]}`);
  }
  if (b.dataset.act === "regen") {
    if (p.locks.every(Boolean)) return toast("Усі кольори закріплені. Відкріпіть хоча б один.", "error");
    await withBusy(b, "Генерую…", async () => {
      try {
        const np = await fetchPalette(p.colors.map((c, j) => (p.locks[j] ? c : null)), p.style, p.rule);
        np.locks = p.locks;
        state.palettes[i] = np;
        renderPalettes();
      } catch (err) { toast(err.message, "error"); }
    });
  }
  if (b.dataset.act === "save") {
    const pid = $(`#palProject${i}`).value;
    if (!pid) return toast("Спершу виберіть проєкт у списку поруч", "error");
    await withBusy(b, "Зберігаю…", async () => {
      try {
        // роль за яскравістю: найтемніший — текст, найсвітліший — фон, решта — бренд і акценти
        const byLum = [...p.colors].sort((x, y) => luminance(x) - luminance(y));
        let brandUsed = false;
        for (const [j, c] of p.colors.entries()) {
          const role = c === byLum[0] ? "text" : c === byLum[4] ? "background" : !brandUsed ? ((brandUsed = true), "brand") : "accent";
          await addColorSafe(pid, `palette-${j + 1}`, c, role);
        }
        toast("Палітру збережено в проєкт", "success");
      } catch (err) { toast(err.message, "error"); }
    });
  }
}

// ---------- відтінки
async function pageShades(params, alive) {
  if (needKey("Шкала відтінків")) return;
  const projects = await getProjects();
  if (!alive()) return;
  view().innerHTML = `
    <div class="page-head"><div><h1>Шкала відтінків</h1><p>Від найсвітлішого до найтемнішого відтінку одного кольору, як у Tailwind і Material Design. Базовий колір стоїть посередині.</p></div></div>
    ${toolsNav("shades")}
    <div class="card">
      <div class="row end">
        <label class="field">Базовий колір${colorField("shadeHex", "#C8195F", "Базовий колір")}</label>
        <label class="field">Кількість відтінків<select id="shadeCount">${[5, 7, 9, 11, 13, 15].map((n) => `<option ${n === 11 ? "selected" : ""} value="${n}">${n}${n === 11 ? " (50–950)" : ""}</option>`).join("")}</select></label>
        <button class="btn primary" id="shadeBtn" type="button">Побудувати шкалу</button>
      </div>
    </div>
    <div id="shadesOut" style="margin-top:20px"></div>`;
  linkColorInputs($("#shadeHexPick"), $("#shadeHex"));
  const build = async () => {
    const hex = parseColor($("#shadeHex").value);
    if (!hex) return toast("Колір не розпізнано", "error");
    const n = Number($("#shadeCount").value);
    try {
      const [scale, info] = await Promise.all([api(`/tools/colors/${hex.slice(1)}/shades${n === 11 ? "" : `?count=${n}`}`), api(`/tools/colors/${hex.slice(1)}`)]);
      if (!alive()) return;
      const name = slug(info.name || "brand");
      $("#shadesOut").innerHTML = `
        <div class="card">
          <div class="card-head"><div><h2>${esc(info.name || "Шкала")} ${hex}</h2><p>Натисніть на значення, щоб скопіювати. Контраст показано для тексту цього кольору на білому і чорному фоні.</p></div></div>
          <div class="shade-strip" aria-hidden="true">${scale.shades.map((s) => `<span style="background:${s.hex}"></span>`).join("")}</div>
          <div class="table-wrap"><table class="data shade-table">
            <thead><tr><th>Колір</th><th>Крок</th><th>HEX</th><th>RGB</th><th>HSL</th><th>На білому</th><th>На чорному</th></tr></thead>
            <tbody>${scale.shades.map((s) => `<tr>
              <td><div class="shade-chip" style="background:${s.hex}"></div></td><td><b>${s.step}</b></td>
              <td><button class="copy-chip" type="button" data-copy="${s.hex}">${s.hex}</button></td>
              <td><button class="copy-chip" type="button" data-copy="${rgbText(s.hex)}">${rgbText(s.hex)}</button></td>
              <td><button class="copy-chip" type="button" data-copy="${hslText(s.hex)}">${hslText(s.hex)}</button></td>
              <td><span class="badge ${s.on_white >= 4.5 ? "pass" : s.on_white >= 3 ? "warn" : "fail"}">${s.on_white}:1</span></td>
              <td><span class="badge ${s.on_black >= 4.5 ? "pass" : s.on_black >= 3 ? "warn" : "fail"}">${s.on_black}:1</span></td></tr>`).join("")}</tbody></table></div>
          <p class="muted small" style="margin-top:10px">Зелений — годиться для звичайного тексту (від 4.5:1), жовтий — лише для великого тексту та елементів (від 3:1).</p>
        </div>
        <div class="grid-2" style="margin-top:20px">
          <div class="card">
            <h2>Експорт шкали</h2>
            <div class="row" style="margin:14px 0">
              <label class="field">Назва токена<input id="shadeToken" value="${esc(name)}" maxlength="30"></label>
              <label class="field">Формат<select id="shadeFormat"><option value="css">CSS-змінні</option><option value="json">JSON</option></select></label>
            </div>
            <pre class="code" id="shadeCode"></pre>
            <div class="row" style="margin-top:12px"><button class="btn small" id="shadeCopy" type="button">Копіювати</button><button class="btn small" id="shadeDownload" type="button">Завантажити файл</button></div>
          </div>
          <div class="card">
            <h2>Зберегти в проєкт</h2>
            <p class="muted small" style="margin:6px 0 14px">Кожен відтінок стане окремим токеном, наприклад ${esc(name)}-500.</p>
            <div class="row end">
              <label class="field">Проєкт<select id="shadeProject">${projectOptions(projects, "")}</select></label>
              <label class="field">Роль<select id="shadeRole">${Object.entries(ROLES).map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</select></label>
              <button class="btn primary" id="shadeSave" type="button">Зберегти шкалу</button>
            </div>
          </div>
        </div>`;
      const code = () => {
        const t = slug($("#shadeToken").value);
        return $("#shadeFormat").value === "css"
          ? `:root {\n${scale.shades.map((s) => `  --color-${t}-${s.step}: ${s.hex};`).join("\n")}\n}\n`
          : JSON.stringify({ color: { [t]: Object.fromEntries(scale.shades.map((s) => [s.step, { $type: "color", $value: s.hex }])) } }, null, 2) + "\n";
      };
      const refresh = () => { $("#shadeCode").textContent = code(); };
      $("#shadeToken").addEventListener("input", refresh);
      $("#shadeFormat").addEventListener("change", refresh);
      $("#shadeCopy").addEventListener("click", () => copyText(code(), "шкалу"));
      $("#shadeDownload").addEventListener("click", () => download(`${slug($("#shadeToken").value)}-shades.${$("#shadeFormat").value}`, code()));
      $("#shadeSave").addEventListener("click", async (e) => {
        const pid = $("#shadeProject").value;
        if (!pid) return toast("Спершу виберіть проєкт", "error");
        await withBusy(e.currentTarget, "Зберігаю…", async () => {
          try {
            for (const s of scale.shades) await addColorSafe(pid, `${slug($("#shadeToken").value)}-${s.step}`, s.hex, $("#shadeRole").value);
            toast(`Збережено ${scale.shades.length} відтінків у проєкт`, "success");
          } catch (err) { toast(err.message, "error"); }
        });
      });
      refresh();
    } catch (e) { toast(e.message, "error"); }
  };
  $("#shadeBtn").addEventListener("click", build);
  await build();
}

// ---------- шрифти
const FONT_FALLBACK = { serif: "serif", "sans-serif": "sans-serif", display: "sans-serif", handwriting: "cursive", monospace: "monospace" };

async function pageFonts(params, alive) {
  if (needKey("Шрифтові пари")) return;
  const [fonts, projects] = await Promise.all([ensureFonts(), getProjects()]);
  if (!alive()) return;
  const cats = [...new Set(fonts.map((f) => f.category))];
  view().innerHTML = `
    <div class="page-head"><div><h1>Підбір шрифтових пар</h1><p>Оберіть шрифт для заголовків, і сервіс запропонує шрифти для основного тексту за правилами типографіки. Показано лише шрифти з кирилицею.</p></div></div>
    ${toolsNav("fonts")}
    <div class="card">
      <div class="row end">
        <label class="field">Тип шрифту<select id="fontCat"><option value="">Усі типи</option>${cats.map((c) => `<option value="${c}">${c}</option>`).join("")}</select></label>
        <label class="field">Шрифт заголовків<select id="headingFont"></select></label>
        <button class="btn primary" id="pairBtn" type="button">Підібрати пару</button>
      </div>
      <p class="muted small" style="margin-top:10px">Каталог: ${state.fontsSource === "google-fonts" ? `Google Fonts, ${fonts.length} шрифтів` : "вбудований список (ключ Google Fonts на сервері не налаштовано)"}</p>
      <div id="pairsOut" style="margin-top:18px"></div>
    </div>
    <div id="specimenOut"></div>`;
  const fillFonts = () => {
    const cat = $("#fontCat").value;
    const list = fonts.filter((f) => !cat || f.category === cat);
    const current = $("#headingFont").value || "Playfair Display";
    $("#headingFont").innerHTML = list.map((f) => `<option value="${esc(f.family)}" ${f.family === current ? "selected" : ""}>${esc(f.family)}</option>`).join("");
  };
  $("#fontCat").addEventListener("change", fillFonts);
  fillFonts();
  $("#pairBtn").addEventListener("click", async (e) => {
    const heading = $("#headingFont").value;
    await withBusy(e.currentTarget, "Підбираю…", async () => {
      try {
        const data = await api(`/fonts/pairs?heading=${encodeURIComponent(heading)}&limit=6`);
        loadFontCss(heading);
        data.pairs.forEach((p) => loadFontCss(p.body));
        if (!data.pairs.length) { $("#pairsOut").innerHTML = `<p class="muted">Для цього шрифту пар не знайдено. Спробуйте інший.</p>`; return; }
        $("#pairsOut").innerHTML = `<fieldset style="border:0;padding:0;margin:0"><legend class="field" style="margin-bottom:8px">Шрифт для основного тексту</legend><div class="pair-options">${data.pairs.map((p, i) => `
          <label class="pair-option"><input type="radio" name="bodyFont" value="${esc(p.body)}" data-cat="${esc(p.category)}" ${i === 0 ? "checked" : ""}>
            <span><b style="font-family:'${esc(p.body)}'">${esc(p.body)}</b><small>${esc(p.reason)}</small></span></label>`).join("")}</div></fieldset>`;
        renderSpecimen(data.heading, projects);
        $$("input[name=bodyFont]").forEach((r) => r.addEventListener("change", () => renderSpecimen(data.heading, projects)));
      } catch (err) { toast(err.message, "error"); }
    });
  });
  $("#pairBtn").click();
}

function renderSpecimen(head, projects) {
  const radio = $("input[name=bodyFont]:checked");
  if (!radio) return;
  const body = radio.value, bodyCat = radio.dataset.cat;
  const saved = store.get("typeSettings", { hs: 40, hw: 700, bs: 17, bw: 400, lh: 1.6 });
  $("#specimenOut").innerHTML = `
    <div class="card">
      <div class="card-head"><h2>${esc(head.family)} + ${esc(body)}</h2><a class="small" href="https://fonts.google.com/specimen/${encodeURIComponent(body).replace(/%20/g, "+")}" target="_blank" rel="noopener">${esc(body)} на Google Fonts</a></div>
      <div class="font-controls">
        ${rangeField("hs", "Розмір заголовка", 24, 72, 1, saved.hs, "px")}
        ${rangeField("hw", "Жирність заголовка", 400, 800, 100, saved.hw, "")}
        ${rangeField("bs", "Розмір тексту", 13, 22, 1, saved.bs, "px")}
        ${rangeField("bw", "Жирність тексту", 300, 600, 100, saved.bw, "")}
        ${rangeField("lh", "Міжрядковий інтервал", 1.1, 2, 0.05, saved.lh, "")}
      </div>
      <div class="type-specimen" id="specimen" style="margin-top:18px">
        <h1 class="sp-h1">Дизайн, який читається легко</h1>
        <h2 class="sp-h2">Підзаголовок розділу</h2>
        <p class="sp-p">Добрий інтерфейс непомітний: людина досягає мети і не думає про кнопки. Довгий абзац показує, як шрифт поводиться в основному тексті: чи рівний ритм рядків, чи не злипаються літери, чи зручно читати кирилицю — ґ, є, ї, щ.</p>
        <p class="sp-small">Дрібний підпис: 14 грудня 2026, оновлено 5 хвилин тому.</p>
      </div>
    </div>
    <div class="grid-2" style="margin-top:20px">
      <div class="card"><h2>CSS-код підключення</h2><pre class="code" id="fontCss" style="margin-top:12px"></pre>
        <div class="row" style="margin-top:12px"><button class="btn small" id="fontCssCopy" type="button">Копіювати</button></div></div>
      <div class="card"><h2>Зберегти пару в проєкт</h2><p class="muted small" style="margin:6px 0 14px">Шрифти потраплять у дизайн-систему та її експорт.</p>
        <div class="row end"><label class="field">Проєкт<select id="fontProject">${projectOptions(projects, "")}</select></label>
          <button class="btn primary" id="fontSave" type="button">Зберегти</button></div></div>
    </div>`;
  const apply = () => {
    const v = Object.fromEntries(["hs", "hw", "bs", "bw", "lh"].map((k) => [k, Number($(`#r_${k}`).value)]));
    ["hs", "hw", "bs", "bw", "lh"].forEach((k) => { $(`#o_${k}`).textContent = $(`#r_${k}`).value + ($(`#r_${k}`).dataset.unit || ""); });
    store.set("typeSettings", v);
    const hf = `'${head.family}', ${FONT_FALLBACK[head.category] || "sans-serif"}`, bf = `'${body}', ${FONT_FALLBACK[bodyCat] || "sans-serif"}`;
    $("#specimen .sp-h1").style.cssText = `font-family:${hf};font-size:${v.hs}px;font-weight:${v.hw};line-height:1.15`;
    $("#specimen .sp-h2").style.cssText = `font-family:${hf};font-size:${Math.round(v.hs * 0.6)}px;font-weight:${v.hw};line-height:1.2`;
    $("#specimen .sp-p").style.cssText = `font-family:${bf};font-size:${v.bs}px;font-weight:${v.bw};line-height:${v.lh};max-width:66ch`;
    $("#specimen .sp-small").style.cssText = `font-family:${bf};font-size:${Math.max(12, v.bs - 3)}px;font-weight:${v.bw};opacity:.75`;
    const fam = (f) => encodeURIComponent(f).replace(/%20/g, "+");
    $("#fontCss").textContent = `<!-- у <head> сторінки -->
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=${fam(head.family)}:wght@${v.hw}&family=${fam(body)}:wght@${v.bw};700&display=swap" rel="stylesheet">

/* у CSS */
:root {
  --font-heading: "${head.family}", ${FONT_FALLBACK[head.category] || "sans-serif"};
  --font-body: "${body}", ${FONT_FALLBACK[bodyCat] || "sans-serif"};
}
h1, h2, h3 { font-family: var(--font-heading); font-weight: ${v.hw}; }
h1 { font-size: ${v.hs}px; }
body { font-family: var(--font-body); font-size: ${v.bs}px; font-weight: ${v.bw}; line-height: ${v.lh}; }
`;
  };
  $$("#specimenOut input[type=range]").forEach((r) => r.addEventListener("input", apply));
  $("#fontCssCopy").addEventListener("click", () => copyText($("#fontCss").textContent, "CSS-код шрифтів"));
  $("#fontSave").addEventListener("click", async (e) => {
    const pid = $("#fontProject").value;
    if (!pid) return toast("Спершу виберіть проєкт", "error");
    await withBusy(e.currentTarget, "Зберігаю…", async () => {
      try { await api(`/projects/${pid}`, { method: "PATCH", body: { heading_font: head.family, body_font: body } }); toast("Шрифтову пару збережено в проєкт", "success"); }
      catch (err) { toast(err.message, "error"); }
    });
  });
  apply();
}

const rangeField = (k, label, min, max, step, value, unit) => `
  <label class="range-field" for="r_${k}">${label} <output id="o_${k}">${value}${unit}</output>
    <input type="range" id="r_${k}" min="${min}" max="${max}" step="${step}" value="${value}" data-unit="${unit}"></label>`;

// ---------- симулятор дальтонізму
async function pageColorblind(params, alive) {
  if (needKey("Симулятор дальтонізму")) return;
  const projects = await getProjects();
  if (!alive()) return;
  const saved = store.get("cvdColors", ["#C8195F", "#16A34A", "#DC2626", "#2563EB", "#F59E0B", "#1A1C23"]);
  view().innerHTML = `
    <div class="page-head"><div><h1>Симулятор дальтонізму</h1><p>Приблизно 1 з 12 чоловіків і 1 з 200 жінок по-іншому бачать кольори. Перевірте, чи не стають ваші кольори однаковими для них.</p></div></div>
    ${toolsNav("colorblind")}
    <div class="card">
      <div class="row end">
        <label class="field">Кольори через кому (HEX, до 12)<input id="cvdInput" style="min-width:min(520px,80vw)" value="${esc(saved.join(", "))}"></label>
        <label class="field">або з проєкту<select id="cvdProject">${projectOptions(projects, "", "Не брати з проєкту")}</select></label>
        <button class="btn primary" id="cvdBtn" type="button">Показати</button>
      </div>
      <p class="form-error" id="cvdError" role="alert"></p>
    </div>
    <div id="cvdOut" style="margin-top:20px"></div>`;
  $("#cvdProject").addEventListener("change", async (e) => {
    if (!e.target.value) return;
    try { const p = await api(`/projects/${e.target.value}`); $("#cvdInput").value = p.colors.slice(0, 12).map((c) => c.hex).join(", "); $("#cvdBtn").click(); }
    catch (err) { toast(err.message, "error"); }
  });
  $("#cvdBtn").addEventListener("click", async (e) => {
    const parts = $("#cvdInput").value.split(/[,;\s]+/).filter(Boolean);
    const colors = parts.map(parseColor);
    const bad = parts.filter((_, i) => !colors[i]);
    if (!parts.length || bad.length) { $("#cvdError").textContent = bad.length ? `Не розпізнано: ${bad.join(", ")}` : "Введіть хоча б один колір."; return; }
    if (colors.length > 12) { $("#cvdError").textContent = "Не більше 12 кольорів за раз."; return; }
    $("#cvdError").textContent = "";
    store.set("cvdColors", colors);
    await withBusy(e.currentTarget, "Рахую…", async () => {
      try {
        const data = await api("/tools/colorblind", { method: "POST", body: { colors } });
        const row = (title, desc, list) => `<div class="cvd-row"><div><h3>${esc(title)}</h3><p>${esc(desc)}</p></div>
          <div class="cvd-colors">${list.map((c) => `<span style="background:${c};color:${inkOn(c)}" title="${c}">${c}</span>`).join("")}</div></div>`;
        const warnings = [];
        for (const s of data.simulations) {
          for (let i = 0; i < colors.length; i++) for (let j = i + 1; j < colors.length; j++) {
            const orig = rgbDistance(colors[i], colors[j]), sim = rgbDistance(s.colors[i], s.colors[j]);
            if (orig > 80 && sim < 40) warnings.push(`${colors[i]} і ${colors[j]} стають майже однаковими: ${s.description.split(":")[0].toLowerCase()}`);
          }
        }
        $("#cvdOut").innerHTML = `
          <div class="card"><div class="card-head"><div><h2>Порівняння</h2><p>Симуляція за моделлю Machado та ін. (2009) для повного ступеня порушення. Реальне сприйняття в людей різне.</p></div></div>
            <div class="cvd-grid">${row("Оригінал", "Як бачить більшість людей", data.original)}${data.simulations.map((s) => row(s.description.split(":")[0], s.description.split(":").slice(1).join(":").trim(), s.colors)).join("")}</div></div>
          <div class="card"><h2>Що варто перевірити</h2>
            ${warnings.length ? `<ul class="warn-list" style="margin-top:10px">${warnings.slice(0, 12).map((w) => `<li>${esc(w)}</li>`).join("")}</ul>
              <p class="muted small" style="margin-top:10px">Якщо ці кольори щось позначають (наприклад, «успіх» і «помилка»), додайте до них іконку, текст або візерунок: колір не має бути єдиним способом передати зміст (WCAG 1.4.1).</p>`
              : `<p class="muted" style="margin-top:8px">Жодна пара кольорів не стає однаковою. Все одно не передавайте зміст лише кольором (WCAG 1.4.1).</p>`}
          </div>`;
      } catch (err) { toast(err.message, "error"); }
    });
  });
  $("#cvdBtn").click();
}
function rgbDistance(a, b) { const [x, y] = [hexToRgb(a), hexToRgb(b)]; return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); }

// ================================================================ АУДИТ
const MANUAL_CHECKS = [
  ["tab", "Усі елементи доступні з клавіатури", "Пройдіть сторінку клавішею Tab: кожне посилання, кнопка і поле мають отримувати фокус."],
  ["focus", "Фокус завжди видно", "На кожному кроці Tab видно, де ви зараз. Аудит бачить лише стилі всередині HTML, а не окремі файли CSS."],
  ["order", "Порядок переходу логічний", "Фокус рухається так, як читається сторінка: зліва направо, згори донизу."],
  ["trap", "Немає «пасток» фокусу", "З меню, вікон і віджетів можна вийти клавішами Tab або Esc."],
  ["nomouse", "Усе працює без миші", "Меню відкриваються, форми надсилаються, слайдери гортаються клавіатурою."],
  ["zoom", "Сторінка працює при збільшенні 200 %", "Натисніть Ctrl і + кілька разів: текст не обрізається, нічого не накладається."],
  ["reader", "Екранний читач читає сторінку правильно", "Перевірте з NVDA (Windows) або VoiceOver (Mac, iPhone): заголовки, кнопки й форми мають зрозумілі назви."],
  ["colors", "Контраст на картинках і градієнтах", "Аудит не бачить текст поверх зображень. Перевірте такі місця інструментом «Контраст WCAG»."],
];

async function pageAudit(id, params, alive) {
  if (typeof id !== "string") { alive = params; params = id; id = null; }
  if (needKey("Аудит доступності")) return;
  const projects = await getProjects();
  if (!alive()) return;
  const preProject = params.get("project") || "";
  view().innerHTML = `
    <div class="page-head"><div><h1>Аудит доступності сайту</h1><p>Сервіс завантажить сторінку і перевірить її код за 14 правилами WCAG 2.2. Це автоматична частина перевірки; те, що може оцінити лише людина, винесено в окремий список нижче.</p></div></div>
    <div class="card audit-form-card">
      <form id="auditForm" class="audit-form" novalidate>
        <label class="field">Адреса сторінки<input id="auditUrl" type="url" required placeholder="https://example.com" autocomplete="url" inputmode="url"></label>
        <label class="field">Зберегти в проєкт <span class="field-note">(необов'язково)</span><select id="auditProject">${projectOptions(projects, preProject, "Не зберігати в проєкт")}</select></label>
        <button class="btn primary" type="submit" id="auditBtn">Перевірити сторінку</button>
      </form>
      <p class="form-error" id="auditError" role="alert"></p>
      <p class="form-hint">Якщо вибрати проєкт, результат з'явиться на його сторінці. Перевіряйте лише публічні сторінки: адреси внутрішніх мереж сервіс відхиляє з міркувань безпеки.</p>
    </div>
    <div id="auditResult" style="margin-top:20px"></div>`;
  $("#auditForm").addEventListener("submit", (e) => { e.preventDefault(); runAudit($("#auditUrl").value, $("#auditProject").value); });
  if (id) {
    $("#auditResult").innerHTML = loadingHtml("Завантажую результат…");
    const a = await api(`/audits/${id}`);
    if (!alive()) return;
    $("#auditUrl").value = a.url;
    if (a.project_id) $("#auditProject").value = String(a.project_id);
    renderAudit(a, projects);
  }
}

async function runAudit(rawUrl, projectId) {
  let url = String(rawUrl).trim();
  const err = $("#auditError");
  if (url && !/^https?:\/\//i.test(url)) url = "https://" + url;
  try { const u = new URL(url); if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".")) throw 0; }
  catch { err.textContent = "Введіть повну адресу сторінки, наприклад https://lpnu.ua"; $("#auditUrl").setAttribute("aria-invalid", "true"); $("#auditUrl").focus(); return; }
  err.textContent = ""; $("#auditUrl").removeAttribute("aria-invalid"); $("#auditUrl").value = url;
  const btn = $("#auditBtn");
  $("#auditResult").innerHTML = loadingHtml("Завантажую і перевіряю сторінку. Це може тривати до 10 секунд…");
  await withBusy(btn, "Перевіряю…", async () => {
    try {
      const audit = await api("/audits", { method: "POST", body: { url, project_id: projectId ? Number(projectId) : null } });
      history.replaceState(null, "", `#/audit/${audit.id}`);
      state.auditFilter = "all";
      renderAudit(audit, await getProjects());
      toast(`Перевірку завершено: ${audit.score} зі 100`, "success");
    } catch (e) {
      $("#auditResult").innerHTML = `<div class="card"><h2>Не вдалося перевірити сторінку</h2><p class="muted" style="margin-top:8px">${esc(e.message)}</p></div>`;
    }
  });
}

function scoreVerdict(score) {
  if (score >= 90) return "Добрий рівень: автоматична перевірка знайшла лише дрібниці.";
  if (score >= 60) return "Є помітні проблеми: частині людей буде незручно користуватися сторінкою.";
  return "Серйозні проблеми: для частини людей сторінка фактично недоступна.";
}

function renderIssue(i) {
  const fixCode = i.fix_before && i.fix_after ? `<div class="fix-code">
      <div><span class="fix-label">Було</span><code>${esc(i.fix_before)}</code></div>
      <div><span class="fix-label good">Стало</span><code>${esc(i.fix_after)}</code></div></div>` : "";
  return `<article class="issue ${i.severity}">
    <header class="issue-head"><h3>${esc(i.title)}</h3><span class="sev ${i.severity}">${SEVERITY[i.severity]}</span></header>
    <p class="issue-sub">Знайдено ${i.count} ${plural(i.count, "раз", "рази", "разів")}${i.penalty ? `, мінус ${i.penalty} балів` : ""}. Наслідок: ${SEVERITY_TEXT[i.severity]}.</p>
    <dl class="issue-body">
      ${i.problem ? `<dt>Що не так</dt><dd>${esc(i.problem)}</dd>` : ""}
      ${i.who ? `<dt>Чому це важливо</dt><dd>${esc(i.who)}</dd>` : ""}
      <dt>Як виправити</dt><dd>${esc(i.hint)}${fixCode}</dd>
    </dl>
    <details><summary>Де саме на сторінці: ${i.examples.length === i.count ? "" : `перші ${i.examples.length} з ${i.count}, `}фрагменти коду</summary>
      <p class="ex-note">Це шматки HTML-коду перевіреної сторінки, у яких знайдено проблему. Знайдіть їх у коді сайту (у браузері: права кнопка миші → «Переглянути код»).</p>
      ${i.examples.map((x) => `<code class="ex">${esc(x)}</code>`).join("")}</details>
    ${i.wcag_url ? `<a class="wcag-link" href="${esc(i.wcag_url)}" target="_blank" rel="noopener">Критерій WCAG ${esc(i.wcag)} на сайті W3C (англійською)</a>` : `<p class="muted small">Критерій WCAG ${esc(i.wcag)}</p>`}
  </article>`;
}

function renderAudit(a, projects = []) {
  state.audit = a;
  const s = a.stats;
  const critical = a.issues.filter((i) => i.severity === "critical").length;
  const warnings = a.issues.length - critical;
  const passed = s.rules_checked - s.rules_failed;
  const project = projects.find((p) => p.id === a.project_id);
  const counts = Object.fromEntries(Object.keys(SEVERITY).map((k) => [k, a.issues.filter((i) => i.severity === k).length]));
  const manual = store.get(`manual:${a.id}`, {});
  $("#auditResult").innerHTML = `
    <div class="print-only"><h1>Звіт про доступність сторінки</h1><p>DesignCheck, автоматичний аудит за WCAG 2.2. Сформовано ${fmtDate(new Date().toISOString(), true)}.</p><hr></div>
    <div class="card score-card">
      <div class="score-ring" style="--v:${a.score};--c:${scoreColor(a.score)}" role="img" aria-label="Оцінка ${a.score} зі 100"><span>${a.score}</span></div>
      <div class="score-info">
        <h2>${esc(a.page_title || "Сторінка без заголовка")}</h2>
        <p class="muted mono" style="word-break:break-all;margin-top:4px">${esc(a.final_url || a.url)}</p>
        <p class="verdict">${scoreVerdict(a.score)}</p>
        <div class="stats-line"><span>Перевірено ${fmtDate(a.created_at, true)}</span>${project ? `<span>Проєкт: <a href="#/projects/${project.id}">${esc(project.name)}</a></span>` : ""}
          <span>${s.images} зображень</span><span>${s.links} посилань</span><span>${s.headings} заголовків</span><span>${s.form_fields} полів форм</span></div>
        <div class="counters">
          <div class="counter pass"><b>${passed} з ${s.rules_checked}</b><span>правил пройдено</span></div>
          <div class="counter fail"><b>${critical}</b><span>${plural(critical, "критична помилка", "критичні помилки", "критичних помилок")}</span></div>
          <div class="counter warn"><b>${warnings}</b><span>${plural(warnings, "попередження", "попередження", "попереджень")}</span></div>
        </div>
      </div>
    </div>
    <div class="row no-print" style="margin-top:14px">
      <button class="btn" type="button" id="auditRerun">Повторити аудит</button>
      <button class="btn" type="button" id="auditPrint">Звіт PDF</button>
      <span class="muted small">У вікні друку виберіть «Зберегти як PDF».</span>
    </div>
    ${a.issues.length ? `
      <div class="filters" role="group" aria-label="Фільтр за серйозністю">
        <button class="btn small" type="button" data-filter="all" aria-pressed="${state.auditFilter === "all"}">Усі (${a.issues.length})</button>
        ${Object.entries(SEVERITY).filter(([k]) => counts[k]).map(([k, t]) => `<button class="btn small" type="button" data-filter="${k}" aria-pressed="${state.auditFilter === k}">${t[0].toUpperCase() + t.slice(1)} (${counts[k]})</button>`).join("")}
      </div>
      <div id="issueList">${a.issues.filter((i) => state.auditFilter === "all" || i.severity === state.auditFilter).map(renderIssue).join("")}</div>`
      : `<div class="card" style="margin-top:20px"><h2>Автоматична перевірка проблем не знайшла</h2><p class="muted" style="margin-top:8px">Це добрий знак, але ще не повна відповідність WCAG: пройдіть ручні перевірки нижче.</p></div>`}
    ${s.passed_rules?.length ? `<details class="card plain" style="margin-top:20px"><summary>Пройдені правила (${s.passed_rules.length})</summary>
      <ul class="passed-list">${s.passed_rules.map((r) => `<li>${esc(r.title)} <span class="muted small">WCAG ${esc(r.wcag)}</span></li>`).join("")}</ul></details>` : ""}
    <section class="card" style="margin-top:20px" aria-labelledby="manualTitle">
      <div class="card-head"><div><h2 id="manualTitle">Ручні перевірки <span class="badge neutral manual-badge">перевіряє людина</span></h2>
        <p>Автоматика бачить лише код сторінки. Ці пункти, зокрема клавіатурну навігацію, може оцінити тільки людина. Позначки зберігаються в цьому браузері.</p></div></div>
      <ul class="manual-list">${MANUAL_CHECKS.map(([k, t, d]) => `<li><label><input type="checkbox" data-manual="${k}" ${manual[k] ? "checked" : ""}><span><b>${t}</b><span>${d}</span></span></label></li>`).join("")}</ul>
    </section>`;
  $("#auditRerun").addEventListener("click", () => runAudit(a.url, a.project_id || ""));
  $("#auditPrint").addEventListener("click", () => window.print());
  $$("[data-filter]").forEach((b) => b.addEventListener("click", () => {
    state.auditFilter = b.dataset.filter;
    $$("[data-filter]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    $("#issueList").innerHTML = a.issues.filter((i) => state.auditFilter === "all" || i.severity === state.auditFilter).map(renderIssue).join("");
  }));
  $$("[data-manual]").forEach((c) => c.addEventListener("change", () => {
    const m = store.get(`manual:${a.id}`, {});
    m[c.dataset.manual] = c.checked;
    store.set(`manual:${a.id}`, m);
  }));
}

// Для PDF-звіту розгортаємо всі приклади коду, після друку повертаємо як було
// і показуємо всі проблеми, навіть якщо зараз увімкнено фільтр
let printOpened = [];
const issuesHtml = () => state.audit.issues.filter((i) => state.auditFilter === "all" || i.severity === state.auditFilter).map(renderIssue).join("");
window.addEventListener("beforeprint", () => {
  if (state.audit && $("#issueList") && state.auditFilter !== "all") $("#issueList").innerHTML = state.audit.issues.map(renderIssue).join("");
  printOpened = $$("#auditResult details:not([open])"); printOpened.forEach((d) => (d.open = true));
});
window.addEventListener("afterprint", () => {
  printOpened.forEach((d) => (d.open = false)); printOpened = [];
  if (state.audit && $("#issueList") && state.auditFilter !== "all") $("#issueList").innerHTML = issuesHtml();
});

// ================================================================ ІСТОРІЯ
async function pageHistory(params, alive) {
  if (needKey("Історія перевірок")) return;
  const tab = params.get("tab") === "contrast" ? "contrast" : "audits";
  view().innerHTML = `
    <div class="page-head"><div><h1>Історія перевірок</h1><p>Аудити сайтів зберігаються на сервері, перевірки контрасту — у цьому браузері.</p></div></div>
    <div class="tabs-inline" role="tablist" aria-label="Тип перевірки">
      <button role="tab" type="button" aria-selected="${tab === "audits"}" data-tab="audits">Аудити сайтів</button>
      <button role="tab" type="button" aria-selected="${tab === "contrast"}" data-tab="contrast">Перевірки контрасту</button>
    </div>
    <div id="historyBody">${loadingHtml("Завантажую історію…")}</div>`;
  $$(".tabs-inline [data-tab]").forEach((b) => b.addEventListener("click", () => { location.hash = `#/history${b.dataset.tab === "contrast" ? "?tab=contrast" : ""}`; }));
  if (tab === "contrast") return renderContrastTable();

  const [audits, projects] = await Promise.all([api("/audits?limit=100"), getProjects()]);
  if (!alive()) return;
  const names = Object.fromEntries(projects.map((p) => [p.id, p.name]));
  $("#historyBody").innerHTML = `
    <div class="toolbar">
      <label class="sr-only" for="hSearch">Пошук за адресою</label><input type="search" id="hSearch" placeholder="Пошук за адресою або назвою сторінки">
      <label class="sr-only" for="hProject">Проєкт</label><select id="hProject"><option value="">Усі проєкти</option><option value="none">Без проєкту</option>${projects.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select>
      <label class="sr-only" for="hStatus">Результат</label><select id="hStatus"><option value="">Будь-який результат</option><option value="pass">Добре (90+)</option><option value="warn">Є проблеми (60–89)</option><option value="fail">Серйозні (до 60)</option></select>
      <label class="sr-only" for="hSort">Сортування</label><select id="hSort"><option value="new">Спочатку нові</option><option value="old">Спочатку старі</option><option value="low">Спочатку найгірші</option><option value="high">Спочатку найкращі</option></select>
    </div>
    <div id="hList"></div>`;
  const draw = () => {
    const q = $("#hSearch").value.trim().toLowerCase(), pf = $("#hProject").value, sf = $("#hStatus").value, so = $("#hSort").value;
    let list = audits.filter((a) => (!q || a.url.toLowerCase().includes(q) || (a.page_title || "").toLowerCase().includes(q))
      && (!pf || (pf === "none" ? !a.project_id : String(a.project_id) === pf)) && (!sf || scoreStatus(a.score)[0] === sf));
    const cmp = { new: (x, y) => y.created_at.localeCompare(x.created_at), old: (x, y) => x.created_at.localeCompare(y.created_at), low: (x, y) => x.score - y.score, high: (x, y) => y.score - x.score };
    list = list.sort(cmp[so]);
    $("#hList").innerHTML = !audits.length
      ? `<div class="card empty"><h2>Перевірок ще не було</h2><p>Перевірте перший сайт, і результат з'явиться тут.</p><a class="btn primary" href="#/audit">Перевірити сайт</a></div>`
      : !list.length ? `<div class="card empty"><h2>Нічого не знайдено</h2><p>Змініть пошук або фільтри.</p></div>`
      : `<div class="card table-wrap" style="padding:8px 16px"><table class="data hist-table">
        <thead><tr><th>Сторінка</th><th>Тип</th><th>Проєкт</th><th>Дата</th><th>Оцінка</th><th>Статус</th><th>Проблеми</th><th><span class="sr-only">Дії</span></th></tr></thead>
        <tbody>${list.map((a) => { const [cls, txt] = scoreStatus(a.score); return `<tr>
          <td><a class="hist-url" href="#/audit/${a.id}" title="${esc(a.url)}">${esc(a.url.replace(/^https?:\/\//, ""))}</a>${a.page_title ? `<span class="muted small">${esc(a.page_title.slice(0, 60))}</span>` : ""}</td>
          <td class="small">Аудит доступності</td>
          <td class="small">${a.project_id ? `<a href="#/projects/${a.project_id}">${esc(names[a.project_id] || "проєкт видалено")}</a>` : "—"}</td>
          <td class="small">${fmtDate(a.created_at, true)}</td>
          <td><b class="score-pill" style="color:${scoreColor(a.score)}">${a.score}</b></td>
          <td><span class="badge ${cls}">${txt}</span></td>
          <td class="small">${a.issues_count} ${plural(a.issues_count, "проблема", "проблеми", "проблем")}</td>
          <td><div class="row" style="flex-wrap:nowrap"><a class="btn tiny" href="#/audit/${a.id}">Відкрити</a><button class="btn tiny ghost danger" type="button" data-del="${a.id}" data-url="${esc(a.url)}">Видалити</button></div></td></tr>`; }).join("")}</tbody></table></div>`;
  };
  ["hSearch", "hProject", "hStatus", "hSort"].forEach((id) => $(`#${id}`).addEventListener(id === "hSearch" ? "input" : "change", draw));
  $("#hList").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-del]");
    if (!b || !(await confirmAction("Видалити запис?", `Результат перевірки ${b.dataset.url} буде видалено з історії.`))) return;
    try {
      await api(`/audits/${b.dataset.del}`, { method: "DELETE" });
      audits.splice(audits.findIndex((a) => String(a.id) === b.dataset.del), 1);
      store.del(`manual:${b.dataset.del}`);
      toast("Запис видалено", "success"); draw();
    } catch (err) { toast(err.message, "error"); }
  });
  draw();
}

function renderContrastTable() {
  const list = store.get("contrastHistory", []);
  $("#historyBody").innerHTML = list.length ? `
    <div class="card table-wrap" style="padding:8px 16px"><table class="data">
      <thead><tr><th>Пара</th><th>Текст</th><th>Фон</th><th>Контраст</th><th>Звичайний текст</th><th>Дата</th><th><span class="sr-only">Дії</span></th></tr></thead>
      <tbody>${list.map((h) => `<tr><td><span class="hist-pair" style="color:${esc(h.fg)};background:${esc(h.bg)}">Aa</span></td>
        <td class="mono">${esc(h.fg)}</td><td class="mono">${esc(h.bg)}</td><td class="mono"><b>${h.ratio}:1</b></td>
        <td><span class="badge ${h.pass ? "pass" : "fail"}">${h.pass ? "PASS" : "FAIL"}</span></td><td class="small">${fmtDate(h.at, true)}</td>
        <td><a class="btn tiny" href="#/tools/contrast?fg=${encodeURIComponent(h.fg)}&bg=${encodeURIComponent(h.bg)}">Відкрити</a></td></tr>`).join("")}</tbody></table></div>
    <div class="row" style="margin-top:14px"><button class="btn small ghost" type="button" id="clearHist">Очистити історію контрасту</button></div>`
    : `<div class="card empty"><h2>Перевірок контрасту ще не було</h2><p>Пари кольорів, які ви перевіряєте, з'являтимуться тут.</p><a class="btn primary" href="#/tools/contrast">Перевірити контраст</a></div>`;
  $("#clearHist")?.addEventListener("click", async () => {
    if (!(await confirmAction("Очистити історію?", "Список перевірених пар кольорів у цьому браузері буде видалено.", "Очистити"))) return;
    store.del("contrastHistory"); toast("Історію очищено", "success"); renderContrastTable();
  });
}

// ================================================================ ЕКСПОРТ
const EXPORT_EXT = { css: "tokens.css", scss: "_tokens.scss", json: "tokens.json", tailwind: "tailwind.config.js" };

async function pageExport(id, params, alive) {
  if (typeof id !== "string") { alive = params; params = id; id = null; }
  if (needKey("Експорт токенів")) return;
  const projects = await getProjects();
  if (!alive()) return;
  const selected = id || store.get("lastProject", "") || projects[0]?.id || "";
  view().innerHTML = `
    <div class="page-head"><div><h1>Експорт дизайн-токенів</h1><p>Кольори та шрифти проєкту у форматі, який розробник вставить у код без ручного переписування.</p></div></div>
    ${projects.length ? `<div class="card">
      <div class="row end">
        <label class="field">Проєкт<select id="exProject">${projectOptions(projects, selected)}</select></label>
        <label class="field">Формат<select id="exFormat"><option value="css">CSS-змінні</option><option value="scss">SCSS-змінні</option><option value="json">JSON (W3C Design Tokens)</option><option value="tailwind">Tailwind config</option></select></label>
        <label class="field">Відтінки 50–950<select id="exShades"><option value="none">Без відтінків</option><option value="brand">Для кольорів бренду</option><option value="all">Для всіх кольорів</option></select></label>
      </div>
      <pre class="code" id="exOut" style="margin-top:18px">Оберіть проєкт</pre>
      <div class="row" style="margin-top:12px"><button class="btn" id="exCopy" type="button">Копіювати</button><button class="btn" id="exDownload" type="button">Завантажити файл</button><span class="muted small" id="exFile"></span></div>
    </div>
    <div class="card" id="exFonts"></div>`
    : `<div class="card empty"><h2>Немає що експортувати</h2><p>Створіть проєкт і додайте до нього кольори.</p><a class="btn primary" href="#/projects">Мої проєкти</a></div>`}`;
  if (!projects.length) return;
  const load = async () => {
    const pid = $("#exProject").value;
    if (!pid) { $("#exOut").textContent = "Оберіть проєкт"; return; }
    store.set("lastProject", pid);
    const fmt = $("#exFormat").value;
    $("#exFile").textContent = `Файл: ${EXPORT_EXT[fmt]}`;
    try {
      const [text, p] = await Promise.all([api(`/projects/${pid}/export?format=${fmt}&shades_for=${$("#exShades").value}`, { raw: true }), api(`/projects/${pid}`)]);
      $("#exOut").textContent = text;
      setProofStrip(p.colors.map((c) => c.hex));
      const fams = [p.heading_font, p.body_font].filter(Boolean);
      $("#exFonts").innerHTML = fams.length
        ? `<h2>Підключення шрифтів</h2><p class="muted small" style="margin:6px 0 12px">Вставте в &lt;head&gt; сторінки, щоб змінні --font-heading і --font-body працювали.</p><pre class="code" id="exFontCode">&lt;link href="https://fonts.googleapis.com/css2?${fams.map((f) => `family=${esc(encodeURIComponent(f).replace(/%20/g, "+"))}:wght@400;700`).join("&amp;")}&amp;display=swap" rel="stylesheet"&gt;</pre>
           <div class="row" style="margin-top:12px"><button class="btn small" type="button" id="exFontCopy">Копіювати</button></div>`
        : `<h2>Шрифти</h2><p class="muted" style="margin-top:6px">У проєкті ще не вибрано шрифти. Їх можна вибрати в <a href="#/tools/fonts">підборі шрифтових пар</a> або в налаштуваннях проєкту.</p>`;
      $("#exFontCopy")?.addEventListener("click", () => copyText($("#exFontCode").textContent, "код підключення шрифтів"));
    } catch (e) { $("#exOut").textContent = e.message; }
  };
  ["exProject", "exFormat", "exShades"].forEach((i) => $(`#${i}`).addEventListener("change", load));
  $("#exCopy").addEventListener("click", () => copyText($("#exOut").textContent, "токени"));
  $("#exDownload").addEventListener("click", () => download(EXPORT_EXT[$("#exFormat").value], $("#exOut").textContent));
  await load();
}

// ================================================================ ЖИВЕ ПРЕВ'Ю
const PV_VARS = { brand: "--pv-brand", text: "--pv-text", "text-muted": "--pv-muted", background: "--pv-bg", surface: "--pv-surface", border: "--pv-border", success: "--pv-success", error: "--pv-error", warning: "--pv-warning", info: "--pv-info", accent: "--pv-accent" };

async function pagePreview(id, params, alive) {
  if (typeof id !== "string") { alive = params; params = id; id = null; }
  if (needKey("Живе прев'ю")) return;
  const projects = await getProjects();
  if (!alive()) return;
  const selected = id || store.get("lastProject", "") || projects[0]?.id || "";
  view().innerHTML = `
    <div class="page-head"><div><h1>Живе прев'ю дизайн-системи</h1><p>Типові елементи інтерфейсу в кольорах і шрифтах проєкту. Змінюйте кольори ліворуч: прев'ю оновлюється одразу, а зберегти зміни в проєкт можна однією кнопкою.</p></div></div>
    ${projects.length ? `<div class="preview-layout">
      <aside class="card pv-controls" aria-label="Налаштування прев'ю">
        <label class="field">Проєкт<select id="pvProject">${projectOptions(projects, selected)}</select></label>
        <div id="pvColors"></div>
        <div class="row"><button class="btn primary small" id="pvSave" type="button" disabled>Зберегти в проєкт</button><button class="btn ghost small" id="pvReset" type="button" disabled>Скинути</button></div>
        <div id="pvChecks"></div>
      </aside>
      <div class="pv-canvas" id="pvCanvas">
        <nav class="pv-nav" aria-label="Приклад навігації"><b id="pvBrandName">Бренд</b><a class="active" href="#/preview" onclick="return false">Головна</a><a href="#/preview" onclick="return false">Каталог</a><a href="#/preview" onclick="return false">Контакти</a></nav>
        <section class="pv-section pv-hero"><h1>Заголовок першого рівня</h1><p>Звичайний текст під заголовком. Так виглядатимуть абзаци у вашому продукті, з <a href="#/preview" onclick="return false" style="color:var(--pv-brand)">посиланням усередині</a> тексту.</p>
          <div class="pv-buttons"><button class="pv-btn primary" type="button" tabindex="-1">Основна дія</button><button class="pv-btn secondary" type="button" tabindex="-1">Другорядна</button><button class="pv-btn ghost" type="button" tabindex="-1">Скасувати</button><button class="pv-btn danger" type="button" tabindex="-1">Видалити</button></div></section>
        <section class="pv-section"><h2 style="font-size:22px;margin-bottom:14px">Картки</h2><div class="pv-cards">
          ${["Швидкий старт", "Звіти", "Команда"].map((t) => `<div class="pv-card"><h3>${t}</h3><p>Короткий опис картки другорядним кольором тексту.</p><a href="#/preview" onclick="return false">Детальніше про «${t}»</a></div>`).join("")}</div></section>
        <section class="pv-section"><h2 style="font-size:22px;margin-bottom:14px">Форма</h2><form class="pv-form" onsubmit="return false">
          <label>Ім'я<input placeholder="Олеся" tabindex="-1"></label><label>Пошта<input placeholder="name@example.com" tabindex="-1"></label>
          <label>Тема<select tabindex="-1"><option>Питання</option></select></label><label>Телефон<input placeholder="+380" tabindex="-1"></label>
          <label class="pv-check"><input type="checkbox" checked tabindex="-1"> Погоджуюсь з умовами</label></form></section>
        <section class="pv-section"><h2 style="font-size:22px;margin-bottom:14px">Повідомлення</h2><div class="pv-alerts">
          <div class="pv-alert success"><b style="color:var(--pv-success)">Готово.</b>Зміни збережено.</div>
          <div class="pv-alert warning"><b style="color:var(--pv-warning)">Увага.</b>Підписка закінчується за 3 дні.</div>
          <div class="pv-alert error"><b style="color:var(--pv-error)">Помилка.</b>Не вдалося надіслати форму.</div></div></section>
      </div></div>`
    : `<div class="card empty"><h2>Спершу створіть проєкт</h2><p>Прев'ю показує елементи інтерфейсу в кольорах і шрифтах вашої дизайн-системи.</p><a class="btn primary" href="#/projects">Мої проєкти</a></div>`}`;
  if (!projects.length) return;
  const load = async () => {
    const pid = $("#pvProject").value;
    if (!pid) return;
    store.set("lastProject", pid);
    const p = await api(`/projects/${pid}`);
    state.preview = { project: p, changes: {}, fonts: { heading_font: p.heading_font || "", body_font: p.body_font || "" } };
    loadFontCss(p.heading_font); loadFontCss(p.body_font);
    let fonts = [];
    try { fonts = await ensureFonts(); } catch { /* без каталогу */ }
    const fontSel = (k, label) => `<label class="field">${label}<select data-font="${k}"><option value="">Як у системі</option>${[...new Set([state.preview.fonts[k], ...fonts.map((f) => f.family)].filter(Boolean))].map((f) => `<option ${f === state.preview.fonts[k] ? "selected" : ""}>${esc(f)}</option>`).join("")}</select></label>`;
    $("#pvColors").innerHTML = `
      <h2 style="font-size:16px;margin:4px 0 10px">Кольори</h2>
      ${p.colors.length ? p.colors.map((c) => `<label class="pv-color"><input type="color" value="${c.hex.toLowerCase()}" data-color="${c.id}" aria-label="Колір ${esc(c.token)}"><span class="token">${esc(c.token)}<br><span class="role">${esc(ROLES[c.role] || c.role)}</span></span><span class="pv-changed" data-changed="${c.id}"></span></label>`).join("")
        : `<p class="muted small">У проєкті немає кольорів, тому показано типові.</p>`}
      <h2 style="font-size:16px;margin:16px 0 10px">Шрифти</h2>${fontSel("heading_font", "Заголовки")}${fontSel("body_font", "Текст")}`;
    $$("#pvColors [data-color]").forEach((inp) => inp.addEventListener("input", () => {
      const c = p.colors.find((x) => String(x.id) === inp.dataset.color);
      const hex = inp.value.toUpperCase();
      if (hex === c.hex) delete state.preview.changes[c.id]; else state.preview.changes[c.id] = hex;
      $(`[data-changed="${c.id}"]`).textContent = state.preview.changes[c.id] ? "змінено" : "";
      applyPreview();
    }));
    $$("#pvColors [data-font]").forEach((s) => s.addEventListener("change", () => { state.preview.fonts[s.dataset.font] = s.value; loadFontCss(s.value); applyPreview(); }));
    applyPreview();
  };
  $("#pvProject").addEventListener("change", load);
  $("#pvReset").addEventListener("click", load);
  $("#pvSave").addEventListener("click", async (e) => {
    const { project: p, changes, fonts } = state.preview;
    await withBusy(e.currentTarget, "Зберігаю…", async () => {
      try {
        for (const [cid, hex] of Object.entries(changes)) await api(`/colors/${cid}`, { method: "PATCH", body: { hex } });
        if (fonts.heading_font !== (p.heading_font || "") || fonts.body_font !== (p.body_font || ""))
          await api(`/projects/${p.id}`, { method: "PATCH", body: { heading_font: fonts.heading_font || null, body_font: fonts.body_font || null } });
        toast("Зміни збережено в проєкт", "success");
        await load();
      } catch (err) { toast(err.message, "error"); }
    });
  });
  await load();
}

function applyPreview() {
  const { project: p, changes, fonts } = state.preview;
  const canvas = $("#pvCanvas");
  const hexOf = (c) => changes[c.id] || c.hex;
  const byRole = {};
  for (const c of p.colors) if (!byRole[c.role]) byRole[c.role] = hexOf(c);
  if (!byRole.brand && byRole.accent) byRole.brand = byRole.accent;
  canvas.removeAttribute("style");
  for (const [role, v] of Object.entries(PV_VARS)) if (byRole[role]) canvas.style.setProperty(v, byRole[role]);
  const cs = getComputedStyle(canvas), get = (v) => cs.getPropertyValue(v).trim().toUpperCase();
  const brand = get("--pv-brand"), bg = get("--pv-bg"), text = get("--pv-text"), muted = get("--pv-muted"), surface = get("--pv-surface");
  canvas.style.setProperty("--pv-brand-ink", inkOn(brand));
  canvas.style.setProperty("--pv-head", fonts.heading_font ? `'${fonts.heading_font}', var(--font-display)` : "var(--font-display)");
  canvas.style.setProperty("--pv-body", fonts.body_font ? `'${fonts.body_font}', var(--font-body)` : "var(--font-body)");
  $("#pvBrandName").textContent = p.name;
  setProofStrip(p.colors.map(hexOf));
  const dirty = Object.keys(changes).length > 0 || fonts.heading_font !== (p.heading_font || "") || fonts.body_font !== (p.body_font || "");
  $("#pvSave").disabled = !dirty; $("#pvReset").disabled = !dirty;
  const check = (label, a, b, need) => { const r = contrast(a, b); return `<li>${label}: <b>${r.toFixed(2)}:1</b> <span class="badge ${r >= need ? "pass" : "fail"}">${r >= need ? "PASS" : "FAIL"}</span></li>`; };
  $("#pvChecks").innerHTML = `<h2 style="font-size:16px;margin:8px 0 6px">Контраст прев'ю</h2><ul class="warn-list small">
    ${check("Текст на фоні", text, bg, 4.5)}${check("Другорядний текст", muted, bg, 4.5)}${check("Текст на поверхні", text, surface, 4.5)}
    ${check("Текст кнопки", inkOn(brand), brand, 4.5)}${check("Посилання на фоні", brand, bg, 4.5)}</ul>`;
}

// ================================================================ НАЛАШТУВАННЯ
async function pageSettings(params, alive) {
  const pref = themePref();
  view().innerHTML = `
    <div class="page-head"><div><h1>Налаштування</h1><p>Ключ доступу, стан зовнішніх сервісів і вигляд сайту.</p></div></div>
    <div class="settings-grid">
      <section class="card" aria-labelledby="keyHead">
        <h2 id="keyHead">Ключ доступу до API</h2>
        <p class="muted small" style="margin:6px 0 16px">Ключ підтверджує, що запити надсилаєте саме ви. Його видає адміністратор сервісу. Ключ зберігається лише в цьому браузері й надсилається в заголовку X-API-Key; на сервері зберігається тільки його відбиток (SHA-256), з якого ключ не відновити.</p>
        <form id="settingsKeyForm" novalidate>
          <label class="field" for="settingsKey">Ключ</label>
          <span class="secret-field"><input type="password" id="settingsKey" value="${esc(state.key || "")}" placeholder="sk_…" autocomplete="off" spellcheck="false">
            <button type="button" class="btn ghost small" data-toggle-secret="settingsKey">Показати</button></span>
          <p class="form-error" id="settingsKeyError" role="alert"></p>
          <div class="row" style="margin-top:14px"><button class="btn primary" type="submit" id="settingsKeySave">Перевірити і зберегти</button>
            <button class="btn danger" type="button" id="settingsKeyForget" ${state.key ? "" : "disabled"}>Видалити з браузера</button></div>
        </form>
        <div id="meInfo" style="margin-top:18px"></div>
      </section>
      <section class="card" aria-labelledby="extHead">
        <h2 id="extHead">Зовнішні сервіси</h2>
        <p class="muted small" style="margin:6px 0 12px">Ключі до сторонніх сервісів зберігаються лише на сервері (файл .env) і ніколи не передаються в браузер, тому тут показано тільки їхній стан.</p>
        <div id="extStatus">${loadingHtml("Перевіряю стан сервера…")}</div>
      </section>
      <section class="card" aria-labelledby="themeHead">
        <h2 id="themeHead">Вигляд</h2>
        <fieldset style="border:0;padding:0;margin:12px 0 0"><legend class="sr-only">Тема</legend><div class="radio-row">
          ${[["light", "Світла"], ["dark", "Темна"], ["system", "Як у системі"]].map(([v, t]) => `<label><input type="radio" name="theme" value="${v}" ${pref === v ? "checked" : ""}> ${t}</label>`).join("")}</div></fieldset>
      </section>
      <section class="card" aria-labelledby="dataHead">
        <h2 id="dataHead">Дані в цьому браузері</h2>
        <p class="muted small" style="margin:6px 0 14px">Історія перевірок контрасту, позначки ручних перевірок аудиту, вибрані налаштування інструментів.</p>
        <button class="btn danger" type="button" id="clearLocal">Очистити локальні дані</button>
      </section>
    </div>`;
  $("#settingsKeyForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (await verifyAndSaveKey($("#settingsKey").value, $("#settingsKeyError"), $("#settingsKeySave"))) render();
  });
  $("#settingsKeyForget").addEventListener("click", async () => {
    if (!(await confirmAction("Видалити ключ з браузера?", "Сам ключ залишиться дійсним на сервері; ви зможете ввести його знову.", "Видалити"))) return;
    state.key = null; saveKey(null); setKeyStatus(null); toast("Ключ видалено з браузера", "success"); render();
  });
  $$("input[name=theme]").forEach((r) => r.addEventListener("change", () => setThemePref(r.value)));
  $("#clearLocal").addEventListener("click", async () => {
    if (!(await confirmAction("Очистити локальні дані?", "Буде видалено історію контрасту й позначки ручних перевірок. Ключ і тема залишаться.", "Очистити"))) return;
    try { Object.keys(localStorage).filter((k) => !["apiKey", "theme"].includes(k)).forEach((k) => localStorage.removeItem(k)); } catch { /* ігноруємо */ }
    toast("Локальні дані очищено", "success");
  });

  try {
    const h = await api("/health", { auth: false });
    if (!alive()) return;
    const ext = h.checks.external;
    const line = (ok, name, text) => `<div class="status-line"><span class="dot ${ok ? "ok" : "bad"}" aria-hidden="true"></span><span><b>${name}</b><br><span class="muted small">${text}</span></span><span class="badge ${ok ? "pass" : "warn"}">${ok ? "працює" : "обмежено"}</span></div>`;
    $("#extStatus").innerHTML =
      line(h.checks.database === "ok", "База даних", "Проєкти, кольори, аудити, журнал запитів")
      + line(ext.enabled, "The Color API", `Назви кольорів. Збережено в кеші: ${ext.thecolorapi_cached_names ?? "—"}`)
      + line(ext.enabled, "Colormind", "Генерація палітр; якщо недоступний — локальний генератор")
      + line(ext.google_fonts_key_configured, "Google Fonts", ext.google_fonts_key_configured ? "Ключ налаштовано на сервері" : "Ключ не налаштовано: використовується вбудований список шрифтів")
      + (ext.google_fonts_key_configured ? "" : `<p class="muted small" style="margin-top:10px">Щоб підключити Google Fonts, адміністратор додає ключ у файл /opt/designcheck-api/.env (рядок GOOGLE_FONTS_API_KEY=…) і перезапускає службу.</p>`);
  } catch (e) { $("#extStatus").innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }

  if (state.key) {
    try {
      const [me, logs] = await Promise.all([api("/me"), api("/me/logs?limit=10")]);
      if (!alive()) return;
      const used = me.rate_limit_per_minute - me.remaining_this_minute;
      $("#meInfo").innerHTML = `<dl class="kv">
        <dt>Назва</dt><dd>${esc(me.name)}</dd><dt>Префікс</dt><dd class="mono">${esc(me.key_prefix)}…</dd>
        <dt>Роль</dt><dd>${me.role === "admin" ? "адміністратор" : "користувач"}</dd><dt>Створено</dt><dd>${fmtDate(me.created_at, true)}</dd>
        <dt>Усього запитів</dt><dd>${me.total_requests}</dd>
        <dt>Ліміт</dt><dd>${me.rate_limit_per_minute} запитів за хвилину<div class="meter"><i style="width:${Math.min(100, (used / me.rate_limit_per_minute) * 100)}%"></i></div>
          <span class="muted small">Цієї хвилини використано ${used}, залишилось ${me.remaining_this_minute}. Ліміт захищає сервер і зовнішні сервіси від перевантаження.</span></dd></dl>
        <details class="plain" style="margin-top:14px"><summary>Останні запити цього ключа</summary><div class="table-wrap"><table class="data" style="margin-top:8px">
          <thead><tr><th>Час</th><th>Запит</th><th>Код</th><th>Тривалість</th></tr></thead>
          <tbody>${logs.map((l) => `<tr><td class="small">${fmtDate(l.ts)}</td><td class="mono small">${esc(l.method)} ${esc(l.path)}</td><td class="code-${String(l.status_code)[0]}">${l.status_code}</td><td class="small">${l.duration_ms} мс</td></tr>`).join("")}</tbody></table></div></details>`;
    } catch { /* ключ недійсний — помилку видно на кнопці ключа */ }
  }
}

// ================================================================ версія і старт
async function loadVersion() {
  $("#docsLink").href = API_BASE + "/docs";
  try {
    const v = await api("/version", { auth: false });
    $("#versionInfo").innerHTML = `Версія <b>${esc(v.version)}</b>, коміт <span class="mono">${esc(v.git.commit_short || "невідомо")}</span>`;
  } catch { $("#versionInfo").textContent = "API недоступне"; }
}

state.key = loadKey();
setKeyStatus(null);
loadVersion();
render();
if (!state.key) openKeyDialog();
