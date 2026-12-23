"""LangGraph checkpointers: in-memory for tests, pooled Neon Postgres for production."""
from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager

logger = logging.getLogger("twiggy.agent.checkpoint")

PG_POOL_MIN_SIZE = int(os.environ.get("AGENT_PG_POOL_MIN", "1"))
PG_POOL_MAX_SIZE = int(os.environ.get("AGENT_PG_POOL_MAX", "5"))
PG_POOL_TIMEOUT = float(os.environ.get("AGENT_PG_POOL_TIMEOUT", "15"))
PG_POOL_MAX_IDLE = float(os.environ.get("AGENT_PG_POOL_MAX_IDLE", "120"))
PG_POOL_MAX_LIFETIME = float(os.environ.get("AGENT_PG_POOL_MAX_LIFETIME", "600"))


def make_memory_checkpointer():
    from langgraph.checkpoint.memory import InMemorySaver

    return InMemorySaver()


def normalize_postgres_url(database_url: str) -> str:
    # SQLAlchemy URLs use postgresql+psycopg://; libpq/psycopg accepts postgresql://.
    if database_url.startswith("postgres://"):
        database_url = "postgresql://" + database_url[len("postgres://"):]
    return database_url.replace("postgresql+psycopg://", "postgresql://", 1)


def make_postgres_pool(database_url: str):
    from psycopg.rows import dict_row
    from psycopg_pool import AsyncConnectionPool

    return AsyncConnectionPool(
        conninfo=normalize_postgres_url(database_url),
        min_size=PG_POOL_MIN_SIZE,
        max_size=PG_POOL_MAX_SIZE,
        open=False,
        kwargs={
            "autocommit": True,
            "row_factory": dict_row,
            # pgbouncer/Neon pooled endpoint: prepared statements are not safe.
            "prepare_threshold": None,
        },
        check=AsyncConnectionPool.check_connection,
        timeout=PG_POOL_TIMEOUT,
        max_idle=PG_POOL_MAX_IDLE,
        max_lifetime=PG_POOL_MAX_LIFETIME,
    )


@asynccontextmanager
async def postgres_checkpointer_async(database_url: str):
    from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver

    pool = make_postgres_pool(database_url)
    try:
        await pool.open(wait=True, timeout=PG_POOL_TIMEOUT)
        saver = AsyncPostgresSaver(pool)
        await saver.setup()
        logger.info(
            "postgres checkpointer setup complete pool_min=%s pool_max=%s",
            PG_POOL_MIN_SIZE, PG_POOL_MAX_SIZE,
        )
        yield saver
    finally:
        await pool.close()
