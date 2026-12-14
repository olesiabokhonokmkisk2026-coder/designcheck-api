# DesignCheck API

Курсова робота: власний API-сервіс на власному сервері.
Автор: **Бохонок Олеся**, група КІСК-12, НУ «Львівська політехніка».

DesignCheck — сервіс для дизайнерів інтерфейсів. Він зберігає дизайн-токени (кольори, шрифти),
перевіряє контраст за WCAG 2.2, будує шкали відтінків, генерує палітри, підбирає шрифтові пари,
експортує токени в CSS / JSON / Tailwind і проводить автоматичний аудит доступності вебсторінок.

| | Адреса |
|---|---|
| API | https://api.olesia-bokhonok.politechlinux.webuniverseua.com |
| Документація (Swagger) | https://api.olesia-bokhonok.politechlinux.webuniverseua.com/docs |
| Вебінтерфейс | https://olesia-bokhonok.politechlinux.webuniverseua.com (або https://api.olesia-bokhonok.politechlinux.webuniverseua.com/app/) |

## Архітектура

```
Клієнт (браузер, curl)
   │  HTTPS :443
   ▼
Nginx ── TLS-сертифікат, редирект 80→443, маршрутизація за доменом і шляхом
   │  HTTP 127.0.0.1:8000           │ статичні файли frontend/
   ▼                                ▼
Uvicorn + FastAPI (systemd)      Вебінтерфейс (HTML/CSS/JS)
   │            │
   ▼            ▼
SQLite       Зовнішні джерела: The Color API (назви кольорів), Colormind (палітри),
             Google Fonts API (каталог шрифтів), власний парсер сторінок (аудит)
```

## Автентифікація

Усі основні ендпоінти потребують заголовка `X-API-Key`:

```bash
curl -H "X-API-Key: sk_..." https://api.olesia-bokhonok.politechlinux.webuniverseua.com/projects
```

* немає ключа / неправильний / відкликаний ключ → `401`;
* роль `user` намагається виконати адмін-дію → `403`;
* перевищено ліміт запитів за хвилину → `429` + заголовок `Retry-After`.

Ключі зберігаються в таблиці `api_keys` у вигляді SHA-256 хешу. Сам ключ показується один раз при створенні.
Кожен ключ бачить лише свої проєкти й аудити.

## Карта ендпоінтів

Динамічна карта: `GET /endpoints`, інтерактивна документація: `GET /docs`.
Кольори в адресі пишуться без `#`: `/tools/colors/2563EB`.

### Службові (публічні, без ключа)

| Метод | Шлях | Опис |
|---|---|---|
| GET | `/` | Довідка про сервіс |
| GET | `/version` | Версія `1.0.0` + git-коміт (визначається автоматично) |
| GET | `/health` | Стан сервісу: база даних, налаштування зовнішніх джерел |
| GET | `/endpoints` | Карта всіх ендпоінтів (генерується з OpenAPI) |
| GET | `/docs`, `/redoc`, `/openapi.json` | Swagger UI / ReDoc / специфікація OpenAPI |

### Основні (потрібен `X-API-Key`) — 32 ендпоінти

| # | Метод | Шлях | Опис |
|---|---|---|---|
| 1 | GET | `/projects` | Мої проєкти: пошук `q`, сортування `sort` (updated, created, name), пагінація |
| 2 | POST | `/projects` | Створити проєкт (назва, опис, шрифти) |
| 3 | GET | `/projects/{id}` | Проєкт з усіма кольорами |
| 4 | PATCH | `/projects/{id}` | Змінити проєкт |
| 5 | DELETE | `/projects/{id}` | Видалити проєкт разом з кольорами |
| 6 | POST | `/projects/{id}/duplicate` | Дублювати проєкт разом з кольорами |
| 7 | GET | `/projects/{id}/colors` | Колірні токени проєкту |
| 8 | POST | `/projects/{id}/colors` | Додати колір (назва — з The Color API) |
| 9 | PATCH | `/colors/{id}` | Змінити колір |
| 10 | DELETE | `/colors/{id}` | Видалити колір |
| 11 | GET | `/projects/{id}/contrast` | Матриця контрастів «текст на фоні» за WCAG |
| 12 | GET | `/projects/{id}/export` | Експорт токенів: `css`, `scss`, `json` (W3C Design Tokens), `tailwind` |
| 13 | GET | `/tools/contrast?fg=&bg=` | Контраст двох кольорів, рівні AA/AAA, підказка кольору |
| 14 | GET | `/tools/colors/{hex}` | Опис кольору: RGB, HSL, яскравість, назва |
| 15 | GET | `/tools/colors/{hex}/shades` | Шкала відтінків (типово 50–950, `count` від 5 до 15) з контрастом |
| 16 | POST | `/tools/palette` | Палітра з 5 кольорів: правило `rule` (Colormind або гармонія на колі Іттена: доповнювальні, тріада…), стиль `style` (яскрава, природна, пастельна, глибока), закріплені позиції `locked` |
| 17 | POST | `/tools/colorblind` | Симуляція порушень кольоросприйняття: протанопія, дейтеранопія, тританопія, ахроматопсія |
| 18 | GET | `/fonts` | Каталог шрифтів з фільтрами (кирилиця, категорія) |
| 19 | GET | `/fonts/pairs?heading=` | Шрифт для тексту до шрифту заголовків |
| 20 | POST | `/audits` | Аудит доступності сторінки за адресою (14 автоматичних правил) |
| 21 | GET | `/audits` | Історія аудитів |
| 22 | GET | `/audits/{id}` | Повний звіт аудиту з поясненнями |
| 23 | DELETE | `/audits/{id}` | Видалити аудит |
| 24 | GET | `/me` | Інформація про свій ключ і залишок ліміту |
| 25 | GET | `/me/logs` | Журнал власних запитів |
| 26 | GET | `/stats` | Статистика: проєкти, кольори, середня оцінка аудитів |
| 27 | GET | `/admin/keys` | Список ключів *(admin)* |
| 28 | POST | `/admin/keys` | Створити ключ *(admin)* |
| 29 | PATCH | `/admin/keys/{id}` | Заблокувати / змінити ліміт *(admin)* |
| 30 | DELETE | `/admin/keys/{id}` | Видалити ключ *(admin)* |
| 31 | GET | `/admin/logs` | Журнал усіх запитів: хто, коли, куди *(admin)* |
| 32 | POST | `/admin/ratelimit/reset` | Скинути лічильники ліміту *(admin)* |

