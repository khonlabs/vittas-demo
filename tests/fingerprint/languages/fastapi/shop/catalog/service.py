import os
from datetime import date
from zoneinfo import ZoneInfo

from shop.core.http import get_json

RATES = {"standard": 900}


class Room:
    price = 900


class Guest:
    level = 1


ROOMS = {"room_1": Room()}
GUESTS = {"gst_1": Guest()}


class CatalogService:
    def warehouses(self):  #v2
        return ["Bangkok"]  #v2

    def stock(self, status: str):
        return get_json(f"{os.environ['UPSTREAM_URL']}/{status}")

    def recommend(self):
        return get_json(f"{os.environ['CLOSED_URL']}/recommendations")

    def partner(self):
        return get_json(os.environ["SLOW_URL"])

    def image(self, name: str):
        with open(f"images/{name}", "rb") as file:
            return file.read()

    def page(self, page: str):
        return int(page)

    def breadcrumb(self, category: dict):
        parent = category.get("parent")
        return f"{self.breadcrumb(parent)} > {category['name']}" if parent else category["name"]

    def rate(self, room: str):
        return RATES[room]

    def compare(self, room: str):
        return self.rate(room) - 100

    def move(self, room_id: str | None, guest_id: str | None):
        room = ROOMS.get("room_1" if room_id else "")
        guest = GUESTS.get("gst_1" if guest_id else "")
        discount = 5 * guest.level
        return room.price - discount

    def export_csv(self):
        raise NotImplementedError

    def export_pdf(self):
        raise NotImplementedError

    def time(self, zone: str):
        return ZoneInfo(zone).key

    def expiry(self, text: str):
        return date.fromisoformat(text)
