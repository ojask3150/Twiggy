"""LangGraph checkpointers: in-memory for tests, Neon Postgres for production."""
from __future__ import annotations

from contextlib import contextmanager


def make_memory_checkpointer():
    from langgraph.checkpoint.memory import InMemorySaver

    return InMemorySaver()


def normalize_postgres_url(database_url: str) -> str:
    # SQLAlchemy URLs use postgresql+psycopg://; libpq/psycopg accepts postgresql://.
    if database_url.startswith("postgres://"):
        database_url = "postgresql://" + database_url[len("postgres://"):]
    return database_url.replace("postgresql+psycopg://", "postgresql://", 1)


@contextmanager
def postgres_checkpointer(database_url: str):
    from langgraph.checkpoint.postgres import PostgresSaver

    conn_string = normalize_postgres_url(database_url)
    with PostgresSaver.from_conn_string(conn_string) as saver:
        saver.setup()
        yield saver
