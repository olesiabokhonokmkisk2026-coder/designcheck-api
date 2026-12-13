/*
 * Вебінтерфейс до DesignCheck API.
 * Чистий JavaScript без фреймворків: сторінка лише надсилає запити до API
 * (fetch) і показує відповіді. Уся логіка (контраст, експорт, аудит) — на сервері.
 */

// ---------------------------------------------------------------- адреса API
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

const state = { key: null, projects: [], current: null, fontsLoaded: false, loadedFonts: new Set() };
const EMPTY_PROJECT_HTML = document.querySelector("#projectView").innerHTML;

// ---------------------------------------------------------------- утиліти
const $ = (sel, root = document) => root.querySelector(sel);

// Екранування HTML: дані від API вставляються в сторінку тільки через цю функцію,
// щоб текст на кшталт <script> у назві проєкту не виконався (захист від XSS).
function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function fmtDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? esc(iso) : d.toLocaleString("uk-UA", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

const cleanHex = (v) => {
  const m = String(v).trim().replace(/^#/, "").match(/^([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
  return "#" + h.toUpperCase();
};

// Колір тексту, що читається на фоні (для підписів на плашках). Остаточну
// перевірку контрасту робить сервер; тут лише візуальна підказка.
function inkOn(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? "#18181B" : "#FFFFFF";
}

function toast(message, isError = false) {
  const t = $("#toast");
  t.textContent = message;
  t.className = "toast show" + (isError ? " error" : "");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = "toast"), 3200);
}

function debounce(fn, ms = 300) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// localStorage може бути недоступним (приватний режим) — тому try/catch
function loadKey() { try { return localStorage.getItem("apiKey"); } catch { return null; } }
function saveKey(k) { try { k ? localStorage.setItem("apiKey", k) : localStorage.removeItem("apiKey"); } catch { /* ігноруємо */ } }

// ---------------------------------------------------------------- тема
// Початкову тему ставить скрипт у <head> (з localStorage або налаштувань системи).
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const dark = theme === "dark";
  $("#themeToggle").setAttribute("aria-pressed", String(dark));
  $("#themeLabel").textContent = dark ? "Увімкнути світлу тему" : "Увімкнути темну тему";
  $("#themeToggle").title = $("#themeLabel").textContent;
}
$("#themeToggle").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(next);
  try { localStorage.setItem("theme", next); } catch { /* ігноруємо */ }
});
applyTheme(document.documentElement.dataset.theme || "light");

// ---------------------------------------------------------------- контрольна шкала
// Смужка під шапкою показує кольори відкритого проєкту, як контрольна шкала
// на друкованому відбитку. Без проєкту — кольори тріадного друку (CMYK).
const PROCESS_COLORS = ["#00A3E0", "#C8195F", "#FFD400", "#1A1C23", "#8A8F9C", "#DCDFE5"];
function setProofStrip(colors) {
  const list = colors && colors.length ? colors : PROCESS_COLORS;
  $("#proofStrip").innerHTML = list.map((c) => `<span style="background:${esc(c)}"></span>`).join("");
}
setProofStrip();

// ---------------------------------------------------------------- запит до API
async function api(path, { method = "GET", body, auth = true, raw = false } = {}) {
  const headers = {};
  if (auth) {
    if (!state.key) { openKeyDialog(); throw new Error("Спершу введіть ключ API"); }
    headers["X-API-Key"] = state.key;
  }
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let res;
  try {
    res = await fetch(API_BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error("API недоступне. Перевірте з'єднання.");
  }
  if (res.status === 401) { setKeyStatus(false); openKeyDialog(); }
  if (res.status === 204) return null;
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    let msg = data.detail;
    if (Array.isArray(msg)) msg = msg.map((e) => `${e.loc.slice(-1)[0]}: ${e.msg}`).join("; "); // помилки валідації 422
    const err = new Error(msg || `Помилка ${res.status}`);
    err.status = res.status;
    throw err;
  }
  if (auth) setKeyStatus(true, res.headers.get("X-RateLimit-Remaining"), res.headers.get("X-RateLimit-Limit"));
  return raw ? res.text() : res.json();
}

