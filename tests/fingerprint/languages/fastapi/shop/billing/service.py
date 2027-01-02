from shop.core.db import fetch_one


class InsufficientFunds(Exception):
    pass


class BillingService:
    def refund(self):  #v2
        return None  #v2

    def debit(self, balance: int, amount: int):
        if amount > balance:
            raise InsufficientFunds(f"Balance {balance} is less than {amount}")

    def transfer(self, balance: int, amount: int):
        self.debit(balance, amount)

    def schedule(self, balance: int, amount: int):
        self.debit(balance, amount)

    def limit(self, phone: str):
        raise RuntimeError(f"Daily limit reached for {phone}")

    def invoice(self, id: str):
        return fetch_one("SELECT total FROM py_invoices WHERE id = CAST(:id AS uuid)", id=id).total

    def average(self, amounts: list[int]):
        return sum(amounts) / len(amounts)

    def deposit(self, amount: int):
        fetch_one("INSERT INTO py_deposits (amount) VALUES (:amount) RETURNING amount", amount=amount)

    def notify(self, id: str):
        attempts = 3
        raise RuntimeError(f"Gave up after {attempts} attempts: mailbox of user {id} is full")

    def receipt(self, values: dict):
        return values["rate"] + 7
