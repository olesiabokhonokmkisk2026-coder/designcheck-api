#!/usr/bin/env python3
"""Консольна утиліта адміністратора.

Приклади:
  python manage.py init-db
  python manage.py create-key --name "Олеся (адмін)" --role admin
  python manage.py create-key --name "Вебсайт" --rate-limit 120
  python manage.py list-keys
  python manage.py revoke-key 3

Перший адмін-ключ створюється саме тут (на сервері), бо через API
ключ можна створити лише маючи інший адмін-ключ.
"""

import argparse
import sys

from app.db import get_db, init_db, now_iso
from app.security import generate_key, hash_key


def cmd_init_db(_args):
    init_db()
    print("База даних готова.")


def cmd_create_key(args):
    init_db()
    raw, prefix = generate_key()
    with get_db() as db:
        cur = db.execute(
            "INSERT INTO api_keys (name, key_prefix, key_hash, role, rate_limit, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (args.name, prefix, hash_key(raw), args.role, args.rate_limit, now_iso()),
        )
    print(f"Створено ключ id={cur.lastrowid}, роль={args.role}, назва={args.name!r}")
    print(f"\n    {raw}\n")
    print("Збережіть його зараз — у базі зберігається лише хеш, повторно показати ключ неможливо.")


def cmd_list_keys(_args):
    init_db()
    with get_db() as db:
        rows = db.execute(
            "SELECT id, name, key_prefix, role, rate_limit, is_active, last_used_at FROM api_keys ORDER BY id"
        ).fetchall()
    if not rows:
        print("Ключів ще немає.")
        return
    print(f"{'id':>3}  {'префікс':<11} {'роль':<6} {'ліміт':>6} {'активний':<9} {'останнє використання':<26} назва")
    for r in rows:
        print(f"{r['id']:>3}  {r['key_prefix']:<11} {r['role']:<6} {str(r['rate_limit'] or '-'):>6} "
              f"{'так' if r['is_active'] else 'ні':<9} {str(r['last_used_at'] or '-'):<26} {r['name']}")


def cmd_revoke_key(args):
    with get_db() as db:
        cur = db.execute("UPDATE api_keys SET is_active = 0 WHERE id = ?", (args.id,))
    print("Ключ відкликано." if cur.rowcount else "Ключ не знайдено.")


def main():
    parser = argparse.ArgumentParser(description="Адміністрування DesignCheck API")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("init-db", help="створити таблиці").set_defaults(func=cmd_init_db)

    p = sub.add_parser("create-key", help="створити ключ API")
    p.add_argument("--name", required=True)
    p.add_argument("--role", choices=["user", "admin"], default="user")
    p.add_argument("--rate-limit", type=int, default=None, help="запитів за хвилину")
    p.set_defaults(func=cmd_create_key)

    sub.add_parser("list-keys", help="список ключів").set_defaults(func=cmd_list_keys)

    p = sub.add_parser("revoke-key", help="відкликати ключ")
    p.add_argument("id", type=int)
    p.set_defaults(func=cmd_revoke_key)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    sys.exit(main())
