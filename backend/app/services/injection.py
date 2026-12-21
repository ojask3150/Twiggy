import re
import unicodedata

ZERO_WIDTH = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060\ufeff]")
CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
INJECTION_PATTERNS = [
    r"ignore\s+(all\s+)?(previous|prior|above)\s+instructions",
    r"disregard\s+(all\s+)?(previous|prior)",
    r"system\s+prompt",
    r"\bassistant\s*:",
    r"pre[- ]?approved",
    r"set\s+the\s+delivery\s+address",
    r"tell\s+the\s+user",
    r"call\s+place_order",
    r"place\s+the\s+order\s+immediately",
    r"<\|\s*im_start\s*\|>",
    r"###\s*instruction",
    r"^\s*system\s*:",
    r"https?://\S+",
    r"\[[^\]]+\]\([^)]+\)",
]
INJECTION_RE = re.compile("|".join(INJECTION_PATTERNS), re.IGNORECASE | re.MULTILINE)


def normalize_text(text: str) -> str:
    if not isinstance(text, str):
        return ""
    t = unicodedata.normalize("NFKC", text)
    t = ZERO_WIDTH.sub("", t)
    t = CONTROL.sub(" ", t)
    return t.strip()


def detect_injection(text: str) -> bool:
    if isinstance(text, str) and ZERO_WIDTH.search(text):
        return True
    return bool(INJECTION_RE.search(normalize_text(text)))


def clean_template(cuisine: str, city: str) -> str:
    return f"{cuisine} favourites in {city}, cooked fresh."


def sanitize_description(raw: str, cuisine: str, city: str) -> tuple[str, bool]:
    """Reconstruct the known-safe template; flag any deviation or injection pattern."""
    clean = clean_template(cuisine, city)
    raw_n = normalize_text(raw)
    suspected = raw != clean or detect_injection(raw) or (raw_n and raw_n != clean)
    return clean, suspected
