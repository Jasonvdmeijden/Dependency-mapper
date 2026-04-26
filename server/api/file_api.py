from __future__ import annotations
import os
from pathlib import Path

OUTPUT_DIR = Path(__file__).parent.parent.parent / "output"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

ALLOWED_ROOT = Path(os.environ.get("ALLOWED_ROOT", str(OUTPUT_DIR))).resolve()
MAX_UPLOAD_BYTES = int(os.environ.get("MAX_UPLOAD_BYTES", str(10 * 1024 * 1024)))


def safe_path(path_str: str) -> tuple[Path | None, str | None, int]:
    """
    Resolve path_str and verify it lives under ALLOWED_ROOT.
    Returns (resolved_path, None, 0) on success or (None, error_message, status_code) on failure.
    """
    if not path_str:
        return None, "path query param required", 400
    try:
        resolved = Path(path_str).resolve()
    except (ValueError, OSError):
        return None, "invalid path", 400
    if not resolved.is_relative_to(ALLOWED_ROOT):
        return None, "access denied", 403
    return resolved, None, 0


def read_file(path_str: str) -> tuple[str | None, str | None, int]:
    path, err, status = safe_path(path_str)
    if err:
        return None, err, status
    if not path.is_file():
        return None, f"File not found: {path}", 404
    try:
        return path.read_text(encoding="utf-8"), None, 200
    except OSError as e:
        return None, str(e), 500


def write_file(path_str: str, content: str, content_length: int) -> tuple[bool, str | None, int]:
    path, err, status = safe_path(path_str)
    if err:
        return False, err, status
    if not path.is_file():
        return False, f"File not found: {path}", 404
    if content_length > MAX_UPLOAD_BYTES:
        return False, f"Payload exceeds limit of {MAX_UPLOAD_BYTES} bytes", 413
    try:
        path.write_text(content, encoding="utf-8")
        return True, None, 200
    except OSError as e:
        return False, str(e), 500


def stat_file(path_str: str) -> tuple[float | None, str | None, int]:
    path, err, status = safe_path(path_str)
    if err:
        return None, err, status
    if not path.is_file():
        return None, "not found", 404
    return path.stat().st_mtime, None, 200


def latest_output(output_dir: Path) -> tuple[str | None, str | None, str | None, int]:
    """Returns (content, file_path_str, None, 200) or (None, None, error, status)."""
    files = sorted(output_dir.glob("*.json"), key=lambda f: f.stat().st_mtime, reverse=True)
    if not files:
        return None, None, "no output files found", 404
    latest = files[0]
    try:
        return latest.read_text(encoding="utf-8"), str(latest), None, 200
    except OSError as e:
        return None, None, str(e), 500
