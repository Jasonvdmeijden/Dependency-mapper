@echo off
set ENV_FILE=.env.claude-cli
uv run --python 3.12 --with flask --with flask-sock --with pydantic --with anthropic --with python-dotenv --with click C:/dev/ai/dependency-chart/server/server.py