// ---------------------------------------------------------------- ключ
// Кнопка ключа показує префікс ключа і скільки запитів ще можна зробити цієї хвилини
// (сервер повідомляє це в заголовках X-RateLimit-Remaining і X-RateLimit-Limit).
function setKeyStatus(ok, remaining, limit) {
  $("#keyDot").className = "dot " + (ok === true ? "ok" : ok === false ? "bad" : "");
  const btn = $("#keyButton");
  if (!state.key) { $("#keyLabel").textContent = "Ключ не задано"; btn.title = "Ввести ключ API"; return; }
  if (ok === false) { $("#keyLabel").textContent = "Ключ недійсний"; btn.title = "Ключ не прийнято. Введіть інший"; return; }
  const quota = remaining != null && limit != null ? `, ${remaining} з ${limit}` : "";
  $("#keyLabel").textContent = `${state.key.slice(0, 10)}…${quota}`;
  btn.title = quota
    ? `Ключ ${state.key.slice(0, 10)}…: цієї хвилини ще можна зробити ${remaining} запитів із ${limit}`
    : `Ключ ${state.key.slice(0, 10)}…`;
}

function openKeyDialog() {
  const d = $("#keyDialog");
  if (!d.open) { $("#keyInput").value = state.key || ""; d.showModal(); }
}

$("#keyButton").addEventListener("click", openKeyDialog);
$("#keyForm").addEventListener("submit", () => {
  state.key = $("#keyInput").value.trim() || null;
  saveKey(state.key);
  setKeyStatus(null);
  refreshTab();
});
$("#keyForget").addEventListener("click", () => { state.key = null; saveKey(null); setKeyStatus(null); $("#keyDialog").close(); });
document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => b.closest("dialog").close()));

// ---------------------------------------------------------------- вкладки
let currentTab = "projects";
function selectTab(name) {
  document.querySelectorAll(".tab").forEach((b) => { b.classList.toggle("active", b.dataset.tab === name); b.setAttribute("aria-selected", b.dataset.tab === name); });
  document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === "tab-" + name));
  currentTab = name;
  refreshTab();
}
document.querySelectorAll(".tab").forEach((btn) => btn.addEventListener("click", () => selectTab(btn.dataset.tab)));

function refreshTab() {
  if (!state.key) return;
  if (currentTab === "projects") loadProjects();
  if (currentTab === "tools") initTools();
  if (currentTab === "audit") { loadAuditHistory(); fillProjectSelect(); }
  if (currentTab === "me") loadMe();
}

// ================================================================ ПРОЄКТИ
async function loadProjects(selectId) {
  try {
    const data = await api("/projects?limit=100");
    state.projects = data.items;
    renderProjectList();
    const id = selectId ?? state.current?.id ?? state.projects[0]?.id;
    if (id) openProject(id);
    else { $("#projectView").innerHTML = EMPTY_PROJECT_HTML; setProofStrip(); }
  } catch (e) { toast(e.message, true); }
}

function renderProjectList() {
  $("#projectList").innerHTML = state.projects.length ? state.projects.map((p) => `
    <li><button type="button" data-id="${p.id}" class="${state.current?.id === p.id ? "active" : ""}">
      <span>${esc(p.name)}</span>
      <span class="meta">${p.colors_count} кольорів · ${p.audits_count} аудитів</span>
    </button></li>`).join("") : `<li class="muted small" style="padding:10px 12px">Проєктів ще немає. Створіть перший кнопкою вище.</li>`;
}

$("#projectList").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-id]");
  if (b) openProject(Number(b.dataset.id));
});

async function openProject(id) {
  try {
    const [project, matrix, audits] = await Promise.all([
      api(`/projects/${id}`), api(`/projects/${id}/contrast`), api(`/audits?project_id=${id}&limit=10`),
    ]);
    state.current = project;
    renderProjectList();
    renderProject(project, matrix, audits);
  } catch (e) {
    if (e.status === 404) { state.current = null; return loadProjects(); }
    toast(e.message, true);
  }
}

