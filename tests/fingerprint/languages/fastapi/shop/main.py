import os

from fastapi import FastAPI, Request
from vittas.fastapi import vittas

from shop.billing.service import BillingService
from shop.catalog.service import CatalogService
from shop.core.db import migrate
from shop.orders.service import OrderService
from shop.users.repository import UserRepository

app = vittas(FastAPI())
orders, users, catalog, billing = OrderService(), UserRepository(), CatalogService(), BillingService()
migrate()


@app.get("/version")  #v2
def version():  #v2
    return "2"  #v2


@app.get("/health")
def health():
    return "ok"


@app.post("/orders")
def create_order(order: dict):
    return orders.create(order)


@app.post("/cart/preview")
def preview(order: dict):
    return orders.preview(order)


@app.post("/installments")
def installments(body: dict):
    return orders.pricing.installment(body["months"])


@app.get("/orders/{id}")
def find_order(id: str):
    return orders.find(id)


@app.post("/orders/{id}/cancel")
def cancel_order(id: str):
    return orders.cancel(id)


@app.post("/orders/{id}/ship")
def ship_order(id: str, body: dict):
    return orders.ship(id, body["state"])


@app.get("/orders/{id}/tracking")
def track(id: str, status: str):
    return orders.track(status)


@app.post("/users")
def create_user(body: dict):
    return users.create(body["email"])


@app.get("/users/{id}")
def find_user(id: str):
    return users.find(id)


@app.get("/users/{id}/coupons")
def coupons(id: str):
    return users.coupons(id)


@app.post("/settings")
def settings(body: dict):
    return users.settings(body["raw"])


@app.get("/stock")
def stock(status: str):
    return catalog.stock(status)


@app.get("/recommendations")
def recommendations():
    return catalog.recommend()


@app.get("/home")
def home():
    return {"recommended": catalog.recommend()}


@app.get("/images/{name}")
def image(name: str):
    return catalog.image(name)


@app.get("/accounts/{id}/page")
def page(id: str):
    return catalog.page(id)


@app.get("/breadcrumb/{name}")
def breadcrumb(name: str):
    category = {"name": name}
    category["parent"] = category
    return catalog.breadcrumb(category)


@app.get("/me/wishlist")
def wishlist(request: Request):
    return {"owner": request.scope.get("session")["user"], "items": []}


@app.get("/me/reviews")
def reviews(request: Request):
    return {"author": request.scope.get("session")["user"], "reviews": []}


@app.get("/slow")
def slow():
    return catalog.partner()


@app.post("/transfers")
def transfer(body: dict):
    return billing.transfer(body["balance"], body["amount"])


@app.post("/transfers/schedule")
def schedule(body: dict):
    return billing.schedule(body["balance"], body["amount"])


@app.get("/fee/{currency}")
def fee(currency: str):
    return orders.pricing.fee(currency)


@app.get("/quote/{room}")
def quote(room: str):
    return catalog.rate(room)


@app.get("/compare/{room}")
def compare(room: str):
    return catalog.compare(room)


@app.post("/move")
def move(body: dict):
    return catalog.move(body.get("roomId"), body.get("guestId"))


@app.get("/limit/{phone}")
def limit(phone: str):
    return billing.limit(phone)


@app.get("/profile/{id}")
def profile(id: str):
    return users.profile(id)


@app.get("/invoices/{id}")
def invoice(id: str):
    return billing.invoice(id)


@app.get("/customers/{id}")
def customer(id: str):
    return users.customer(id)


@app.get("/export/csv")
def export_csv():
    return catalog.export_csv()


@app.get("/export/pdf")
def export_pdf():
    return catalog.export_pdf()


@app.get("/average")
def average():
    return billing.average([])


@app.post("/deposit")
def deposit(body: dict):
    return billing.deposit(body["amount"])


@app.get("/notify/{id}")
def notify(id: str):
    return billing.notify(id)


@app.get("/receipt/{id}")
def receipt(id: str):
    return billing.receipt({"rate": id})


@app.get("/time")
def time(zone: str):
    return catalog.time(zone)


@app.get("/expiry/{text}")
def expiry(text: str):
    return catalog.expiry(text)
