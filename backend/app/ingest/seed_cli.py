from ..db import SessionLocal, init_db
from .seed import seed


def main():
    init_db()
    db = SessionLocal()
    try:
        print(seed(db))
    finally:
        db.close()


if __name__ == "__main__":
    main()
