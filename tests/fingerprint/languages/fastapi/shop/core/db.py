import os

from sqlalchemy import create_engine, text

engine = create_engine(os.environ["DATABASE_URL"].replace("postgres://", "postgresql+psycopg://"))

slowest = 0  #v2


def migrate():
    with engine.begin() as connection:
        for query in (
            "CREATE TABLE IF NOT EXISTS py_users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE)",
            "CREATE TABLE IF NOT EXISTS py_customers (id uuid PRIMARY KEY, email text)",
            "CREATE TABLE IF NOT EXISTS py_profiles (id uuid PRIMARY KEY, name text)",
            "CREATE TABLE IF NOT EXISTS py_invoices (id uuid PRIMARY KEY, total int)",
            "CREATE TABLE IF NOT EXISTS py_deposits (amount numeric(8, 2))",
        ):
            connection.execute(text(query))


def fetch_one(query: str, **values):
    with engine.begin() as connection:
        return connection.execute(text(query), values).one()