function renderProject(p, matrix, audits = []) {
  setProofStrip(p.colors.map((c) => c.hex));
  if (p.heading_font) loadFontCss(p.heading_font);
  if (p.body_font) loadFontCss(p.body_font);
  const roleOptions = Object.entries(ROLES).map(([v, t]) => `<option value="${v}">${t}</option>`).join("");
  $("#projectView").innerHTML = `
    <div class="card">
      <div class="project-head">
        <div>
          <h1>${esc(p.name)}</h1>
          ${p.description ? `<p class="muted">${esc(p.description)}</p>` : ""}
          <div class="fonts-line">
            <span>Заголовки: <b>${esc(p.heading_font || "не вибрано")}</b></span>
            <span>Текст: <b>${esc(p.body_font || "не вибрано")}</b></span>
          </div>
          ${p.heading_font || p.body_font ? `
          <div class="font-preview">
            <p class="font-preview-h" style="font-family:'${esc(p.heading_font || "")}', var(--font-display)">${esc(p.name)}</p>
            <p class="font-preview-b" style="font-family:'${esc(p.body_font || "")}', var(--font-body)">Так виглядатиме основний текст вашого продукту: спокійний, зручний для читання абзац.</p>
          </div>` : ""}
        </div>
        <div class="row">
          <button class="btn small" data-action="edit" type="button">Редагувати</button>
          <button class="btn small danger" data-action="delete" type="button">Видалити</button>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="section-title"><h2>Колірні токени (${p.colors.length})</h2></div>
      <div class="swatches">
        ${p.colors.map((c) => `
          <div class="swatch">
            <div class="swatch-color" style="background:${c.hex};color:${inkOn(c.hex)}"><span>Aa</span></div>
            <div class="swatch-body">
              <span class="token">${esc(c.token)}</span>
              <span class="hex">${esc(c.hex)}</span>
              <span class="role">${esc(ROLES[c.role] || c.role)}</span>
              ${c.color_name ? `<span class="muted small">${esc(c.color_name)}</span>` : ""}
              <div class="swatch-actions">
                <button type="button" data-action="recolor" data-id="${c.id}" data-hex="${c.hex}">Змінити</button>
                <button type="button" data-action="del-color" data-id="${c.id}">Видалити</button>
              </div>
            </div>
          </div>`).join("") || `<p class="muted">Додайте перший колір нижче.</p>`}
      </div>
      <form class="add-color" id="addColorForm">
        <input name="token" required pattern="[a-z][a-z0-9\\-]{0,39}" placeholder="token, напр. primary" aria-label="Назва токена">
        <span class="color-field"><input type="color" name="pick" value="#5B57E8" aria-label="Вибір кольору"><input name="hex" value="#5B57E8" maxlength="7" aria-label="HEX"></span>
        <select name="role" aria-label="Роль кольору">${roleOptions}</select>
        <button class="btn primary" type="submit">Додати колір</button>
      </form>
    </div>

    <div class="card">
      <div class="section-title">
        <h2>Матриця контрастів</h2>
        <div class="summary-pills">
          <span class="badge pass">✓ ${matrix.pass_aa}</span>
          <span class="badge fail">✕ ${matrix.fail_aa}</span>
        </div>
      </div>
      ${matrix.note ? `<p class="muted">${esc(matrix.note)}</p>` : ""}
      ${matrix.pairs.length ? `<div style="overflow-x:auto"><table class="matrix">
        <thead><tr><th>Зразок</th><th>Текст / елемент</th><th>Фон</th><th>Контраст</th><th>Потрібно</th><th>Результат</th></tr></thead>
        <tbody>${matrix.pairs.map((r) => `
          <tr>
            <td><span class="sample" style="color:${r.fg_hex};background:${r.bg_hex}">Aa</span></td>
            <td>${esc(r.foreground)} <span class="mono muted">${r.fg_hex}</span></td>
            <td>${esc(r.background)} <span class="mono muted">${r.bg_hex}</span></td>
            <td class="mono"><b>${r.ratio_text}</b></td>
            <td class="mono">${r.required_ratio}:1</td>
            <td>${r.passes ? `<span class="badge pass">✓ ${esc(r.level)}</span>` : `<span class="badge fail">✕ не проходить</span>`}</td>
          </tr>`).join("")}</tbody></table></div>` : ""}
    </div>

    <div class="card">
      <div class="section-title"><h2>Експорт токенів</h2></div>
      <div class="export-bar">
        <select id="exportFormat" aria-label="Формат">
          <option value="css">CSS-змінні</option><option value="json">JSON (W3C Design Tokens)</option><option value="tailwind">Tailwind config</option>
        </select>
        <select id="exportShades" aria-label="Відтінки">
          <option value="none">без відтінків</option><option value="brand">відтінки для бренду</option><option value="all">відтінки для всіх</option>
        </select>
        <button class="btn" type="button" id="copyExport">Копіювати</button>
        <button class="btn" type="button" id="downloadExport">Завантажити</button>
      </div>
      <pre class="code" id="exportOut">…</pre>
    </div>

    <div class="card">
      <div class="section-title"><h2>Перевірки доступності сайту</h2></div>
      <p class="muted section-note">Сюди потрапляють аудити, під час яких ви вибрали цей проєкт. Так видно, наскільки доступний сайт, для якого створено дизайн-систему, і як змінюється оцінка після виправлень.</p>
      ${audits.length ? `<ul class="project-audits">${audits.map((a) => `
        <li>
          <span class="pa-score" style="color:${a.score >= 90 ? "var(--pass)" : a.score >= 60 ? "var(--warm)" : "var(--fail)"}">${a.score}</span>
          <span class="pa-url mono">${esc(a.url.replace(/^https?:\/\//, ""))}</span>
          <span class="muted small">${a.issues_count} проблем, ${fmtDate(a.created_at)}</span>
          <button class="btn small" type="button" data-action="open-audit" data-id="${a.id}">Відкрити</button>
        </li>`).join("")}</ul>`
        : `<p class="small">Ще немає. Перевірте сайт на вкладці «Аудит доступності» і виберіть там цей проєкт.</p>`}
    </div>`;

  const form = $("#addColorForm");
  linkColorInputs(form.elements.pick, form.elements.hex);
  form.addEventListener("submit", addColor);
  $("#exportFormat").addEventListener("change", loadExport);
  $("#exportShades").addEventListener("change", loadExport);
  $("#copyExport").addEventListener("click", () => navigator.clipboard.writeText($("#exportOut").textContent).then(() => toast("Скопійовано")));
  $("#downloadExport").addEventListener("click", downloadExport);
  loadExport();
}

