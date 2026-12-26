"""Performance over time and the make-up of a portfolio.

Every number comes from ``services.portfolio``, so these agree with the dashboard.
"""

from calendar import monthrange
from datetime import date, datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal, localcontext
from functools import lru_cache
from uuid import UUID
from zoneinfo import ZoneInfo, available_timezones

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.cards.storage import utc
from app.models import CardPriceHistory, Transaction
from app.schemas.portfolio import CardFields
from app.services.portfolio import (
    CURRENCY, PRECISION, ZERO, Position, apply_transaction, build_positions,
    load_positions, money, portfolio_totals, replay_order, rounded, set_key, valuation,
)

RANGE_MONTHS = {"1m": 1, "3m": 3, "1y": 12}
WEEKLY_AFTER_MONTHS = 24
MAX_POINTS = 1000
GROUPS = 8
RANKED = 5
TENTH = Decimal("0.1")


class UnknownTimeZoneError(Exception):
    pass


@lru_cache(maxsize=1)
def _zone_names() -> frozenset[str]:
    # "localtime" is whatever the server uses, which is not the user's zone.
    return frozenset(available_timezones()) - {"localtime", "Factory"}


def parse_zone(name: str) -> ZoneInfo:
    """Only names in the time zone list, so that no other file can be asked for."""
    if name not in _zone_names():
        raise UnknownTimeZoneError
    return ZoneInfo(name)


# Performance


def _months_before(day: date, months: int) -> date:
    year, month = divmod(day.year * 12 + day.month - 1 - months, 12)
    if year < 1:
        return date.min
    return date(year, month + 1, min(day.day, monthrange(year, month + 1)[1]))


