import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = Path(os.environ.get("TWIGGY_DATA_DIR", ROOT / "data"))
DATABASE_URL = os.environ.get("DATABASE_URL", f"sqlite:///{ROOT / 'twiggy.db'}")
SIM_SPEED = float(os.environ.get("SIM_SPEED", "1"))
CONFIRMATION_TTL_MINUTES = 10
MAX_QTY = 50
HIGH_VALUE_LIMIT = 2000
