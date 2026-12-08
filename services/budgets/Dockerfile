#
# Budgets service image. Two stages: uv resolves the locked dependencies
# into a virtualenv, and the runtime image carries only that virtualenv.
# The service holds no local state (Postgres only), so the container is
# disposable. Build context: services/budgets.

FROM python:3.12-slim-bookworm AS build
COPY --from=ghcr.io/astral-sh/uv:0.12.21 /uv /bin/uv
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never
WORKDIR /app
# Dependencies first, so a source change does not reinstall them.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY src ./src
RUN uv sync --frozen --no-dev --no-editable

FROM python:3.12-slim-bookworm
WORKDIR /app
# The same switch as the Node app: production refuses to boot without the
# shared secret, an email provider and a database URL.
ENV NODE_ENV=production \
    PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1
COPY --from=build /app/.venv /app/.venv
USER nobody
EXPOSE 8787
# Liveness only; readiness (/health/ready) is for the orchestrator.
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8787/health', timeout=2).status == 200 else 1)"
# The service writes its own structured request log (one line per request,
# with the request id), so uvicorn's access log is off.
CMD ["uvicorn", "budgets_service.main:app", "--host", "0.0.0.0", "--port", "8787", "--no-access-log"]
