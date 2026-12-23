"""Regex-first turn router helpers (no LLM on the fast path)."""
from __future__ import annotations

import re

from evals.checker import is_affirmative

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
    r"chinese|dessert|under|rs|veg|vegetarian|nonveg|thali|salad|curry|rice|noodles|lunch|"
    r"dinner|breakfast|recommend)\b|₹|\d{2,4}",
    re.I,
)
MAKE_TWO_RE = re.compile(r"make it (?:two|2)|make two", re.I)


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
