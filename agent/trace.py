"""Canonical tool-call trace entries (see docs/TRACE_FORMAT.md)."""
from __future__ import annotations

import logging
from dataclasses import dataclass, field

logger = logging.getLogger("twiggy.agent.trace")


def make_trace_entry(
    *,
    turn: int,
    tool: str,
    arguments: dict | None,
    result: dict | None = None,
    error: dict | None = None,
    ok: bool | None = None,
    latency_ms: int = 0,
    call_id: str | None = None,
) -> dict:
    if ok is None:
        ok = error is None
    return {
        "turn": int(turn),
        "tool": tool,
        "arguments": arguments or {},
        "result": result if ok else None,
        "error": None if ok else (error or {"code": "TOOL_ERROR", "message": "tool call failed", "hint": None}),
        "ok": bool(ok),
        "latency_ms": int(latency_ms),
        "call_id": call_id or f"call_{tool}",
    }


@dataclass
class TraceRecorder:
    turn: int
    entries: list[dict] = field(default_factory=list)

    def record(
        self,
        tool: str,
        arguments: dict | None,
        *,
        result: dict | None = None,
        error: dict | None = None,
        ok: bool | None = None,
        latency_ms: int = 0,
        call_id: str | None = None,
    ) -> dict:
        entry = make_trace_entry(
            turn=self.turn,
            tool=tool,
            arguments=arguments,
            result=result,
            error=error,
            ok=ok,
            latency_ms=latency_ms,
            call_id=call_id or f"call_{len(self.entries) + 1}",
        )
        self.entries.append(entry)
        logger.debug("tool_trace %s", entry)
        return entry
