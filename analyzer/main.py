from __future__ import annotations
import re
import sys
from pathlib import Path
import click

sys.path.insert(0, str(Path(__file__).parent.parent))

_OUTPUT_DIR = Path(__file__).parent.parent / "output"


def _derive_output_path(entry_files: tuple[Path, ...]) -> Path:
    """Build output/name.json from the entry file basenames."""
    stems = [re.sub(r"[^\w-]", "", p.stem.replace(" ", "-")) for p in entry_files]
    name = "-".join(s for s in stems if s)[:60] or "graph"
    return _OUTPUT_DIR / f"{name}.json"


@click.command()
@click.option(
    "--entry", "-e",
    multiple=True,
    required=True,
    type=click.Path(exists=True, path_type=Path),
    help="Entry file(s) to start traversal from. Can be specified multiple times.",
)
@click.option(
    "--output", "-o",
    default=None,
    type=click.Path(path_type=Path),
    help="Output JSON path. Defaults to output/<entry-stems>.json.",
)
@click.option(
    "--no-ai",
    is_flag=True,
    default=False,
    help="Skip AI tagging and summaries (faster, no API key needed).",
)
def main(entry: tuple[Path, ...], output: Path | None, no_ai: bool) -> None:
    """Analyse a codebase and output a dependency graph JSON."""
    from analyzer.analysis.analyzer import Analyzer

    resolved_output = Path(output) if output else _derive_output_path(entry)

    ai_client = None
    if not no_ai:
        try:
            from ai.client import AIClient
            ai_client = AIClient()
            click.echo("AI tagging enabled.")
        except EnvironmentError as e:
            click.echo(f"Warning: {e}  Running without AI (use --no-ai to silence).")

    analyzer = Analyzer(ai_client=ai_client, use_ai=not no_ai)
    analyzer.run(list(entry), resolved_output)


if __name__ == "__main__":
    main()
