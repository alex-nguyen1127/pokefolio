"""FastAPI application entry point."""

import asyncio
from contextlib import asynccontextmanager
import os

from fastapi import FastAPI

from app.cards.flight import SingleFlight
from app.cards.gateway import ProviderGateway
from app.core.csrf import CSRFMiddleware
from app.core.rate_limit import AuthRateLimiter, AuthRateLimitMiddleware
from app.db.session import get_session_factory
from app.services.daily_prices import DailyPriceCheck

from app.api.routes.auth import router as auth_router
from app.api.routes.cards import router as cards_router
from app.api.routes.health import router as health_router
from app.api.routes.portfolio import router as portfolio_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Run the daily price check while the app runs, only where it is switched on."""
    check = None
    if os.getenv("POKEFOLIO_DAILY_PRICES") == "true":
        check = DailyPriceCheck(
            lambda: get_session_factory()(), app.state.card_gateway, app.state.card_flights,
            app.state.card_refresh_failures)
        check.start()
    try:
        yield
    finally:
        if check:
            await asyncio.to_thread(check.stop)


app = FastAPI(title="PokéFolio API", lifespan=lifespan)
app.state.auth_rate_limiter = AuthRateLimiter()
app.state.card_gateway = ProviderGateway()
app.state.card_flights = SingleFlight()
# When price refreshes last failed, by (provider, card ID). Lost on restart.
app.state.card_refresh_failures = {}
app.add_middleware(AuthRateLimitMiddleware)
# Starlette's last-added middleware runs first: reject CSRF before admission.
app.add_middleware(CSRFMiddleware)
app.include_router(health_router)
app.include_router(portfolio_router)
app.include_router(auth_router)
app.include_router(cards_router)
