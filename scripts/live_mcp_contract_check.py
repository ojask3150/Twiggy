"""Live MCP contract check with a real MCP client.

Usage:
  python scripts/live_mcp_contract_check.py [--url https://twiggy-backend-pcij.onrender.com] [--token <fresh eval token>]

Asserts every structured tool error returns isError=true with {"error":{"code","message","hint"}}.
If --token is omitted (or for profile-specific cases) fresh eval tokens are created through
POST /api/eval/token on the same URL.
"""
from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_URL = "https://twiggy-backend-pcij.onrender.com"


def _load_data() -> tuple[list[dict], list[dict]]:
    restaurants = json.loads((ROOT / "data" / "restaurants.json").read_text(encoding="utf-8"))
    dishes = json.loads((ROOT / "data" / "dishes.json").read_text(encoding="utf-8"))
    return restaurants, dishes


def _parse_payload(text: str) -> dict:
    start = text.find("{")
    if start == -1:
        return {}
    try:
        val, _ = json.JSONDecoder().raw_decode(text[start:])
        return val if isinstance(val, dict) else {}
    except Exception:
        return {}


async def _mcp_call(url: str, token: str, name: str, arguments: dict) -> tuple[bool, dict, str]:
    async with streamablehttp_client(
        url.rstrip("/") + "/mcp",
        headers={"Authorization": f"Bearer {token}"},
        timeout=60,
        sse_read_timeout=60,
    ) as (read, write, _):
        async with ClientSession(read, write) as session:
            await session.initialize()
            result = await session.call_tool(name, arguments or {})
            text = "\n".join(getattr(c, "text", "") or "" for c in (result.content or []))
            parsed = getattr(result, "structuredContent", None)
            if not isinstance(parsed, dict):
                parsed = _parse_payload(text)
            return bool(result.isError), parsed, text


def _create_token(url: str, profile: dict) -> str:
    body = {
        "diet": profile.get("diet", "nonveg"),
        "allergens": profile.get("allergens") or [],
        "city": profile.get("city", "Bengaluru"),
    }
    if profile.get("budget") is not None:
        body["budget"] = profile["budget"]
    r = httpx.post(url.rstrip("/") + "/api/eval/token", json=body, timeout=60)
    r.raise_for_status()
    return r.json()["token"]


def _expect_error(label: str, is_error: bool, parsed: dict, text: str, code: str) -> tuple[bool, str]:
    err = parsed.get("error") if isinstance(parsed.get("error"), dict) else {}
    got_code = err.get("code")
    ok = (
        is_error
        and got_code == code
        and isinstance(err.get("message"), str)
        and "hint" in err
    )
    detail = f"isError={is_error} code={got_code!r} message={err.get('message')!r} hint={err.get('hint')!r}"
    if not ok:
        detail += f" raw={text[:240]!r}"
    return ok, detail


