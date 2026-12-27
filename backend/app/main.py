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
from app.services.sealed_sync import SealedPriceSync, sealed_gateway

from app.api.routes.auth import router as auth_router
from app.api.routes.cards import router as cards_router
from app.api.routes.health import router as health_router
from app.api.routes.portfolio import router as portfolio_router
from app.api.routes.sealed import router as sealed_router
from app.api.routes.search import router as search_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Run the daily price jobs while the app runs, only where they are switched on."""
    jobs = []
    if os.getenv("POKEFOLIO_DAILY_PRICES") == "true":
        jobs = [
            DailyPriceCheck(
                lambda: get_session_factory()(), app.state.card_gateway, app.state.card_flights,
                app.state.card_refresh_failures),
            SealedPriceSync(lambda: get_session_factory()(), app.state.sealed_gateway),
        ]
        for job in jobs:
            job.start()
    try:
        yield
    finally:
        # Together, so that one slow job does not add to the other's wait.
        await asyncio.gather(*(asyncio.to_thread(job.stop) for job in jobs))


app = FastAPI(title="PokéFolio API", lifespan=lifespan)
app.state.auth_rate_limiter = AuthRateLimiter()
app.state.card_gateway = ProviderGateway()
app.state.card_flights = SingleFlight()
# Its own limits, so trouble with one source never pauses the other.
app.state.sealed_gateway = sealed_gateway()
# When price refreshes last failed, by (provider, card ID). Lost on restart.
app.state.card_refresh_failures = {}
app.add_middleware(AuthRateLimitMiddleware)
# Starlette's last-added middleware runs first: reject CSRF before admission.
app.add_middleware(CSRFMiddleware)
app.include_router(health_router)
app.include_router(portfolio_router)
app.include_router(auth_router)
app.include_router(cards_router)
app.include_router(sealed_router)
app.include_router(search_router)
