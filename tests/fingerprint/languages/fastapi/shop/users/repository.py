import json

from shop.core.db import fetch_one


class ProfileError(Exception):
    pass


class UserRepository:
    def normalize(self, email: str) -> str:  #v2
        return email.strip().lower()  #v2

    def create(self, email: str):
        return str(fetch_one("INSERT INTO py_users (email) VALUES (:email) RETURNING id", email=email).id)  #v1
        return str(fetch_one("INSERT INTO py_users (email) VALUES (:email) RETURNING id", email=self.normalize(email)).id)  #v2

    def find(self, id: str):
        return fetch_one("SELECT email FROM py_users WHERE id = CAST(:id AS uuid)", id=id).email

    def coupons(self, id: str):
        return fetch_one("SELECT code FROM py_user_coupons WHERE user_id = :id", id=id).code

    def customer(self, id: str):
        return fetch_one("SELECT email FROM py_customers WHERE id = CAST(:id AS uuid)", id=id).email

    def profile(self, id: str):
        try:
            return fetch_one("SELECT name FROM py_profiles WHERE id = CAST(:id AS uuid)", id=id).name
        except Exception as error:
            raise ProfileError(f"Could not load profile {id}") from error

    def settings(self, raw: str):
        return json.loads(raw)
