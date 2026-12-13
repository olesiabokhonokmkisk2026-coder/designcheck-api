"""Обмеження частоти запитів (rate limit) для кожного ключа.

Алгоритм «ковзне вікно» (sliding window log): для кожного ключа
зберігаємо час останніх запитів за 60 секунд. Якщо їх уже стільки,
скільки дозволяє ліміт, новий запит відхиляється з кодом 429.

Дані зберігаються в пам'яті процесу, тому застосунок запускається
з одним воркером Uvicorn (--workers 1). Після перезапуску лічильники
обнуляються — для навчального сервісу це прийнятно.
"""

import threading
import time
from collections import defaultdict, deque


class RateLimiter:
    def __init__(self, window_seconds: int = 60):
        self.window = window_seconds
        self._hits: dict[int, deque] = defaultdict(deque)
        self._lock = threading.Lock()

    def hit(self, key_id: int, limit: int) -> tuple[bool, int, int]:
        """Реєструє запит.

        Повертає (дозволено, скільки_ще_можна, через_скільки_секунд_повторити).
        """
        now = time.monotonic()
        with self._lock:
            q = self._hits[key_id]
            # викидаємо записи, старші за вікно
            while q and q[0] <= now - self.window:
                q.popleft()
            if len(q) >= limit:
                retry_after = int(q[0] + self.window - now) + 1
                return False, 0, retry_after
            q.append(now)
            return True, limit - len(q), 0

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


limiter = RateLimiter()
