class AppError(Exception):
    def __init__(self, code: str, message: str, hint: str = "", http_status: int = 400):
        self.code = code
        self.message = message
        self.hint = hint
        self.http_status = http_status
        super().__init__(message)

    def to_dict(self) -> dict:
        return {"code": self.code, "message": self.message, "hint": self.hint}


STATUS = {
    "AUTH_REQUIRED": 401, "AUTH_INVALID": 401, "NOT_FOUND": 404,
    "VALIDATION_ERROR": 422, "ALLERGEN_CONFLICT": 409, "DIET_CONFLICT": 409,
    "RESTAURANT_CLOSED": 409, "DISH_UNAVAILABLE": 409, "DIFFERENT_RESTAURANT": 409,
    "EMPTY_CART": 409, "CONFIRMATION_REQUIRED": 400, "CONFIRMATION_INVALID": 400,
    "CONFIRMATION_EXPIRED": 400, "CONFIRMATION_USED": 409, "CART_CHANGED": 409,
    "HIGH_VALUE_ACK_REQUIRED": 409, "OVER_BUDGET": 409, "CANNOT_CANCEL": 409,
    "RATE_LIMITED": 429, "provider_quota_exhausted": 429,
}


def err(code: str, message: str, hint: str = "") -> AppError:
    return AppError(code, message, hint, STATUS.get(code, 400))
