"""Signed-in search with a chosen sort, over cards and sealed products together."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from sqlalchemy.orm import Session

from app.api.dependencies import get_current_user
from app.api.routes.cards import NO_NUL, UNAVAILABLE, get_card_service
from app.cards.service import CardsUnavailableError, UnknownSetError, normalize_text
from app.cards.types import CARD_TYPES, POKEMON_TYPES
from app.db.session import get_session
from app.models import User
from app.schemas.search import SortedSearchResponse
from app.sealed.types import SEALED_TYPES
from app.services.search import SORTS, sorted_search

router = APIRouter(prefix="/search", tags=["search"])


def _invalid(field: str, message: str) -> HTTPException:
    return HTTPException(status_code=422, detail=[
        {"type": "value_error", "loc": ["query", field], "msg": message}])


@router.get("", response_model=SortedSearchResponse, response_model_exclude_unset=True)
def search(
    request: Request,
    response: Response,
    user: Annotated[User, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
    sort: Annotated[str, Query(max_length=20)],
    kind: Annotated[str, Query(max_length=10)] = "all",
    q: Annotated[str | None, Query(max_length=100, pattern=NO_NUL)] = None,
    set_id: Annotated[str | None, Query(alias="set", max_length=260, pattern=NO_NUL)] = None,
    rarity: Annotated[str | None, Query(max_length=100, pattern=NO_NUL)] = None,
    category: Annotated[str | None, Query(max_length=20)] = None,
    item_type: Annotated[str | None, Query(alias="type", max_length=20)] = None,
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
):
    """``set`` and ``type`` mean what they do for the unsorted search of that ``kind``."""
    text = normalize_text(q)
    response.headers["Cache-Control"] = "no-store"
    if sort not in SORTS:
        raise _invalid("sort", "Unknown sort")
    if kind not in ("all", "card", "sealed"):
        raise _invalid("kind", "Unknown kind")
    sealed = kind == "sealed"
    if item_type and item_type not in (SEALED_TYPES if sealed else POKEMON_TYPES):
        raise _invalid("type", "Unknown product type" if sealed else "Unknown Pokémon type")
    service = None
    if sealed:
        session.close()
    else:
        if set_id and len(set_id) > 50:
            raise _invalid("set", "Unknown set")
        if category and category not in CARD_TYPES:
            raise _invalid("category", "Unknown card type")
        if len(text or "") < 2 and not any((set_id, rarity, category, item_type)):
            raise _invalid("q", "Enter at least 2 characters or choose a filter")
        try:
            service = get_card_service(request, response, user, session)
        except HTTPException:
            if kind == "card":
                raise  # In All the sealed products are still shown.
            session.close()
    try:
        return sorted_search(
            session, service, sort=sort, kind=kind, text=text, set_id=set_id or None,
            rarity=None if sealed else rarity or None,
            card_type=None if sealed else category or None,
            pokemon_type=None if sealed else item_type or None,
            sealed_type=(item_type or None) if sealed else None, page=page)
    except UnknownSetError:
        raise _invalid("set", "Unknown set") from None
    except CardsUnavailableError:
        raise UNAVAILABLE from None
