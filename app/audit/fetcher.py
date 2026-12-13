"""Безпечне завантаження чужої сторінки для аудиту.

Сервер сам ходить за адресою, яку дав користувач. Без обмежень це небезпечно
(атака SSRF — Server-Side Request Forgery): зловмисник міг би попросити
адресу http://127.0.0.1:8000/admin/... або внутрішню мережу хостингу
і використати наш сервер як «проксі» всередину. Тому:

  * дозволені лише схеми http і https та стандартні порти 80/443;
  * ім'я хоста перетворюється на IP, і якщо хоч одна адреса приватна,
    локальна, службова чи мультикаст — запит відхиляється;
  * переадресації (3xx) обробляються вручну, і КОЖНА нова адреса
    перевіряється так само (не більше AUDIT_MAX_REDIRECTS);
  * тайм-аут AUDIT_TIMEOUT секунд і не більше AUDIT_MAX_BYTES байтів;
  * приймається лише HTML (Content-Type: text/html).
"""

import asyncio
import ipaddress
import socket
from urllib.parse import urljoin, urlsplit

import httpx

from ..config import settings


class FetchError(Exception):
    """Сторінку не вдалося безпечно завантажити. status — HTTP-код для клієнта."""

    def __init__(self, message: str, status: int = 422):
        super().__init__(message)
        self.status = status


def _check_ip(ip_str: str) -> None:
    ip = ipaddress.ip_address(ip_str)
    if (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved
            or ip.is_multicast or ip.is_unspecified):
        raise FetchError("Адреса веде у внутрішню або службову мережу — такі сторінки перевіряти заборонено.", 400)


async def validate_url(url: str) -> str:
    parts = urlsplit(url.strip())
    if parts.scheme not in ("http", "https"):
        raise FetchError("Підтримуються лише адреси http:// та https://.", 400)
    if not parts.hostname:
        raise FetchError("В адресі немає імені сайту.", 400)
    if parts.username or parts.password:
        raise FetchError("Адреси з логіном і паролем не підтримуються.", 400)
    if settings.AUDIT_ALLOW_PRIVATE:   # лише для локальної розробки й тестів
        return parts.geturl()
    if parts.port not in (None, 80, 443):
        raise FetchError("Дозволені лише стандартні порти 80 і 443.", 400)
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(parts.hostname, None, type=socket.SOCK_STREAM)
    except socket.gaierror:
        raise FetchError(f"Сайт «{parts.hostname}» не знайдено (DNS).", 422)
    for info in infos:
        _check_ip(info[4][0])
    return parts.geturl()


async def fetch_html(url: str) -> dict:
    """Повертає {final_url, status, html, bytes}."""
    current = await validate_url(url)
    async with httpx.AsyncClient(
        timeout=settings.AUDIT_TIMEOUT,
        follow_redirects=False,
        headers={"User-Agent": settings.USER_AGENT, "Accept": "text/html,application/xhtml+xml"},
    ) as client:
        for _ in range(settings.AUDIT_MAX_REDIRECTS + 1):
            try:
                async with client.stream("GET", current) as resp:
                    if resp.is_redirect:
                        location = resp.headers.get("location")
                        if not location:
                            raise FetchError("Сайт повернув переадресацію без адреси.")
                        current = await validate_url(urljoin(current, location))
                        continue
                    ctype = resp.headers.get("content-type", "")
                    if "html" not in ctype.lower():
                        raise FetchError(f"За адресою не HTML-сторінка (Content-Type: {ctype or 'невідомо'}).")
                    chunks, size = [], 0
                    async for chunk in resp.aiter_bytes():
                        size += len(chunk)
                        if size > settings.AUDIT_MAX_BYTES:
                            raise FetchError("Сторінка завелика для аудиту (понад 2 МБ).", 413)
                        chunks.append(chunk)
                    raw = b"".join(chunks)
                    encoding = resp.encoding or "utf-8"
                    return {
                        "final_url": str(resp.url),
                        "status": resp.status_code,
                        "html": raw.decode(encoding, errors="replace"),
                        "bytes": size,
                    }
            except httpx.TimeoutException:
                raise FetchError(f"Сайт не відповів за {settings.AUDIT_TIMEOUT:.0f} с.", 504)
            except httpx.HTTPError as exc:
                raise FetchError(f"Не вдалося з'єднатися із сайтом: {exc.__class__.__name__}.", 502)
    raise FetchError("Забагато переадресацій.")
