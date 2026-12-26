"""Authenticated, owner-only portfolio API."""

from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response, status
from sqlalchemy.orm import Session

from app.api.dependencies import get_current_user
from app.api.routes.cards import NO_NUL, get_card_service
from app.cards.service import CardService, normalize_text
from app.db.session import get_session
from app.models import User
from app.schemas.analytics import BreakdownResponse, PerformanceResponse
from app.schemas.portfolio import (
    CardHoldingResponse,
    HoldingsResponse,
    PortfolioResponse,
    RefreshPricesResponse,
)
from app.services.analytics import (
    UnknownTimeZoneError,
    get_breakdown,
    get_performance,
    parse_zone,
)
from app.services.portfolio import (
    CardNotHeldError,
    get_card_holding,
    get_portfolio,
    get_user_holdings,
    refresh_prices,
)
from app.schemas.transaction import (
    PortfolioHistoryResponse,
    TransactionCreate,
    TransactionHistoryResponse,
    TransactionResponse,
)
from app.services.transactions import (
    CardNotFoundError,
    InsufficientHoldingsError,
    TransactionNotFoundError,
    UnknownPrintingError,
    UserNotFoundError,
    create_transaction,
    delete_transaction,
    get_user_transactions,
    search_history,
)

router = APIRouter(prefix="/users", tags=["portfolio"])


def get_portfolio_owner(
    user_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
) -> User:
    """Authorize the path identity before any portfolio service is called."""
    if user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Forbidden")
    return current_user


@router.get("/{user_id}/holdings", response_model=HoldingsResponse)
def user_holdings(
    user_id: UUID,
    current_user: Annotated[User, Depends(get_portfolio_owner)],
    session: Annotated[Session, Depends(get_session)],
) -> HoldingsResponse:
    return HoldingsResponse(holdings=get_user_holdings(session, current_user.id))


@router.post(
    "/{user_id}/transactions",
    response_model=TransactionResponse,
    status_code=status.HTTP_201_CREATED,
)
def record_transaction(
    user_id: UUID,
    data: TransactionCreate,
    current_user: Annotated[User, Depends(get_portfolio_owner)],
    # Authentication starts a read transaction. The write service needs a fresh
    # session so it can own its transaction and retain its user-row lock protocol.
    session: Annotated[Session, Depends(get_session, use_cache=False)],
) -> TransactionResponse:
    try:
        saved = create_transaction(session, current_user.id, data)
    except UserNotFoundError:
        raise HTTPException(status_code=404, detail="User not found") from None
    except CardNotFoundError:
        raise HTTPException(status_code=404, detail="Card not found") from None
    except InsufficientHoldingsError:
        raise HTTPException(status_code=409, detail="Insufficient holdings") from None
    except UnknownPrintingError:
        raise HTTPException(status_code=422, detail=[{
            "type": "value_error", "loc": ["body", "printing"],
            "msg": "Unknown printing for this card",
        }]) from None
    return TransactionResponse.model_validate(saved)


@router.get("/{user_id}/transactions", response_model=TransactionHistoryResponse)
def transaction_history(
    user_id: UUID,
    current_user: Annotated[User, Depends(get_portfolio_owner)],
    session: Annotated[Session, Depends(get_session)],
    limit: Annotated[int, Query(gt=0, le=100)] = 20,
    offset: Annotated[int, Query(ge=0, le=1_000_000)] = 0,
) -> TransactionHistoryResponse:
    try:
        transactions, total = get_user_transactions(session, current_user.id, limit, offset)
    except UserNotFoundError:
        raise HTTPException(status_code=404, detail="User not found") from None
    return TransactionHistoryResponse(
        transactions=[TransactionResponse.model_validate(item) for item in transactions],
        limit=limit,
        offset=offset,
        total=total,
    )


@router.delete("/{user_id}/transactions/{transaction_id}", status_code=204)
def remove_transaction(
    user_id: UUID,
    transaction_id: UUID,
    current_user: Annotated[User, Depends(get_portfolio_owner)],
    # A fresh session, as for recording, so the service owns its transaction.
    session: Annotated[Session, Depends(get_session, use_cache=False)],
) -> None:
    try:
        delete_transaction(session, current_user.id, transaction_id)
    except (UserNotFoundError, TransactionNotFoundError):
        raise HTTPException(status_code=404, detail="Transaction not found") from None
    except InsufficientHoldingsError:
        raise HTTPException(status_code=409, detail="Later sales depend on this transaction") from None


