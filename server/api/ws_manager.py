from __future__ import annotations
import json
import logging
import queue
import threading

log = logging.getLogger("depserver")

_clients: set = set()
_lock = threading.Lock()
_queue: queue.Queue = queue.Queue()


def _drain_loop() -> None:
    """Single daemon thread that drains the broadcast queue."""
    while True:
        payload = _queue.get()
        with _lock:
            dead = set()
            for client in _clients:
                try:
                    client.send(payload)
                except Exception:
                    dead.add(client)
            _clients.difference_update(dead)
        _queue.task_done()


_drain_thread = threading.Thread(target=_drain_loop, daemon=True, name="ws-broadcast")
_drain_thread.start()


def register(ws) -> None:
    with _lock:
        _clients.add(ws)


def unregister(ws) -> None:
    with _lock:
        _clients.discard(ws)


def broadcast(event: dict) -> None:
    _queue.put(json.dumps(event))
