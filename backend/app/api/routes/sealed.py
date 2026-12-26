"""Signed-in search of the saved sealed products. Never calls the provider."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Response
from sqlalchemy.orm import Session

from app.api.dependencies import get_current_user
from app.api.routes.cards import NO_NUL
from app.cards.service import normalize_text
from app.db.session import get_session
from app.schemas.sealed import (
    SealedDetailResponse, SealedFiltersResponse, SealedSearchResponse,
)
from app.sealed.types import SEALED_TYPES
from app.services.sealed import (
    UnknownProductError, sealed_detail, sealed_filters, search_sealed,
)


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/sealed", tags=["sealed"],
                   dependencies=[Depends(get_current_user), Depends(_no_store)])


@router.get("", response_model=SealedSearchResponse)
def search(
    session: Annotated[Session, Depends(get_session)],
    q: Annotated[str | None, Query(max_length=100, pattern=NO_NUL)] = None,
    set_id: Annotated[str | None, Query(alias="set", max_length=260, pattern=NO_NUL)] = None,
    kind: Annotated[str | None, Query(alias="type", max_length=20)] = None,
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
):
    if kind and kind not in SEALED_TYPES:
        raise HTTPException(status_code=422, detail=[
            {"type": "value_error", "loc": ["query", "type"], "msg": "Unknown product type"}])
    return search_sealed(
        session, q=normalize_text(q), set_id=set_id or None, type=kind or None, page=page)


# Declared before /{product_id}.
@router.get("/filters", response_model=SealedFiltersResponse)
def filters(session: Annotated[Session, Depends(get_session)]):
    return sealed_filters(session)


@router.get("/{product_id}", response_model=SealedDetailResponse)
def detail(
    product_id: Annotated[str, Path(max_length=50, pattern=NO_NUL)],
    session: Annotated[Session, Depends(get_session)],
):
    try:
        return sealed_detail(session, product_id)
    except UnknownProductError:
        raise HTTPException(status_code=404, detail="Sealed product not found") from None
