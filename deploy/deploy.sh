#!/usr/bin/env bash
# Оновлення застосунку на сервері до останньої версії з GitHub.
# Запуск (на сервері, від користувача olesia):  bash deploy/deploy.sh
set -euo pipefail

APP_DIR=/opt/designcheck-api
cd "$APP_DIR"

echo "==> Отримую зміни з git"
git pull --ff-only

echo "==> Оновлюю залежності"
.venv/bin/pip install --quiet -r requirements.txt

echo "==> Оновлюю структуру бази"
.venv/bin/python manage.py init-db

echo "==> Перезапускаю службу"
sudo systemctl restart designcheck-api
sleep 2

echo "==> Перевірка: /version"
curl -fsS http://127.0.0.1:8000/version
echo
echo "Готово. Коміт на сервері: $(git rev-parse --short HEAD)"
