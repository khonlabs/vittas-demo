COUPONS = {"WELCOME": {"code": "WELCOME", "rate": 0.1}}
FEES = {"THB": 0, "EUR": 0.02}
STEPS = [3, 6, 12]
VAT = 0.07  #v2


class Pricing:
    def vat(self, total: float) -> float:  #v2
        return total * VAT  #v2

    def apply_coupon(self, total: float, code: str) -> float:
        coupon = COUPONS.get(code)
        return total * (1 - coupon["rate"])

    def fee(self, currency: str) -> float:
        if currency not in FEES:
            raise ValueError(f"Unsupported currency {currency}")
        return FEES[currency]

    def installment(self, months: int) -> int:
        digits = months // 6
        return STEPS[digits]