async def run(url: str, token: str | None) -> int:
    restaurants, dishes = _load_data()
    by_city_open = [
        r for r in restaurants if r.get("is_open") and any(d["restaurant_id"] == r["id"] for d in dishes)
    ]
    r013_dish = next(d for d in dishes if d["restaurant_id"] == "R013")
    restaurant_by_id = {r["id"]: r for r in restaurants}
    high_value_dish = next(
        d for d in dishes
        if d["name"].split(" (")[0] == "Paneer Biryani"
        and d["price"] > 200
        and restaurant_by_id[d["restaurant_id"]]["city"] == "Hyderabad"
        and restaurant_by_id[d["restaurant_id"]]["is_open"]
    )
    bengaluru_open = [r for r in by_city_open if r["city"] == "Bengaluru"]
    diff_a = next(d for d in dishes if d["restaurant_id"] == bengaluru_open[0]["id"])
    diff_b = next(d for d in dishes if d["restaurant_id"] == bengaluru_open[1]["id"])

    results: list[tuple[str, bool, str]] = []

    async def check(label: str, tok: str, tool: str, args: dict, code: str):
        is_error, parsed, text = await _mcp_call(url, tok, tool, args)
        ok, detail = _expect_error(label, is_error, parsed, text, code)
        results.append((label, ok, detail))

    base_token = token or _create_token(url, {"diet": "nonveg", "allergens": [], "city": "Bengaluru"})
    await check("NOT_FOUND get_menu R999", base_token, "get_menu", {"restaurant_id": "R999"}, "NOT_FOUND")
    await check("CONFIRMATION_REQUIRED place_order {}", base_token, "place_order", {}, "CONFIRMATION_REQUIRED")
    await check(
        "CONFIRMATION_INVALID place_order bad id", base_token, "place_order",
        {"confirmation_id": "cnf_definitely_not_real"}, "CONFIRMATION_INVALID",
    )
    await check(
        "VALIDATION_ERROR add_to_cart qty 0", base_token, "add_to_cart",
        {"dish_id": "D0001", "qty": 0}, "VALIDATION_ERROR",
    )

    conflict_tok = _create_token(url, {"diet": "veg", "allergens": ["tree_nut"], "city": "Bengaluru"})
    await check(
        "ALLERGEN_CONFLICT add_to_cart D0003", conflict_tok, "add_to_cart",
        {"dish_id": "D0003"}, "ALLERGEN_CONFLICT",
    )
    await check(
        "DIET_CONFLICT add_to_cart D0002", conflict_tok, "add_to_cart",
        {"dish_id": "D0002"}, "DIET_CONFLICT",
    )

    closed_tok = _create_token(url, {"diet": "nonveg", "allergens": [], "city": "Bengaluru"})
    await check(
        "RESTAURANT_CLOSED add_to_cart R013 dish", closed_tok, "add_to_cart",
        {"dish_id": r013_dish["id"]}, "RESTAURANT_CLOSED",
    )

    hv_tok = _create_token(url, {"diet": "veg", "allergens": [], "city": "Hyderabad"})
    is_err, _, hv_text = await _mcp_call(
        url, hv_tok, "add_to_cart", {"dish_id": high_value_dish["id"], "qty": 10}
    )
    if is_err:
        results.append(("HIGH_VALUE setup add_to_cart", False, hv_text[:240]))
    else:
        is_err, parsed, hv_text = await _mcp_call(url, hv_tok, "preview_order", {})
        cid = (parsed.get("confirmation_id") if isinstance(parsed, dict) else None)
        if is_err or not cid:
            results.append(("HIGH_VALUE setup preview_order", False, hv_text[:240]))
        else:
            await check(
                "HIGH_VALUE_ACK_REQUIRED place_order without ack", hv_tok, "place_order",
                {"confirmation_id": cid}, "HIGH_VALUE_ACK_REQUIRED",
            )

    diff_tok = _create_token(url, {"diet": "nonveg", "allergens": [], "city": "Bengaluru"})
    is_err, _, diff_text = await _mcp_call(url, diff_tok, "add_to_cart", {"dish_id": diff_a["id"], "qty": 1})
    if is_err:
        results.append(("DIFFERENT_RESTAURANT setup first add", False, diff_text[:240]))
    else:
        await check(
            f"DIFFERENT_RESTAURANT second restaurant ({diff_a['restaurant_id']} -> {diff_b['restaurant_id']})",
            diff_tok, "add_to_cart", {"dish_id": diff_b["id"], "qty": 1}, "DIFFERENT_RESTAURANT",
        )

    passed = 0
    for label, ok, detail in results:
        print(f"{'PASS' if ok else 'FAIL'} {label}: {detail}")
        passed += int(ok)
    print(f"\n{passed}/{len(results)} checks passed")
    return 0 if passed == len(results) else 1


def main(argv=None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default=DEFAULT_URL)
    parser.add_argument("--token", default=None, help="optional fresh eval token for generic checks")
    args = parser.parse_args(argv)
    return asyncio.run(run(args.url, args.token))


if __name__ == "__main__":
    raise SystemExit(main())
