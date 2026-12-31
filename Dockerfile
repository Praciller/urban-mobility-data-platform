FROM ghcr.io/astral-sh/uv:0.13.6@sha256:af22a52f5eafef3d78e551599d405c02df61919d18028f0cea8eda93bc9986d0 AS uv-bin
FROM python:3.12-slim

RUN --mount=from=uv-bin,source=/uv,target=/usr/local/bin/uv \
    echo 'pip==26.3.1 --hash=sha256:5a08f47025d7d2502ca1434017098ba9ad26ab253cbfde8065aa4accc0d22afb' \
    | uv pip install --system --no-cache --only-binary :all: --require-hashes -r -

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_LINK_MODE=copy \
    DATA_DIR=/data \
    DUCKDB_PATH=/data/processed/urban_mobility.duckdb \
    API_HOST=0.0.0.0 \
    API_PORT=8000

WORKDIR /app

COPY pyproject.toml uv.lock README.md ./
COPY src ./src
COPY apps/api ./apps/api

RUN --mount=from=uv-bin,source=/uv,target=/usr/local/bin/uv \
    uv sync --locked --no-dev --no-editable

ENV PATH="/app/.venv/bin:${PATH}"

RUN useradd --create-home --uid 10001 appuser \
    && mkdir -p /data \
    && chown -R appuser:appuser /app /data

USER appuser
VOLUME ["/data"]
EXPOSE 8000

CMD ["uvicorn", "apps.api.app.main:app", "--host", "0.0.0.0", "--port", "8000"]