def _sample_dates(period: str, first: date, today: date) -> list[date]:
    """Ascending days to report, always including the first and today.

    "All" never has more than MAX_POINTS. Only the reported days are made, so an
    ancient first trade costs no more than a recent one.
    """
    step = 1
    if period in RANGE_MONTHS:
        first = max(first, _months_before(today, RANGE_MONTHS[period]))
    elif first < _months_before(today, WEEKLY_AFTER_MONTHS):
        # Rounded up; one place is kept for the first day.
        step = max(7, -(-(today - first).days // (MAX_POINTS - 1)))
    days = [today - timedelta(days=back) for back in range(0, (today - first).days, step)]
    days.append(first)
    days.reverse()
    return days


def _observations(session: Session, user_id: UUID, zone: ZoneInfo) -> dict:
    """(day, source, market) per card and printing, in the order saved. One query."""
    history = CardPriceHistory
    rows = session.execute(
        select(history.card_id, history.printing, history.source, history.market, history.saved_at)
        .where(history.card_id.in_(
                   select(Transaction.card_id).where(Transaction.user_id == user_id)),
               history.currency == CURRENCY)
        .order_by(history.card_id, history.saved_at, history.id)
    )
    result: dict[tuple[str, str], list] = {}
    for card_id, printing, source, market, saved_at in rows:
        seen = result.setdefault((card_id, printing), [])
        day = utc(saved_at).astimezone(zone).date()
        seen.append((day, source, market))
    return result


def _point(day: date, *, total_cost: Decimal, priced_cost: Decimal, realized: Decimal,
           value: Decimal | None, unpriced: int, estimated: bool) -> dict:
    return {
        "date": day, "total_cost": money(total_cost), "priced_cost": money(priced_cost),
        "realized_profit": money(realized), "value": money(value),
        "total_profit": None if value is None else money(realized + value - priced_cost),
        "unpriced_count": unpriced, "estimated": estimated,
    }


def _past_points(days: list[date], groups: dict, observations: dict) -> list[dict]:
    """Walk each holding through the days once, recalculating only when something changed."""
    total_cost, priced_cost, value, realized = ([ZERO] * len(days) for _ in range(4))
    held_count, unpriced, estimated = [0] * len(days), [0] * len(days), [False] * len(days)
    for key, transactions in groups.items():
        seen = observations.get(key, [])
        held = Position(0, ZERO, ZERO)
        latest: dict[str, tuple] = {}  # source -> (market, day saved)
        traded = observed = 0
        changed = True
        for index, day in enumerate(days):
            while traded < len(transactions) and transactions[traded].traded_on <= day:
                held = apply_transaction(held, transactions[traded])
                traded, changed = traded + 1, True
            while observed < len(seen) and seen[observed][0] <= day:
                saved_on, source, market = seen[observed]
                latest[source] = market, saved_on
                observed, changed = observed + 1, True
            if not traded:
                continue
            if changed:
                # The first source with a price, as for current prices.
                market, saved_on = next(
                    (latest[source] for source in sorted(latest) if latest[source][0] is not None),
                    (None, None))
                worth = money(valuation(held, market)[0])
                cost, profit = money(held.cost), money(held.realized)
                changed = False
            realized[index] += profit
            if not held.quantity:
                continue
            held_count[index] += 1
            total_cost[index] += cost
            if worth is None:
                unpriced[index] += 1
            else:
                priced_cost[index] += cost
                value[index] += worth
                estimated[index] |= saved_on < day
    return [_point(
        day, total_cost=total_cost[i], priced_cost=priced_cost[i], realized=realized[i],
        value=None if held_count[i] and unpriced[i] == held_count[i] else value[i],
        unpriced=unpriced[i], estimated=estimated[i],
    ) for i, day in enumerate(days)]


def get_performance(session: Session, user_id: UUID, period: str, zone: ZoneInfo,
                    now: datetime | None = None) -> dict:
    """Three queries. The last point is today, from current prices and every transaction."""
    today = (now or datetime.now(timezone.utc)).astimezone(zone).date()
    rows, prices = load_positions(session, user_id)
    observations = _observations(session, user_id, zone)
    groups: dict[tuple[str, str | None], list] = {}
    for item, _ in rows:
        groups.setdefault((item.card_id, item.printing), []).append(item)
    for transactions in groups.values():
        transactions.sort(key=replay_order)

    # A trade dated after today (a zone behind the trade's) still counts today.
    first = min([today, *(item.traded_on for item, _ in rows)])
    days = _sample_dates(period, first, today)
    with localcontext(PRECISION):
        points = _past_points(days[:-1], groups, observations)

        positions = [rounded(item) for item in build_positions(rows, prices)]
        totals = portfolio_totals(positions)
        priced = [item for item in positions if item["quantity"] and item["value"] is not None]
        estimated = False
        for item in priced:
            key = item["card_id"], item["printing"]
            source = prices[key].source
            saved_on = next((day for day, other, _ in reversed(observations.get(key, []))
                             if other == source), None)
            estimated |= saved_on is None or saved_on < today
        points.append(_point(
            today, total_cost=totals["priced_cost"] + totals["unpriced_cost"],
            priced_cost=totals["priced_cost"], realized=totals["realized_profit"],
            value=totals["value"], unpriced=totals["unpriced_count"], estimated=estimated))

    first_price = min(
        (day for key in groups for day, _, market in observations.get(key, [])
         if market is not None), default=today if priced else None)
    return {"first_price_date": first_price, "points": points}


# Breakdown


def _percentages(values: list[Decimal]) -> list[Decimal]:
    """Shares to one place that add up to exactly 100.0 (largest remainders round up)."""
    cents = [int(value.scaleb(2)) for value in values]
    total = sum(cents)
    units, remainders = map(list, zip(*(divmod(amount * 1000, total) for amount in cents)))
    for index in sorted(range(len(cents)), key=lambda i: -remainders[i])[:1000 - sum(units)]:
        units[index] += 1
    return [Decimal(unit).scaleb(-1) for unit in units]


def _allocation(priced: list[dict], describe) -> list[dict]:
    """The largest groups and "Other"; ``describe`` gives a holding's (id, name, extras)."""
    groups: dict[str, dict] = {}
    for item in priced:
        key, name, extras = describe(item)
        group = groups.setdefault(key, {
            "id": key, "name": name, "set_name": None, "card_number": None, "value": ZERO} | extras)
        group["value"] += item["value"]
    ordered = sorted(groups.values(),
                     key=lambda g: (-g["value"], g["name"].casefold(), g["id"]))
    if not sum((group["value"] for group in ordered), ZERO):
        return []
    shown, rest = ordered[:GROUPS], ordered[GROUPS:]
    if rest:
        shown.append({"id": None, "name": "Other", "set_name": None, "card_number": None,
                      "value": sum((group["value"] for group in rest), ZERO)})
    return [group | {"value": money(group["value"]), "percentage": percentage}
            for group, percentage in zip(shown, _percentages([g["value"] for g in shown]))]


def _identity(item: dict) -> tuple:
    return item["card_name"].casefold(), item["card_id"], item["printing"] or ""


def _ranking(priced: list[dict], direction: int) -> dict:
    """``direction`` 1 for holdings in profit, -1 for those at a loss."""
    matches = sorted((item for item in priced if item["unrealized_profit"] * direction > 0),
                     key=_identity)
    ratio = {id(item): item["unrealized_profit"] / item["cost"]
             for item in matches if item["cost"]}

    def entry(item: dict) -> dict:
        share = ratio.get(id(item))
        if share is not None:
            share = (share * 100).quantize(TENTH, ROUND_HALF_UP) + ZERO  # No "-0.0".
        return item | {"return_percentage": share}

    by_amount = sorted(matches, key=lambda item: -item["unrealized_profit"] * direction)
    by_percentage = sorted(
        (item for item in by_amount if id(item) in ratio),
        key=lambda item: -ratio[id(item)] * direction)
    return {"by_percentage": [entry(item) for item in by_percentage[:RANKED]],
            "by_amount": [entry(item) for item in by_amount[:RANKED]]}


def get_breakdown(session: Session, user_id: UUID) -> dict:
    """Two queries."""
    rows, prices = load_positions(session, user_id)
    rarities = {card.id: card.rarity for _, card in rows}
    with localcontext(PRECISION):
        positions = [rounded(item) for item in build_positions(rows, prices)]
        totals = portfolio_totals(positions)
        held = [item for item in positions if item["quantity"]]
        priced = [item for item in held if item["value"] is not None]
        totals["total_cost"] = money(totals["priced_cost"] + totals["unpriced_cost"])
        totals["total_profit"] = (
            None if totals["unrealized_profit"] is None
            else money(totals["realized_profit"] + totals["unrealized_profit"]))

        def by_rarity(item: dict) -> tuple:
            rarity = rarities[item["card_id"]] or "Unknown"
            return rarity, rarity, {}

        allocation = {
            "set": _allocation(priced, lambda item: (set_key(item), item["set_name"], {})),
            "card": _allocation(priced, lambda item: (item["card_id"], item["card_name"], {
                "set_name": item["set_name"], "card_number": item["card_number"]})),
            "rarity": _allocation(priced, by_rarity),
        }

        sales = []
        for item in positions:
            sold = sum(t["quantity"] for t in item["transactions"] if t["type"] == "SELL")
            if sold:
                sales.append({field: item[field] for field in CardFields.model_fields} | {
                    "printing": item["printing"], "quantity_sold": sold,
                    "quantity_owned": item["quantity"],
                    "realized_profit": item["realized_profit"]})
        sales.sort(key=lambda item: (-item["realized_profit"], _identity(item)))
        return {
            "owned_count": len(held), "totals": totals, "allocation": allocation,
            "best": _ranking(priced, 1), "worst": _ranking(priced, -1), "sales": sales,
        }