function linkColorInputs(pick, text, onChange) {
  pick.addEventListener("input", () => { text.value = pick.value.toUpperCase(); onChange?.(); });
  text.addEventListener("input", () => { const h = cleanHex(text.value); if (h) { pick.value = h; onChange?.(); } });
}

async function addColor(e) {
  e.preventDefault();
  const f = e.target.elements;
  const hex = cleanHex(f.hex.value);
  if (!hex) return toast("Невірний HEX-колір", true);
  try {
    const c = await api(`/projects/${state.current.id}/colors`, { method: "POST", body: { token: f.token.value.trim(), hex, role: f.role.value } });
    toast(c.color_name ? `Додано: ${c.color_name}` : "Колір додано");
    loadProjects(state.current.id);
  } catch (err) { toast(err.message, true); }
}

async function loadExport() {
  const fmt = $("#exportFormat").value;
  try {
    $("#exportOut").textContent = await api(`/projects/${state.current.id}/export?format=${fmt}&shades_for=${$("#exportShades").value}`, { raw: true });
  } catch (e) { $("#exportOut").textContent = e.message; }
}

function downloadExport() {
  const ext = { css: "tokens.css", json: "tokens.json", tailwind: "tailwind.config.js" }[$("#exportFormat").value];
  const url = URL.createObjectURL(new Blob([$("#exportOut").textContent], { type: "text/plain" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: ext });
  a.click();
  URL.revokeObjectURL(url);
}

$("#projectView").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-action]");
  if (btn?.dataset.action === "new-project") return openProjectDialog();
  if (!btn || !state.current) return;
  const action = btn.dataset.action;
  try {
    if (action === "edit") openProjectDialog(state.current);
    if (action === "open-audit") {
      const audit = await api(`/audits/${btn.dataset.id}`);
      selectTab("audit");
      renderAudit(audit);
    }
    if (action === "delete" && confirmTwice(`проєкт «${state.current.name}»`)) {
      await api(`/projects/${state.current.id}`, { method: "DELETE" });
      state.current = null; toast("Проєкт видалено"); loadProjects();
    }
    if (action === "del-color" && confirmTwice("колір")) {
      await api(`/colors/${btn.dataset.id}`, { method: "DELETE" });
      loadProjects(state.current.id);
    }
    if (action === "recolor") {
      // нативний вибір кольору: змінюємо колір токена одним кліком
      const picker = Object.assign(document.createElement("input"), { type: "color", value: btn.dataset.hex.toLowerCase() });
      picker.addEventListener("change", async () => {
        try { await api(`/colors/${btn.dataset.id}`, { method: "PATCH", body: { hex: picker.value } }); loadProjects(state.current.id); }
        catch (err) { toast(err.message, true); }
      });
      picker.click();
    }
  } catch (err) { toast(err.message, true); }
});

// Підтвердження без window.confirm: повторне натискання протягом 3 с
function confirmTwice(what) {
  const now = Date.now();
  if (state.pendingConfirm && now - state.pendingConfirm < 3000) { state.pendingConfirm = 0; return true; }
  state.pendingConfirm = now;
  toast(`Натисніть ще раз, щоб видалити ${what}`);
  return false;
}

