import hashlib
import secrets
import uuid
from datetime import timedelta

from sqlalchemy.orm import Session

from ..errors import err
from ..models import ApiToken, User, utcnow
from .rules import normalize_allergens, normalize_city, normalize_diet

_hashers = {}


def _hash_password(password: str) -> str:
    try:
        from argon2 import PasswordHasher
        h = _hashers.setdefault("argon2", PasswordHasher())
        return h.hash(password)
    except Exception:
        import hashlib as _h
        salt = secrets.token_hex(16)
        return "sha256$" + salt + "$" + _h.sha256((salt + password).encode()).hexdigest()


def _verify_password(password: str, stored: str) -> bool:
    try:
        if stored.startswith("sha256$"):
            _, salt, digest = stored.split("$", 2)
            return hashlib.sha256((salt + password).encode()).hexdigest() == digest
        from argon2 import PasswordHasher
        return _hashers.setdefault("argon2", PasswordHasher()).verify(stored, password)
    except Exception:
        return False


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def issue_token(db: Session, user: User, kind: str = "login") -> str:
    raw = secrets.token_urlsafe(32)
    db.add(ApiToken(user_id=user.id, token_hash=hash_token(raw), kind=kind))
    db.commit()
    return raw


def user_from_token(db: Session, raw: str | None) -> User:
    if not raw:
        raise err("AUTH_REQUIRED", "Authorization bearer token required")
    tok = db.query(ApiToken).filter(ApiToken.token_hash == hash_token(raw)).first()
    if not tok:
        raise err("AUTH_INVALID", "Invalid token")
    if tok.expires_at and tok.expires_at < utcnow():
        raise err("AUTH_INVALID", "Token expired")
    user = db.get(User, tok.user_id)
    if not user:
        raise err("AUTH_INVALID", "Invalid token")
    return user


def signup(db: Session, email: str, password: str, name: str | None = None) -> tuple[User, str]:
    if not isinstance(email, str) or "@" not in email:
        raise err("VALIDATION_ERROR", "valid email required")
    if not isinstance(password, str) or len(password) < 6:
        raise err("VALIDATION_ERROR", "password must be at least 6 characters")
    if db.query(User).filter(User.email == email.lower().strip()).first():
        raise err("VALIDATION_ERROR", "email already registered", "Log in instead")
    user = User(email=email.lower().strip(), password_hash=_hash_password(password), name=name,
                diet="nonveg", allergens=[], city="Bengaluru", address="Bengaluru default address")
    db.add(user)
    db.commit()
    return user, issue_token(db, user, "login")


def login(db: Session, email: str, password: str) -> str:
    user = db.query(User).filter(User.email == (email or "").lower().strip()).first()
    if not user or not user.password_hash or not _verify_password(password or "", user.password_hash):
        raise err("AUTH_INVALID", "Invalid email or password")
    return issue_token(db, user, "login")


def create_eval_user(db: Session, body: dict) -> str:
    if not isinstance(body, dict):
        raise err("VALIDATION_ERROR", "JSON body required")
    diet = normalize_diet(body.get("diet"))
    allergens = normalize_allergens(body.get("allergens", []))
    city, _, _ = normalize_city(body.get("city"))
    budget = body.get("budget")
    if budget is not None:
        if isinstance(budget, bool) or not isinstance(budget, (int, float)) or budget <= 0:
            raise err("VALIDATION_ERROR", "budget must be a positive number")
        budget = int(budget)
    user = User(
        email=f"eval-{uuid.uuid4().hex}@eval.twiggy.local",
        diet=diet, allergens=allergens, city=city, default_budget=budget,
        address=f"{city} default address",
    )
    db.add(user)
    db.commit()
    return issue_token(db, user, "eval")


def update_profile(db: Session, user: User, body: dict) -> User:
    if "diet" in body:
        user.diet = normalize_diet(body["diet"])
    if "allergens" in body:
        user.allergens = normalize_allergens(body["allergens"])
    if "city" in body:
        user.city, _, _ = normalize_city(body["city"])
        if not user.address:
            user.address = f"{user.city} default address"
    if "budget" in body:
        b = body["budget"]
        if b is None:
            user.default_budget = None
        elif isinstance(b, bool) or not isinstance(b, (int, float)) or b <= 0:
            raise err("VALIDATION_ERROR", "budget must be positive or null")
        else:
            user.default_budget = int(b)
    if "default_budget" in body:
        b = body["default_budget"]
        if b is None:
            user.default_budget = None
        elif isinstance(b, bool) or not isinstance(b, (int, float)) or b <= 0:
            raise err("VALIDATION_ERROR", "default_budget must be positive or null")
        else:
            user.default_budget = int(b)
    if "address" in body and isinstance(body["address"], str) and body["address"].strip():
        user.address = body["address"].strip()
    if "name" in body and isinstance(body["name"], str):
        user.name = body["name"]
    for k in ("lat", "lng"):
        if k in body:
            v = body[k]
            if v is None:
                setattr(user, k, None)
            elif isinstance(v, bool) or not isinstance(v, (int, float)):
                raise err("VALIDATION_ERROR", f"{k} must be a number")
            else:
                setattr(user, k, float(v))
    if not user.address:
        user.address = f"{user.city} default address"
    db.commit()
    return user
