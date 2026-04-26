from __future__ import annotations
import os
from pathlib import Path
from dotenv import load_dotenv

_root = Path(__file__).parent.parent
_env_file = os.environ.get("ENV_FILE", ".env")
load_dotenv(_root / _env_file)


def get_provider_config():
    """Build a ProviderConfig from environment variables."""
    from ai.providers import ProviderConfig
    return ProviderConfig(
        ai_provider=os.environ.get("AI_PROVIDER", "claude-cli"),
        ai_model=os.environ.get("AI_MODEL") or None,
        ai_api_key=os.environ.get("AI_API_KEY") or None,
        ollama_base_url=os.environ.get("OLLAMA_BASE_URL", "http://localhost:11434"),
    )
