#!/usr/bin/env bash
# Варіант Б для HTTPS: власний центр сертифікації (CA) + сертифікат сервера.
# Потрібен, якщо домен не публічний і Let's Encrypt не може його перевірити.
#
# Запуск на сервері:  sudo bash deploy/make-local-ca.sh
# Потім файл /etc/ssl/designcheck/ca.crt треба імпортувати у браузер
# (або в систему) як довірений кореневий сертифікат.
set -euo pipefail

API_DOMAIN=${API_DOMAIN:-api.olesia-bokhonok.politechlinux.webuniverseua.com}
SITE_DOMAIN=${SITE_DOMAIN:-olesia-bokhonok.politechlinux.webuniverseua.com}
DIR=/etc/ssl/designcheck
mkdir -p "$DIR"
cd "$DIR"

if [ ! -f ca.key ]; then
  echo "==> Створюю кореневий сертифікат CA (дійсний 5 років)"
  openssl genrsa -out ca.key 4096
  openssl req -x509 -new -key ca.key -sha256 -days 1825 -out ca.crt \
    -subj "/C=UA/O=Olesia Bokhonok coursework/CN=Olesia Bokhonok Local CA"
fi

echo "==> Створюю ключ і запит на сертифікат сервера"
openssl genrsa -out server.key 2048
openssl req -new -key server.key -out server.csr -subj "/C=UA/CN=${API_DOMAIN}"

cat > server.ext <<EOF
basicConstraints=CA:FALSE
keyUsage=digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:${API_DOMAIN},DNS:${SITE_DOMAIN}
EOF

echo "==> Підписую сертифікат сервера нашим CA (дійсний 825 днів)"
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
  -out server.crt -days 825 -sha256 -extfile server.ext

chmod 600 ca.key server.key
echo "==> Готово:"
openssl x509 -in server.crt -noout -subject -issuer -dates -ext subjectAltName
echo
echo "Скопіюйте $DIR/ca.crt на свій комп'ютер і додайте у довірені сертифікати."
