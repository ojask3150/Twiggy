import asyncio
import json
import time
from collections import defaultdict, deque

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy.orm import Session

from ..db import get_db
from ..errors import AppError, err
from ..models import User
from ..services import auth as auth_svc
from ..services import cart as cart_svc
from ..services import catalog as catalog_svc
from ..services import orders as orders_svc
from ..services.rules import ALLERGENS, DIETS

router = APIRouter()
_rate = defaultdict(lambda: deque())
_RATE_LIMIT = 300
_RATE_WINDOW = 60.0


def _client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    return (fwd.split(",")[0].strip() if fwd else (request.client.host if request.client else "unknown"))


def rate_limit(request: Request):
    now = time.time()
    q = _rate[_client_ip(request)]
    while q and now - q[0] > _RATE_WINDOW:
        q.popleft()
    if len(q) >= _RATE_LIMIT:
        raise err("RATE_LIMITED", "Too many requests", "Retry shortly")
    q.append(now)


async def read_json(request: Request):
    try:
        return await request.json()
    except Exception:
        raise err("VALIDATION_ERROR", "Invalid JSON body", "Send a valid JSON object")


def bearer(request: Request) -> str | None:
    h = request.headers.get("authorization")
    if not h:
        raise err("AUTH_REQUIRED", "Authorization header required")
    parts = h.split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
        raise err("AUTH_INVALID", "Use Authorization: Bearer <token>")
    return parts[1].strip()


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    token = bearer(request)
    return auth_svc.user_from_token(db, token)


def user_out(u: User) -> dict:
    return {"id": u.id, "email": u.email, "name": u.name, "diet": u.diet,
            "allergens": list(u.allergens or []), "city": u.city, "budget": u.default_budget,
            "address": u.address, "lat": u.lat, "lng": u.lng}


@router.get("/healthz")
@router.head("/healthz")
@router.get("/health")
@router.head("/health")
def healthz():
    # Liveness only: must not touch the DB so keep-warm pingers don't wake Neon.
    return {"status": "ok"}


@router.get("/readyz")
@router.head("/readyz")
def readyz(db: Session = Depends(get_db)):
    try:
        db.execute(__import__("sqlalchemy").text("SELECT 1"))
        return {"status": "ok", "db": "ok"}
    except Exception as e:  # pragma: no cover
        return JSONResponse({"status": "degraded", "db": str(e)}, status_code=503)


@router.post("/api/auth/signup")
async def signup(request: Request, db: Session = Depends(get_db)):
    body = await read_json(request)
    user, token = auth_svc.signup(db, body.get("email"), body.get("password"), body.get("name"))
    return {"token": token, "user": user_out(user)}


@router.post("/api/auth/login")
async def login(request: Request, db: Session = Depends(get_db)):
    body = await read_json(request)
    token = auth_svc.login(db, body.get("email"), body.get("password"))
    return {"token": token}


@router.post("/api/eval/token")
async def eval_token(request: Request, db: Session = Depends(get_db)):
    rate_limit(request)
    body = await read_json(request)
    token = auth_svc.create_eval_user(db, body)
    return {"token": token}


@router.get("/api/profile")
def get_profile(user: User = Depends(current_user)):
    return user_out(user)


@router.put("/api/profile")
async def put_profile(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    body = await read_json(request)
    if not isinstance(body, dict):
        raise err("VALIDATION_ERROR", "JSON object required")
    return user_out(auth_svc.update_profile(db, user, body))


@router.get("/api/restaurants")
def api_restaurants(cuisine: str | None = None, veg: bool | None = None, max_price: float | None = None,
                    min_rating: float | None = None, max_eta: float | None = None, query: str | None = None,
                    city: str | None = None, lat: float | None = None, lng: float | None = None,
                    limit: int = 10, offset: int = 0, open_now: bool | None = None,
                    user: User = Depends(current_user), db: Session = Depends(get_db)):
    return catalog_svc.search_restaurants(db, user, cuisine=cuisine, veg=veg, max_price=max_price,
                                          min_rating=min_rating, max_eta=max_eta, query=query, city=city,
                                          lat=lat, lng=lng, limit=limit, offset=offset, open_now=open_now)


@router.get("/api/restaurants/{restaurant_id}/menu")
def api_menu(restaurant_id: str, max_price: int | None = None, spice_max: int | None = None,
             veg_only: bool | None = None, query: str | None = None,
             user: User = Depends(current_user), db: Session = Depends(get_db)):
    return catalog_svc.get_menu(db, user, restaurant_id, max_price=max_price, spice_max=spice_max,
                                veg_only=veg_only, query=query)


@router.get("/api/cart")
def api_view_cart(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return cart_svc.cart_view(db, user)


@router.post("/api/cart/items")
async def api_add_item(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    body = await read_json(request)
    return cart_svc.add_to_cart(db, user, body.get("dish_id"), body.get("qty", 1))


@router.patch("/api/cart/items/{dish_id}")
async def api_update_item(dish_id: str, request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    body = await read_json(request)
    return cart_svc.update_qty(db, user, dish_id, body.get("qty"))


@router.delete("/api/cart/items/{dish_id}")
def api_remove_item(dish_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return cart_svc.remove_item(db, user, dish_id)


@router.delete("/api/cart")
def api_clear_cart(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return cart_svc.clear_cart(db, user)


@router.post("/api/orders/preview")
async def api_preview(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    try:
        body = await read_json(request)
    except Exception:
        body = {}
    return orders_svc.preview_order(db, user, (body or {}).get("budget_override"))


@router.post("/api/orders")
async def api_place(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    try:
        body = await read_json(request)
    except Exception:
        body = {}
    body = body or {}
    return orders_svc.place_order(db, user, body.get("confirmation_id"),
                                  bool(body.get("acknowledge_high_value", False)),
                                  bool(body.get("acknowledge_over_budget", False)))


@router.get("/api/orders/{order_id}")
def api_track(order_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return orders_svc.track_order(db, user, order_id)


@router.post("/api/orders/{order_id}/cancel")
def api_cancel(order_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return orders_svc.cancel_order(db, user, order_id)


@router.get("/api/orders/{order_id}/events")
async def api_order_events(order_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    orders_svc.track_order(db, user, order_id)

    async def gen():
        for _ in range(60):
            db.expire_all()
            try:
                data = orders_svc.track_order(db, user, order_id)
            except AppError:
                break
            yield f"event: order_update\ndata: {json.dumps(data)}\n\n"
            if data["status"] in ("DELIVERED", "CANCELLED"):
                break
            await asyncio.sleep(1)
    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
