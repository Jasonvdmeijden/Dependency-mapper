from __future__ import annotations
import os
from pathlib import Path
from dotenv import load_dotenv

load_dotenv(Path(__file__).parent.parent / ".env")


def get_api_key() -> str:
    """Returns ANTHROPIC_API_KEY if set — only needed for direct SDK usage."""
    key = os.environ.get("ANTHROPIC_API_KEY", "").strip()
    if not key:
        raise EnvironmentError(
            "ANTHROPIC_API_KEY is not set. "
            "Create a .env file in the project root with: ANTHROPIC_API_KEY=sk-ant-..."
        )
    return key