// ---------- діалог проєкту
async function openProjectDialog(project = null) {
  const form = $("#projectForm");
  form.reset();
  form.dataset.id = project?.id ?? "";
  $("#projectTitle").textContent = project ? "Редагувати проєкт" : "Новий проєкт";
  $("#projectError").textContent = "";
  $("#projectDialog").showModal();
  await ensureFontList();
  for (const k of ["name", "description"]) form.elements[k].value = project?.[k] ?? "";
  for (const k of ["heading_font", "body_font"]) {
    const select = form.elements[k], value = project?.[k] ?? "";
    // шрифт проєкту може бути відсутній у каталозі (напр. введений через API) — додаємо його
    if (value && ![...select.options].some((o) => o.value === value)) select.add(new Option(value, value), 1);
    select.value = value;
  }
}

$("#newProject").addEventListener("click", () => openProjectDialog());
$("#projectForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const body = {};
  for (const k of ["name", "description", "heading_font", "body_font"]) body[k] = f[k].value.trim() || null;
  const id = e.target.dataset.id;
  try {
    const p = id ? await api(`/projects/${id}`, { method: "PATCH", body }) : await api("/projects", { method: "POST", body });
    $("#projectDialog").close();
    toast(id ? "Збережено" : "Проєкт створено");
    loadProjects(p.id);
  } catch (err) { $("#projectError").textContent = err.message; }
});

// ================================================================ ІНСТРУМЕНТИ
function initTools() {
  checkContrast();
  if (!$("#shadesOut").children.length) loadShades();
  ensureFontList();
}

// ---------- контраст
const cFg = $("#cFg"), cBg = $("#cBg");
const checkContrast = debounce(async () => {
  const fg = cleanHex(cFg.value), bg = cleanHex(cBg.value);
  if (!fg || !bg) return;
  $("#contrastPreview").style.cssText = `color:${fg};background:${bg}`;
  try {
    const r = await api(`/tools/contrast?fg=${fg.slice(1)}&bg=${bg.slice(1)}`);
    $("#ratioValue").textContent = r.ratio_text;
    const badge = (ok, label) => `<span class="badge ${ok ? "pass" : "fail"}">${ok ? "✓" : "✕"} ${label}</span>`;
    $("#ratioBadges").innerHTML = badge(r.normal_text.AA, "AA текст") + badge(r.normal_text.AAA, "AAA текст")
      + badge(r.large_text.AA, "AA великий") + badge(r.ui_components.AA, "UI-елементи");
    $("#ratioSuggestion").innerHTML = r.suggested_foreground
      ? `Найближчий відтінок, що проходить AA: <button type="button" data-hex="${r.suggested_foreground.hex}">${r.suggested_foreground.hex}</button> (${r.suggested_foreground.ratio}:1)`
      : "";
  } catch (e) { toast(e.message, true); }
});
linkColorInputs($("#cFgPick"), cFg, checkContrast);
linkColorInputs($("#cBgPick"), cBg, checkContrast);
$("#swapColors").addEventListener("click", () => {
  [cFg.value, cBg.value] = [cBg.value, cFg.value];
  $("#cFgPick").value = cleanHex(cFg.value); $("#cBgPick").value = cleanHex(cBg.value);
  checkContrast();
});
$("#ratioSuggestion").addEventListener("click", (e) => {
  const h = e.target.dataset.hex;
  if (h) { cFg.value = h; $("#cFgPick").value = h; checkContrast(); }
});

// ---------- відтінки
linkColorInputs($("#shadePick"), $("#shadeHex"));
$("#shadeBtn").addEventListener("click", loadShades);
async function loadShades() {
  const hex = cleanHex($("#shadeHex").value);
  if (!hex) return toast("Невірний HEX-колір", true);
  try {
    const [scale, info] = await Promise.all([api(`/tools/colors/${hex.slice(1)}/shades`), api(`/tools/colors/${hex.slice(1)}`)]);
    $("#shadesOut").innerHTML = scale.shades.map((s) => `
      <button class="shade" type="button" style="background:${s.hex};color:${s.text_color}" data-hex="${s.hex}" title="${s.hex} — натисніть, щоб скопіювати">
        <span>${s.step}</span><span class="r">${s.on_white}</span></button>`).join("");
    $("#colorInfo").innerHTML = `<b>${esc(info.name || "Назва недоступна")}</b> · RGB ${info.rgb.r}, ${info.rgb.g}, ${info.rgb.b}
      · HSL ${info.hsl.h}°, ${info.hsl.s}%, ${info.hsl.l}% · на білому ${info.contrast_on_white}:1
      <span class="muted small">(назва: ${esc(info.name_source)})</span>`;
  } catch (e) { toast(e.message, true); }
}
$("#shadesOut").addEventListener("click", (e) => {
  const h = e.target.closest("[data-hex]")?.dataset.hex;
  if (h) navigator.clipboard.writeText(h).then(() => toast(`${h} скопійовано`));
});

