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
from app.schemas.sealed import SealedHoldingResponse
from app.services.sealed import ProductNotHeldError, get_sealed_holding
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
    PortfolioHistoryItem,
    PortfolioHistoryResponse,
    PortfolioTransactionCreate,
    TransactionCreate,
    TransactionHistoryResponse,
    TransactionResponse,
)
from app.services.transactions import (
    BeforeOpeningError,
    CardNotFoundError,
    InsufficientHoldingsError,
    LinkedPullsError,
    OpeningNotFoundError,
    ProductNotFoundError,
    SealedDependencyError,
    TransactionNotFoundError,
    UnknownPrintingError,
    UserNotFoundError,
    create_portfolio_transaction,
    create_transaction,
    delete_transaction,
    get_user_transactions,
    search_history,
)

router = APIRouter(prefix="/users", tags=["portfolio"])

# Without ``kind`` the portfolio endpoints cover cards and sealed products.
Kind = Annotated[Literal["card", "sealed"] | None, Query()]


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
    except LinkedPullsError:
        raise HTTPException(
            status_code=409, detail="Delete the cards pulled from this opening first") from None
    except SealedDependencyError:
        raise HTTPException(
            status_code=409, detail="Later sales or openings depend on this transaction") from None
    except InsufficientHoldingsError:
        raise HTTPException(status_code=409, detail="Later sales depend on this transaction") from None


def _unprocessable(field: str, message: str) -> HTTPException:
    return HTTPException(status_code=422, detail=[
        {"type": "value_error", "loc": ["body", field], "msg": message}])


@router.post("/{user_id}/portfolio/transactions", response_model=PortfolioHistoryItem,
             status_code=status.HTTP_201_CREATED)
def record_portfolio_transaction(
    response: Response,
    user_id: UUID,
    data: PortfolioTransactionCreate,
    current_user: Annotated[User, Depends(get_portfolio_owner)],
    session: Annotated[Session, Depends(get_session, use_cache=False)],
):
    response.headers["Cache-Control"] = "no-store"
    try:
        return create_portfolio_transaction(session, current_user.id, data)
    except UserNotFoundError:
        raise HTTPException(status_code=404, detail="User not found") from None
    except CardNotFoundError:
        raise HTTPException(status_code=404, detail="Card not found") from None
    except ProductNotFoundError:
        raise HTTPException(status_code=404, detail="Sealed product not found") from None
    except OpeningNotFoundError:
        raise HTTPException(status_code=404, detail="Opening not found") from None
    except InsufficientHoldingsError:
        raise HTTPException(status_code=409, detail="Insufficient holdings") from None
    except UnknownPrintingError:
        raise _unprocessable("printing", "Unknown printing for this card") from None
    except BeforeOpeningError:
        raise _unprocessable("traded_on", "A pull cannot be dated before its opening") from None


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
    kind: Kind = None,
):
    return get_portfolio(
        session, current_user.id, q=q, set_id=set_id, sort=sort, order=order, page=page,
        kind=kind or "all")


# Declared before /portfolio/{card_id}, which would otherwise match "history".
@router.get("/{user_id}/portfolio/history", response_model=PortfolioHistoryResponse)
def portfolio_history(
    user_id: UUID,
    current_user: Annotated[User, Depends(get_portfolio_owner)],
    session: Annotated[Session, Depends(get_session)],
    limit: Annotated[int, Query(gt=0, le=100)] = 20,
    offset: Annotated[int, Query(ge=0, le=1_000_000)] = 0,
    q: Annotated[str | None, Query(max_length=100)] = None,
    type: Annotated[Literal["BUY", "SELL", "OPEN"] | None, Query()] = None,
    card_id: Annotated[str | None, Query(max_length=50, pattern=NO_NUL)] = None,
    from_date: Annotated[date | None, Query(alias="from")] = None,
    to_date: Annotated[date | None, Query(alias="to")] = None,
    kind: Kind = None,
):
    transactions, total = search_history(
        session, current_user.id, limit, offset, text=normalize_text(q), type=type,
        card_id=card_id, from_date=from_date, to_date=to_date, kind=kind or "all")
    return {"transactions": transactions, "limit": limit, "offset": offset, "total": total}


@router.get("/{user_id}/portfolio/sealed/{product_id}", response_model=SealedHoldingResponse)
def sealed_holding(
    response: Response,
    user_id: UUID,
    product_id: Annotated[str, Path(max_length=50, pattern=NO_NUL)],
    current_user: Annotated[User, Depends(get_portfolio_owner)],
    session: Annotated[Session, Depends(get_session)],
):
    response.headers["Cache-Control"] = "no-store"
    try:
        return get_sealed_holding(session, current_user.id, product_id)
    except ProductNotHeldError:
        raise HTTPException(status_code=404, detail="Holding not found") from None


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
    kind: Kind = None,
):
    response.headers["Cache-Control"] = "no-store"
    try:
        zone = parse_zone(tz)
    except UnknownTimeZoneError:
        raise HTTPException(status_code=422, detail=[{
            "type": "value_error", "loc": ["query", "tz"], "msg": "Unknown time zone",
        }]) from None
    return get_performance(session, current_user.id, period, zone, kind=kind or "all")


@router.get("/{user_id}/analytics/breakdown", response_model=BreakdownResponse)
def analytics_breakdown(
    response: Response,
    user_id: UUID,
    current_user: Annotated[User, Depends(get_portfolio_owner)],
    session: Annotated[Session, Depends(get_session)],
    kind: Kind = None,
):
    response.headers["Cache-Control"] = "no-store"
    return get_breakdown(session, current_user.id, kind=kind or "all")
