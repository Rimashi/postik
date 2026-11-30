"""One-time administrator bootstrap from a trusted server shell."""

import argparse
from datetime import datetime, timezone
from sqlalchemy import func, select, update
from . import models as m
from .admin import audit
from .database import SessionLocal


def main():
    parser = argparse.ArgumentParser(description="Promote an existing active user to first admin")
    parser.add_argument("username")
    args = parser.parse_args()
    with SessionLocal.begin() as db:
        # Lock users to serialize concurrent bootstrap invocations.
        users = db.scalars(select(m.User).order_by(m.User.id).with_for_update()).all()
        user = next((u for u in users if u.username == args.username.strip().lower()), None)
        if not user or not user.is_active:
            raise SystemExit("Active user not found")
        if user.role == "admin":
            print("Already admin")
            return
        if db.scalar(
            select(func.count(m.User.id)).where(m.User.role == "admin", m.User.is_active.is_(True))
        ):
            raise SystemExit("Active administrator already exists; use the admin panel")
        user.role = "admin"
        db.execute(
            update(m.AuthSession)
            .where(m.AuthSession.user_id == user.id, m.AuthSession.revoked_at.is_(None))
            .values(revoked_at=datetime.now(timezone.utc))
        )
        audit(db, "server-console", "bootstrap", "users", user.id, {"username": user.username})
    print("Administrator assigned")


if __name__ == "__main__":
    main()