// ---------- палітра
linkColorInputs($("#seedPick"), $("#seedHex"));
$("#paletteBtn").addEventListener("click", async () => {
  const seed = $("#useSeed").checked && cleanHex($("#seedHex").value) ? [cleanHex($("#seedHex").value)] : [];
  const btn = $("#paletteBtn");
  btn.disabled = true;
  try {
    const p = await api("/tools/palette", { method: "POST", body: { seed, model: "ui" } });
    $("#paletteOut").innerHTML = p.colors.map((c) => `<button type="button" style="background:${c.hex};color:${c.text_color}" data-hex="${c.hex}" title="Скопіювати">${c.hex}</button>`).join("");
    $("#paletteSource").textContent = p.source === "colormind" ? "Згенеровано нейромережею Colormind" : "Colormind недоступний — згенеровано локально за колірним колом";
  } catch (e) { toast(e.message, true); }
  btn.disabled = false;
});
$("#paletteOut").addEventListener("click", (e) => {
  const h = e.target.dataset.hex;
  if (h) navigator.clipboard.writeText(h).then(() => toast(`${h} скопійовано`));
});

// ---------- шрифти
async function ensureFontList() {
  if (state.fontsLoaded || !state.key) return;
  try {
    const data = await api("/fonts?limit=200");
    state.fontsLoaded = true;
    $("#headingFont").innerHTML = data.items.map((f) => `<option>${esc(f.family)}</option>`).join("");
    const options = `<option value="">Не вибрано</option>` + data.items.map((f) => `<option value="${esc(f.family)}">${esc(f.family)}</option>`).join("");
    for (const name of ["heading_font", "body_font"]) $("#projectForm").elements[name].innerHTML = options;
    const pd = data.items.find((f) => f.family === "Playfair Display");
    if (pd) $("#headingFont").value = pd.family;
    $("#fontsSource").textContent = data.source === "google-fonts" ? "Каталог: Google Fonts API" : "Каталог: вбудований список (ключ Google Fonts не налаштовано)";
  } catch (e) { toast(e.message, true); }
}