## Зовнішні джерела даних

| Джерело | Для чого | Якщо недоступне |
|---|---|---|
| [The Color API](https://www.thecolorapi.com) | Людська назва кольору | Назва не заповнюється, решта працює; відповіді кешуються в БД |
| [Colormind](http://colormind.io/api-access/) | Генерація палітри нейромережею | Палітра будується локально за колірним колом |
| [Google Fonts Developer API](https://developers.google.com/fonts/docs/developer_api) | Каталог шрифтів (потрібен ключ) | Вбудований список шрифтів з кирилицею |
| Власний парсер сторінок | Аудит доступності | Зрозуміла помилка 4xx/5xx (тайм-аут, не HTML, завелика сторінка) |

Аудит захищено від SSRF: дозволені лише http/https і порти 80/443, адреси внутрішніх мереж відхиляються,
кожна переадресація перевіряється, тайм-аут 10 с, максимум 2 МБ.

## Запуск локально

```bash
python3 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env               # і змінити DB_PATH на data/app.db
python manage.py init-db
python manage.py create-key --name "Я (адмін)" --role admin
python manage.py seed-demo --key-id 1
uvicorn app.main:app --reload
pytest -v
```

## Розгортання на сервері

Сервер: Ubuntu 24.04, команди виконуються від root.

```bash
# 1. Програми і службовий користувач без права входу
apt update && apt install -y python3-venv python3-pip curl nginx certbot
useradd --system --create-home --shell /usr/sbin/nologin olesia

# 2. Код із GitHub і залежності
mkdir -p /opt/designcheck-api && chown olesia:olesia /opt/designcheck-api
sudo -u olesia git clone https://github.com/olesiabokhonokmkisk2026-coder/designcheck-api.git /opt/designcheck-api
cd /opt/designcheck-api
sudo -u olesia python3 -m venv .venv
sudo -u olesia .venv/bin/pip install --no-cache-dir -r requirements.txt

# 3. Налаштування, база, перший адмін-ключ
sudo -u olesia cp .env.example .env && chmod 600 .env && nano .env
sudo -u olesia .venv/bin/python manage.py init-db
sudo -u olesia .venv/bin/python manage.py create-key --name "Олеся (адмін)" --role admin

# 4. Служба systemd
cp deploy/systemd/designcheck-api.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now designcheck-api

# 5. Сертифікат Let's Encrypt для обох імен (Certbot standalone)
certbot certonly --standalone --cert-name olesia-bokhonok.politechlinux.webuniverseua.com \
  -d olesia-bokhonok.politechlinux.webuniverseua.com -d api.olesia-bokhonok.politechlinux.webuniverseua.com \
  --pre-hook "systemctl stop nginx" --post-hook "systemctl start nginx"

# 6. Nginx (довге доменне ім'я потребує більшої хеш-таблиці імен)
cp deploy/nginx/conf.d/server-names.conf /etc/nginx/conf.d/
cp deploy/nginx/snippets/designcheck-ssl-letsencrypt.conf /etc/nginx/snippets/designcheck-ssl.conf
cp deploy/nginx/snippets/designcheck-ssl-params.conf /etc/nginx/snippets/
cp deploy/nginx/designcheck-api.conf /etc/nginx/sites-available/
ln -sf /etc/nginx/sites-available/designcheck-api.conf /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
```

Оновлення до останнього коміту: `bash /opt/designcheck-api/deploy/deploy.sh`.

## Структура репозиторію

```
app/
  main.py            точка входу, підключення маршрутів і middleware
  config.py          налаштування з .env
  db.py              SQLite: схема і з'єднання
  security.py        перевірка ключа API, ролі
  ratelimit.py       обмеження частоти запитів
  logging_mw.py      логування запитів
  version.py         статична версія + git-хеш
  color_math.py      контраст WCAG, відтінки, гармонії (чисті функції)
  schemas.py         схеми запитів/відповідей (Pydantic)
  routers/           ендпоінти за групами
  external/          зовнішні API: кольори, палітри, шрифти
  audit/             парсер сторінок і правила доступності
frontend/            вебінтерфейс (HTML/CSS/JS)
deploy/              конфіги Nginx, systemd, скрипти деплою і сертифікатів
scripts/             перевірка всіх вимог через curl
tests/               автоматичні тести (pytest)
manage.py            консольна утиліта: ключі, база, демо-дані
```
