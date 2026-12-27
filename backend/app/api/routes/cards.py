"""Signed-in card search and details."""

import os
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response
from sqlalchemy.orm import Session

from app.api.dependencies import get_current_user
from app.cards.registry import configured_provider
from app.cards.service import (
    CardNotFoundError, CardService, CardsUnavailableError, UnknownSetError, normalize_text,
)
from app.cards.types import CARD_TYPES, POKEMON_TYPES, ProviderConfigurationError
from app.core.config import card_setting
from app.db.session import get_session
from app.models import User
from app.schemas.card import (
    CardDetailResponse, CardFiltersResponse, CardSearchResponse, CardSetsResponse,
)

router = APIRouter(prefix="/cards", tags=["cards"])
NO_NUL = r"^[^\x00]*$"  # PostgreSQL text cannot hold NUL.


def get_card_service(
    request: Request,
    response: Response,
    user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
) -> CardService:
    """Authenticate first, then release the authentication read transaction."""
    session.close()
    response.headers["Cache-Control"] = "no-store"
    gateway = request.app.state.card_gateway
    try:
        gateway.calls_per_minute = card_setting("CARD_API_CALLS_PER_MINUTE", 60, 600)
        page_size = card_setting("CARD_API_PAGE_SIZE", 24, 100)
        key, provider = configured_provider(gateway)
    except (ProviderConfigurationError, ValueError):
        raise HTTPException(status_code=503, detail="Card provider is not configured") from None
    return CardService(session, key, provider, request.app.state.card_flights, page_size)


Service = Annotated[CardService, Depends(get_card_service)]
UNAVAILABLE = HTTPException(status_code=503, detail="Card data is unavailable")


def _invalid(field: str, message: str) -> HTTPException:
    return HTTPException(status_code=422, detail=[
        {"type": "value_error", "loc": ["query", field], "msg": message}])


@router.get("", response_model=CardSearchResponse, response_model_exclude_unset=True)
def search_cards(
    service: Service,
    q: Annotated[str | None, Query(max_length=100)] = None,
    set_id: Annotated[str | None, Query(alias="set", max_length=50, pattern=NO_NUL)] = None,
    rarity: Annotated[str | None, Query(max_length=100, pattern=NO_NUL)] = None,
    category: Annotated[str | None, Query(max_length=20)] = None,
    pokemon_type: Annotated[str | None, Query(alias="type", max_length=20)] = None,
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
):
    text = normalize_text(q)
    if category and category not in CARD_TYPES:
        raise _invalid("category", "Unknown card type")
    if pokemon_type and pokemon_type not in POKEMON_TYPES:
        raise _invalid("type", "Unknown Pokémon type")
    if len(text or "") < 2 and not any((set_id, rarity, category, pokemon_type)):
        raise _invalid("q", "Enter at least 2 characters or choose a filter")
    try:
        return service.search(
            text=text, set_id=set_id or None, rarity=rarity or None,
            card_type=category or None, pokemon_type=pokemon_type or None, page=page)
    except UnknownSetError:
        raise _invalid("set", "Unknown set") from None
    except CardsUnavailableError:
        raise UNAVAILABLE from None


# The fixed paths must be declared before /{card_id}.
@router.get("/sets", response_model=CardSetsResponse)
def card_sets(service: Service):
    try:
        return service.sets()
    except CardsUnavailableError:
        raise UNAVAILABLE from None


@router.get("/filters", response_model=CardFiltersResponse)
def card_filters(service: Service):
    try:
        return service.filters()
    except CardsUnavailableError:
        raise UNAVAILABLE from None


@router.get("/{card_id}", response_model=CardDetailResponse)
def card_detail(service: Service, card_id: Annotated[str, Path(max_length=50, pattern=NO_NUL)]):
    try:
        return service.card(card_id)
    except CardNotFoundError:
        raise HTTPException(status_code=404, detail="Card not found") from None