// Підвантажує шрифт з Google Fonts лише для попереднього перегляду
function loadFontCss(family) {
  if (state.loadedFonts.has(family)) return;
  state.loadedFonts.add(family);
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}:wght@400;700&display=swap`;
  document.head.append(link);
}

$("#pairBtn").addEventListener("click", async () => {
  const heading = $("#headingFont").value;
  try {
    const data = await api(`/fonts/pairs?heading=${encodeURIComponent(heading)}&limit=4`);
    loadFontCss(heading);
    data.pairs.forEach((p) => loadFontCss(p.body));
    $("#pairsOut").innerHTML = data.pairs.map((p) => `
      <div class="pair">
        <p class="pair-h" style="font-family:'${esc(heading)}'">Простір для ідей</p>
        <p class="pair-b" style="font-family:'${esc(p.body)}'">Добрий інтерфейс непомітний: людина досягає мети і не думає про кнопки.</p>
        <div class="pair-meta">${esc(heading)} + <b>${esc(p.body)}</b> — ${esc(p.reason)} · <a href="${esc(p.google_fonts_url)}" target="_blank" rel="noopener">Google Fonts</a></div>
      </div>`).join("") || `<p class="muted">Пар не знайдено.</p>`;
  } catch (e) { toast(e.message, true); }
});

// ================================================================ АУДИТ
async function fillProjectSelect() {
  try {
    const data = await api("/projects?limit=100");
    const keep = $("#auditProject").value;
    $("#auditProject").innerHTML = `<option value="">Не зберігати в проєкт</option>` + data.items.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("");
    $("#auditProject").value = keep;
  } catch { /* не критично */ }
}

$("#auditForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#auditBtn");
  btn.disabled = true;
  $("#auditResult").innerHTML = `<div class="card loading"><span class="spinner"></span> Завантажую і перевіряю сторінку…</div>`;
  try {
    const pid = $("#auditProject").value;
    const audit = await api("/audits", { method: "POST", body: { url: $("#auditUrl").value.trim(), project_id: pid ? Number(pid) : null } });
    renderAudit(audit);
    loadAuditHistory();
  } catch (err) {
    $("#auditResult").innerHTML = `<div class="card"><h2>Не вдалося перевірити</h2><p class="muted">${esc(err.message)}</p></div>`;
  }
  btn.disabled = false;
});

const SEVERITY_TEXT = {
  critical: "частина людей зовсім не зможе скористатися сторінкою",
  serious: "користуватися можна, але дуже незручно",
  moderate: "заважає орієнтуватися на сторінці",
  minor: "дрібниця, яку варто виправити",
};

function timesWord(n) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return "раз";
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return "рази";
  return "разів";
}

function scoreVerdict(score) {
  if (score >= 90) return "Добрий рівень: автоматична перевірка знайшла лише дрібниці.";
  if (score >= 60) return "Є помітні проблеми: частині людей буде незручно користуватися сторінкою.";
  return "Серйозні проблеми: для частини людей сторінка фактично недоступна.";
}

function renderIssue(i) {
  const fixCode = i.fix_before && i.fix_after ? `
        <div class="fix-code">
          <div><span class="fix-label">Було</span><code>${esc(i.fix_before)}</code></div>
          <div><span class="fix-label good">Стало</span><code>${esc(i.fix_after)}</code></div>
        </div>` : "";
  return `
    <article class="issue ${i.severity}">
      <header class="issue-head">
        <h3>${esc(i.title)}</h3>
        <span class="sev ${i.severity}">${SEVERITY[i.severity]}</span>
      </header>
      <p class="issue-sub">Знайдено ${i.count} ${timesWord(i.count)}${i.penalty ? `, мінус ${i.penalty} балів` : ""}. Наслідок: ${SEVERITY_TEXT[i.severity]}.</p>
      <dl class="issue-body">
        ${i.problem ? `<dt>Що не так</dt><dd>${esc(i.problem)}</dd>` : ""}
        ${i.who ? `<dt>Кому це заважає</dt><dd>${esc(i.who)}</dd>` : ""}
        <dt>Як виправити</dt><dd>${esc(i.hint)}${fixCode}</dd>
      </dl>
      <details>
        <summary>Де саме на сторінці: ${i.examples.length === i.count ? "" : `перші ${i.examples.length} з ${i.count}, `}фрагменти коду</summary>
        <p class="ex-note">Це шматки HTML-коду перевіреної сторінки, у яких знайдено проблему. Знайдіть їх у коді сайту (у браузері: права кнопка миші → «Переглянути код»).</p>
        ${i.examples.map((x) => `<code class="ex">${esc(x)}</code>`).join("")}
      </details>
      ${i.wcag_url ? `<a class="wcag-link" href="${esc(i.wcag_url)}" target="_blank" rel="noopener">Критерій WCAG ${esc(i.wcag)} на сайті W3C (англійською)</a>` : `<p class="muted small">Критерій WCAG ${esc(i.wcag)}</p>`}
    </article>`;
}

function renderAudit(a) {
  const color = a.score >= 90 ? "var(--pass)" : a.score >= 60 ? "var(--warm)" : "var(--fail)";
  const s = a.stats;
  $("#auditResult").innerHTML = `
    <div class="card score-card">
      <div class="score-ring" style="--v:${a.score};--c:${color}" role="img" aria-label="Оцінка ${a.score} зі 100"><span>${a.score}</span></div>
      <div style="min-width:0">
        <h2>${esc(a.page_title || "Сторінка без заголовка")}</h2>
        <p class="muted mono" style="word-break:break-all">${esc(a.final_url || a.url)}</p>
        <p class="verdict">${scoreVerdict(a.score)}</p>
        <div class="stats-line">
          <span>${s.images} зображень</span><span>${s.links} посилань</span>
          <span>${s.headings} заголовків</span><span>${s.form_fields} полів форм</span>
          <span>порушено ${s.rules_failed} правил із ${s.rules_checked}</span><span>${fmtDate(a.created_at)}</span>
        </div>
      </div>
    </div>
    <details class="card how-score">
      <summary>Як рахується оцінка</summary>
      <p>Перевірка починається зі 100 балів. За кожне порушене правило знімаються бали залежно від серйозності:
        критично — 15, серйозно — 8, помірно — 4, незначно — 2. Якщо одна проблема трапляється 5 разів і більше, штраф подвоюється.</p>
      <p>Це автоматична перевірка коду сторінки: вона знаходить типові помилки, але не замінює перевірку живими людьми з екранним читачем і клавіатурою.</p>
    </details>
    ${a.issues.length ? a.issues.map(renderIssue).join("") : `<div class="card"><h2>Проблем не знайдено</h2><p class="muted">Автоматична перевірка пройдена. Для повної впевненості протестуйте сторінку з клавіатури та екранним читачем.</p></div>`}`;
}

async function loadAuditHistory() {
  try {
    const items = await api("/audits?limit=30");
    $("#auditHistory").innerHTML = items.length ? items.map((a) => `
      <li><button type="button" data-id="${a.id}">
        <span class="mono small" style="word-break:break-all">${esc(a.url.replace(/^https?:\/\//, ""))}</span>
        <span class="meta"><b style="color:${a.score >= 90 ? "var(--pass)" : a.score >= 60 ? "var(--warm)" : "var(--fail)"}">${a.score}</b> · ${a.issues_count} проблем · ${fmtDate(a.created_at)}</span>
      </button></li>`).join("") : `<li class="muted small" style="padding:8px">Аудитів ще не було</li>`;
  } catch (e) { toast(e.message, true); }
}

$("#auditHistory").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-id]");
  if (!b) return;
  try { renderAudit(await api(`/audits/${b.dataset.id}`)); } catch (err) { toast(err.message, true); }
});

// ================================================================ МІЙ КЛЮЧ
async function loadMe() {
  try {
    const [me, stats, logs] = await Promise.all([api("/me"), api("/stats"), api("/me/logs?limit=25")]);
    const used = me.rate_limit_per_minute - me.remaining_this_minute;
    $("#meBox").innerHTML = `
      <h2>Ключ</h2>
      <dl class="kv">
        <dt>Назва</dt><dd>${esc(me.name)}</dd>
        <dt>Префікс</dt><dd class="mono">${esc(me.key_prefix)}…</dd>
        <dt>Роль</dt><dd>${esc(me.role)}</dd>
        <dt>Створено</dt><dd>${fmtDate(me.created_at)}</dd>
        <dt>Усього запитів</dt><dd>${me.total_requests}</dd>
        <dt>Ліміт</dt><dd>${me.rate_limit_per_minute} запитів / хв
          <div class="meter"><i style="width:${Math.min(100, (used / me.rate_limit_per_minute) * 100)}%"></i></div>
          <span class="muted small">використано ${used}, залишилось ${me.remaining_this_minute}</span></dd>
      </dl>`;
    $("#statsBox").innerHTML = `
      <h2>Статистика</h2>
      <dl class="kv">
        <dt>Проєктів</dt><dd>${stats.projects}</dd>
        <dt>Кольорів</dt><dd>${stats.colors}</dd>
        <dt>Аудитів</dt><dd>${stats.audits}</dd>
        <dt>Середня оцінка</dt><dd>${stats.audit_score_avg ?? "—"}</dd>
        <dt>Найнижча / найвища</dt><dd>${stats.audit_score_min ?? "—"} / ${stats.audit_score_max ?? "—"}</dd>
      </dl>`;
    $("#logsTable").innerHTML = `
      <thead><tr><th>Час</th><th>Метод</th><th>Шлях</th><th>Код</th><th>Тривалість</th><th>IP</th></tr></thead>
      <tbody>${logs.map((l) => `
        <tr><td>${fmtDate(l.ts)}</td><td class="mono">${esc(l.method)}</td>
        <td class="mono">${esc(l.path)}${l.query ? "?" + esc(l.query) : ""}</td>
        <td class="code-${String(l.status_code)[0]}">${l.status_code}</td>
        <td>${l.duration_ms} мс</td><td class="mono">${esc(l.client_ip || "—")}</td></tr>`).join("")}</tbody>`;
  } catch (e) { toast(e.message, true); }
}

// ================================================================ версія і старт
async function loadVersion() {
  $("#docsLink").href = API_BASE + "/docs";
  try {
    const v = await api("/version", { auth: false });
    $("#versionInfo").innerHTML = `Версія <b>${esc(v.version)}</b>, коміт <span class="mono">${esc(v.git.commit_short || "невідомо")}</span>`;
  } catch {
    $("#versionInfo").textContent = "API недоступне";
  }
}

state.key = loadKey();
setKeyStatus(null);
loadVersion();
if (state.key) loadProjects(); else openKeyDialog();