@router.get("/{user_id}/portfolio", response_model=PortfolioResponse)
def portfolio(
    user_id: UUID,
    current_user: Annotated[User, Depends(get_portfolio_owner)],
    session: Annotated[Session, Depends(get_session)],
    q: Annotated[str | None, Query(max_length=100)] = None,
    set_id: Annotated[str | None, Query(alias="set", max_length=260, pattern=NO_NUL)] = None,
    sort: Literal["value", "profit", "name", "quantity", "date"] = "value",
    order: Literal["asc", "desc"] = "desc",
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
):
    return get_portfolio(
        session, current_user.id, q=q, set_id=set_id, sort=sort, order=order, page=page)


# Declared before /portfolio/{card_id}, which would otherwise match "history".
@router.get("/{user_id}/portfolio/history", response_model=PortfolioHistoryResponse)
def portfolio_history(
    user_id: UUID,
    current_user: Annotated[User, Depends(get_portfolio_owner)],
    session: Annotated[Session, Depends(get_session)],
    limit: Annotated[int, Query(gt=0, le=100)] = 20,
    offset: Annotated[int, Query(ge=0, le=1_000_000)] = 0,
    q: Annotated[str | None, Query(max_length=100)] = None,
    type: Annotated[Literal["BUY", "SELL"] | None, Query()] = None,
    card_id: Annotated[str | None, Query(max_length=50, pattern=NO_NUL)] = None,
    from_date: Annotated[date | None, Query(alias="from")] = None,
    to_date: Annotated[date | None, Query(alias="to")] = None,
):
    transactions, total = search_history(
        session, current_user.id, limit, offset, text=normalize_text(q), type=type,
        card_id=card_id, from_date=from_date, to_date=to_date)
    return {"transactions": transactions, "limit": limit, "offset": offset, "total": total}


@router.get("/{user_id}/portfolio/{card_id}", response_model=CardHoldingResponse)
def card_holding(
    user_id: UUID,
    card_id: Annotated[str, Path(max_length=50, pattern=NO_NUL)],
    current_user: Annotated[User, Depends(get_portfolio_owner)],
    session: Annotated[Session, Depends(get_session)],
):
    try:
        return get_card_holding(session, current_user.id, card_id)
    except CardNotHeldError:
        raise HTTPException(status_code=404, detail="Holding not found") from None


@router.post("/{user_id}/portfolio/refresh-prices", response_model=RefreshPricesResponse)
def refresh_portfolio_prices(
    request: Request,
    user_id: UUID,
    # Declared first: ownership is checked before the card service is built.
    current_user: Annotated[User, Depends(get_portfolio_owner)],
    service: Annotated[CardService, Depends(get_card_service)],
):
    return refresh_prices(service, user_id, request.app.state.card_refresh_failures)


@router.get("/{user_id}/analytics/performance", response_model=PerformanceResponse)
def analytics_performance(
    response: Response,
    user_id: UUID,
    current_user: Annotated[User, Depends(get_portfolio_owner)],
    session: Annotated[Session, Depends(get_session)],
    period: Annotated[Literal["1m", "3m", "1y", "all"], Query(alias="range")],
    tz: Annotated[str, Query(max_length=64)],
):
    response.headers["Cache-Control"] = "no-store"
    try:
        zone = parse_zone(tz)
    except UnknownTimeZoneError:
        raise HTTPException(status_code=422, detail=[{
            "type": "value_error", "loc": ["query", "tz"], "msg": "Unknown time zone",
        }]) from None
    return get_performance(session, current_user.id, period, zone)


@router.get("/{user_id}/analytics/breakdown", response_model=BreakdownResponse)
def analytics_breakdown(
    response: Response,
    user_id: UUID,
    current_user: Annotated[User, Depends(get_portfolio_owner)],
    session: Annotated[Session, Depends(get_session)],
):
    response.headers["Cache-Control"] = "no-store"
    return get_breakdown(session, current_user.id)
