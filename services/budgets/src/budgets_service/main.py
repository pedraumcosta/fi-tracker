"""ASGI entry point: `uvicorn budgets_service.main:app`."""

from budgets_service.app import create_app
from budgets_service.config import get_settings

app = create_app(get_settings())
