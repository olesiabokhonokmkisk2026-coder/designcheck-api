#!/usr/bin/env bash
# Перевірка всіх вимог курсової одним скриптом (зручно для скріншотів у звіт).
#
# Використання (з будь-якого комп'ютера з curl і python3):
#   API=https://api.olesia-bokhonok.politechlinux.webuniverseua.com KEY=sk_... ADMIN_KEY=sk_... bash scripts/check-requirements.sh
# Якщо використовується власний CA, додайте: CURL_OPTS="--cacert ca.crt"
set -uo pipefail

API=${API:-https://api.olesia-bokhonok.politechlinux.webuniverseua.com}
KEY=${KEY:?Вкажіть KEY=ключ користувача}
ADMIN_KEY=${ADMIN_KEY:-}
CURL_OPTS=${CURL_OPTS:-}
HOST=${API#https://}

pass=0; fail=0
check() {  # check "опис" очікуваний_код фактичний_код
  if [ "$2" == "$3" ]; then echo "  [OK]   $1 (код $3)"; pass=$((pass+1));
  else echo "  [FAIL] $1: очікувався $2, отримано $3"; fail=$((fail+1)); fi
}
code() { curl -s -o /dev/null -w '%{http_code}' $CURL_OPTS "$@"; }
jget() { python3 -c "import sys,json; d=json.load(sys.stdin); print($1)"; }

echo "== 1. HTTPS і Nginx"
check "HTTP перенаправляє на HTTPS" 301 "$(code "http://$HOST/version")"
check "HTTPS відповідає" 200 "$(code "$API/version")"
echo "  Сервер: $(curl -sI $CURL_OPTS "$API/version" | grep -i '^server:' | tr -d '\r')"

echo "== 2. Службові ендпоінти (без ключа)"
for p in / /version /health /endpoints /docs /openapi.json; do
  check "GET $p" 200 "$(code "$API$p")"
done
echo "  /version: $(curl -s $CURL_OPTS "$API/version")"
echo "  Основних ендпоінтів: $(curl -s $CURL_OPTS "$API/endpoints" | jget 'd["main_endpoints"]')"

echo "== 3. Автентифікація ключем"
check "без ключа -> 401" 401 "$(code "$API/projects")"
check "неправильний ключ -> 401" 401 "$(code -H 'X-API-Key: sk_wrong' "$API/projects")"
check "правильний ключ -> 200" 200 "$(code -H "X-API-Key: $KEY" "$API/projects")"

echo "== 4. CRUD (проєкт і колір)"
PID=$(curl -s $CURL_OPTS -H "X-API-Key: $KEY" -H 'Content-Type: application/json' \
  -d '{"name":"Перевірка CRUD","body_font":"Inter"}' "$API/projects" | jget 'd["id"]')
echo "  створено проєкт id=$PID"
CID=$(curl -s $CURL_OPTS -H "X-API-Key: $KEY" -H 'Content-Type: application/json' \
  -d '{"token":"primary","hex":"#2563EB","role":"brand"}' "$API/projects/$PID/colors" | jget 'd["id"]')
curl -s -o /dev/null $CURL_OPTS -H "X-API-Key: $KEY" -H 'Content-Type: application/json' \
  -d '{"token":"background","hex":"#FFFFFF","role":"background"}' "$API/projects/$PID/colors"
check "READ проєкт"   200 "$(code -H "X-API-Key: $KEY" "$API/projects/$PID")"
check "UPDATE проєкт" 200 "$(code -X PATCH -H "X-API-Key: $KEY" -H 'Content-Type: application/json' -d '{"name":"CRUD ok"}' "$API/projects/$PID")"
check "UPDATE колір"  200 "$(code -X PATCH -H "X-API-Key: $KEY" -H 'Content-Type: application/json' -d '{"hex":"#1D4ED8"}' "$API/colors/$CID")"
echo "  матриця контрастів: $(curl -s $CURL_OPTS -H "X-API-Key: $KEY" "$API/projects/$PID/contrast" | jget '"перевірено", d["pairs_checked"], "· проходять AA:", d["pass_aa"]')"
check "DELETE проєкт" 204 "$(code -X DELETE -H "X-API-Key: $KEY" "$API/projects/$PID")"
check "після видалення -> 404" 404 "$(code -H "X-API-Key: $KEY" "$API/projects/$PID")"

echo "== 5. Зовнішні джерела"
echo "  The Color API: $(curl -s $CURL_OPTS -H "X-API-Key: $KEY" "$API/tools/colors/2563EB" | jget 'd["name"], "· джерело:", d["name_source"]')"
echo "  Colormind:     $(curl -s $CURL_OPTS -H "X-API-Key: $KEY" -H 'Content-Type: application/json' -d '{"seed":["#2563EB"]}' "$API/tools/palette" | jget '" ".join(c["hex"] for c in d["colors"]), "· джерело:", d["source"]')"
echo "  Шрифти:        $(curl -s $CURL_OPTS -H "X-API-Key: $KEY" "$API/fonts?limit=3" | jget '", ".join(f["family"] for f in d["items"]), "· джерело:", d["source"]')"
echo "  Аудит (парсер): $(curl -s $CURL_OPTS -H "X-API-Key: $KEY" -H 'Content-Type: application/json' -d '{"url":"https://example.com"}' "$API/audits" | jget '"оцінка", d.get("score"), "· проблем:", d.get("issues_count"), d.get("detail", "")')"
check "SSRF: аудит локальної адреси заборонено" 400 "$(code -H "X-API-Key: $KEY" -H 'Content-Type: application/json' -d '{"url":"http://127.0.0.1/"}' "$API/audits")"

if [ -n "$ADMIN_KEY" ]; then
  echo "== 6. Rate limit (тимчасовий ключ з лімітом 5/хв)"
  TMP=$(curl -s $CURL_OPTS -H "X-API-Key: $ADMIN_KEY" -H 'Content-Type: application/json' \
    -d '{"name":"rate-limit-test","rate_limit":5}' "$API/admin/keys")
  TMP_KEY=$(echo "$TMP" | jget 'd["api_key"]')
  TMP_ID=$(echo "$TMP" | jget 'd["id"]')
  for i in 1 2 3 4 5; do echo -n "  запит $i: "; code -H "X-API-Key: $TMP_KEY" "$API/me"; echo; done
  check "6-й запит -> 429" 429 "$(code -H "X-API-Key: $TMP_KEY" "$API/me")"
  curl -s -o /dev/null $CURL_OPTS -X DELETE -H "X-API-Key: $ADMIN_KEY" "$API/admin/keys/$TMP_ID"

  echo "== 7. Логування (останні 5 записів)"
  curl -s $CURL_OPTS -H "X-API-Key: $ADMIN_KEY" "$API/admin/logs?limit=5" | python3 -c '
import sys, json
for l in json.load(sys.stdin):
    print(" ", l["ts"], (l["key_prefix"] or "-").ljust(22), l["method"].ljust(6), l["path"].ljust(24), l["status_code"])'
fi

echo
echo "Підсумок: успішно $pass, помилок $fail"
