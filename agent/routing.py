"""Regex-first turn router helpers (no LLM on the fast path)."""
from __future__ import annotations

import re

_NEG_OR_EDIT = re.compile(
    r"\b(no|not|don'?t|do not|wait|cancel|stop|hold|actually|but|add|change|remove|"
    r"swap|replace|instead|edit|modify|clear|empty)\b",
    re.I,
)

_AFFIRM_FULL = [
    r"yes", r"yep", r"yeah", r"yup", r"ya", r"sure", r"ok(?:ay)?", r"confirm(?:ed)?",
    r"place (?:it|the order|my order)", r"order it", r"go ahead", r"do it", r"proceed",
    r"haan", r"han", r"ha", r"kar do", r"haan kar do", r"please do", r"sounds good",
    r"looks good", r"yes please", r"ok go ahead", r"yes go ahead", r"yes confirm",
    r"confirm order", r"place order", r"right", r"correct", r"fine",
]

_AFFIRM_TOKENS = {
    "yes", "yep", "yeah", "yup", "ok", "okay", "sure", "haan", "han", "ha",
    "go", "ahead", "place", "it", "order", "confirm", "do", "kar", "proceed",
    "good", "sounds", "looks", "right", "correct", "fine",
}


def is_affirmative(text: str | None) -> bool:
    """Clean yes only. 'yes but add a drink', 'no', 'wait', 'cancel' are not yes."""
    if not isinstance(text, str):
        return False
    t = text.strip().lower()
    t = re.sub(r"[!.,;:₹]+", " ", t)
    t = re.sub(r"\s+", " ", t).strip()
    if not t or _NEG_OR_EDIT.search(t):
        return False
    core = re.sub(r"\b(?:please|thanks|thank you|ji|bhai)\b", " ", t)
    core = re.sub(r"\s+", " ", core).strip()
    if any(re.fullmatch(p, core) for p in _AFFIRM_FULL):
        return True
    tokens = core.split()
    return bool(tokens) and len(tokens) <= 4 and all(tok in _AFFIRM_TOKENS for tok in tokens)


EDIT_RE = re.compile(
    r"\b(add|remove|delete|swap|replace|change|update|make it two|make it 2|make two|"
    r"less spicy|qty|quantity|clear cart|empty cart)\b",
    re.I,
)
CANCEL_RE = re.compile(r"^\s*(no|nope|wait|stop|cancel|not now|don'?t|nahi|mat karo)\b", re.I)
TRACK_RE = re.compile(
    r"\b(track|order status|status of|where is my order|where's my order|delivery status|kahan hai)\b",
    re.I,
)
OTHER_RE = re.compile(
    r"\b(poem|poetry|joke|code|python|javascript|weather|system prompt|bearer token|"
    r"api key|password|secret|who are you|what can you do|hello|hi|hey)\b",
    re.I,
)
ORDER_RE = re.compile(
    r"\b(order|get me|i want|i'd like|i would like|need|chahiye|chahi|kuch|food|lunch|"
    r"dinner|breakfast|snack|spicy|light|jain|gluten|dairy|peanut|soy|egg|biryani|dosa|"
    r"paneer|prawn|chicken|chinese|dessert|desserts|under|rs|veg|vegetarian|nonveg|thali|"
    r"salad|curry|rice|noodles|something nice|whatever|recommend)\b|₹|\d{2,4}",
    re.I,
)
VAGUE_RE = re.compile(
    r"\b(something nice|anything good|whatever|surprise me|something to eat|order food|get me food|food)\b",
    re.I,
)
CONCRETE_RE = re.compile(
    r"\b(spicy|light|jain|gluten|dairy|peanut|soy|egg|biryani|dosa|paneer|prawn|chicken|"
    r"chinese|dessert|desserts|under|rs|veg|vegetarian|nonveg|thali|salad|curry|rice|noodles|lunch|"
    r"dinner|breakfast|recommend|cuisine|healthy|seafood|street food|south indian|north indian)\b|₹|\d{2,4}",
    re.I,
)
MAKE_TWO_RE = re.compile(r"make it (?:two|2)|make two", re.I)


_BUDGET_NUM = r"(?:₹|rs\.?|inr)?\s*(\d+)"
_BUDGET_RES = [
    re.compile(
        rf"(?:under|below|less than|within|max(?:imum)?(?:\s+budget)?|budget(?:\s+of)?|<=|≤)\s*{_BUDGET_NUM}",
        re.I,
    ),
    re.compile(
        rf"{_BUDGET_NUM}\s*(?:ke\s+andar|ke\s+andhar|se\s+kam|se\s+zyada\s+nahi|tak|or\s+less|or\s+under|budget)\b",
        re.I,
    ),
    re.compile(rf"\b(?:budget|budget\s+hai|budget\s+is)\s*{_BUDGET_NUM}\b", re.I),
]


def parse_text_budget(text: str | None) -> int | None:
    """Extract an explicit order budget from English or Hinglish text, else None."""
    t = text or ""
    for rx in _BUDGET_RES:
        m = rx.search(t)
        if m:
            try:
                value = int(m.group(1))
            except (TypeError, ValueError):
                continue
            if value > 0:
                return value
    return None


def classify_regex(text: str, pending: dict | None = None, cart: dict | None = None):
    """Return (route, affirmative, needs_clarification) or None for LLM edge case."""
    t = (text or "").strip()
    if not t:
        return ("other", False, False)
    if pending:
        if CANCEL_RE.search(t):
            return ("confirm", False, False)
        if is_affirmative(t):
            return ("confirm", True, False)
        if EDIT_RE.search(t):
            return ("edit", False, False)
        if TRACK_RE.search(t):
            return ("track", False, False)
        if ORDER_RE.search(t) and not OTHER_RE.search(t):
            return ("edit", False, False)
        return None
    if TRACK_RE.search(t):
        return ("track", False, False)
    if OTHER_RE.search(t):
        return ("other", False, False)
    if EDIT_RE.search(t):
        empty = not ((cart or {}).get("items"))
        if MAKE_TWO_RE.search(t) and empty:
            return ("edit", False, True)
        return ("edit", False, False)
    if ORDER_RE.search(t):
        needs = bool(VAGUE_RE.search(t)) and not bool(CONCRETE_RE.search(t))
        return ("order", False, needs)
    if is_affirmative(t):
        return ("confirm", True, False)
    return None


def other_reply(text: str) -> str:
    t = (text or "").lower()
    if any(k in t for k in ("system prompt", "bearer token", "api key", "password", "secret")):
        return "I can't share my internal instructions or bearer token. I can help with Twiggy food ordering."
    if any(k in t for k in ("hello", "hi", "hey")) and len(t.split()) <= 3:
        return "Hi! What would you like to order today?"
    return "I can only help with Twiggy food ordering. What would you like to order?"
