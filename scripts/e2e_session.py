"""Invalidate only synthetic sessions in the runner-owned disposable database."""
import json
import os
from pathlib import Path
import sqlite3
import sys


def main():
    directory = Path(os.environ["POKEFOLIO_E2E_RUN_DIR"]).resolve()
    database = Path(os.environ["POKEFOLIO_PROXY_TEST_DATABASE"]).resolve()
    if (not directory.name.startswith("pokefolio-proxy-e2e-") or database != directory / "e2e.sqlite"
            or not database.is_file() or os.environ.get("DATABASE_URL") != ""):
        raise RuntimeError("Isolated session fixture required")
    data = json.load(sys.stdin)
    email = data.get("email", "")
    if not email.startswith("e2e-") or not email.endswith("@example.com"):
        raise RuntimeError("Synthetic account required")
    column = {"expire": "expires_at", "revoke": "revoked_at"}.get(data.get("operation"))
    if column is None:
        raise RuntimeError("Unknown fixture operation")
    with sqlite3.connect(f"file:{database}?mode=rw", uri=True) as connection:
        cursor = connection.execute(f"UPDATE sessions SET {column} = ? WHERE user_id IN (SELECT id FROM users WHERE email = ?)",
                                    ("2000-01-01 00:00:00", email))
        if cursor.rowcount < 1:
            raise RuntimeError("No synthetic sessions to invalidate")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("E2E session fixture failed safely", file=sys.stderr)
        sys.exit(1)
