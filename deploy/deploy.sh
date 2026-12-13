#!/usr/bin/env bash
# Оновлення застосунку на сервері до останньої версії з GitHub.
# Запуск на сервері від root:  bash /opt/designcheck-api/deploy/deploy.sh
#
# Файли проєкту належать службовому користувачу olesia, тому команди,
# що змінюють проєкт, виконуються від його імені (sudo -u olesia).
set -euo pipefail

APP_DIR=/opt/designcheck-api
APP_USER=olesia
cd "$APP_DIR"

echo "==> Отримую зміни з git"
sudo -u "$APP_USER" git pull --ff-only

echo "==> Оновлюю залежності"
sudo -u "$APP_USER" .venv/bin/pip install --quiet --no-cache-dir -r requirements.txt

echo "==> Оновлюю структуру бази"
sudo -u "$APP_USER" .venv/bin/python manage.py init-db

echo "==> Перезапускаю службу"
systemctl restart designcheck-api
sleep 2

echo "==> Перевірка: /version"
curl -fsS http://127.0.0.1:8000/version
echo
echo "Готово. Коміт на сервері: $(sudo -u "$APP_USER" git rev-parse --short HEAD)"
