"""Synthetic sealed products for the disposable E2E backend. It makes no requests."""

from datetime import date, datetime, timezone
from decimal import Decimal

from sqlalchemy.orm import Session

from app.models import CardListPrice, SealedPriceRecord, SealedProduct, SealedSync

SAVED = datetime(2026, 12, 20, 20, tzinfo=timezone.utc)
NEW, OLD = "Synthetic New Set", "Synthetic Old Set"
# ID, name, type, set name, release date, market price. No images are loaded.
PRODUCTS = (
    ("sealed-box", "Synthetic Booster Box", "Booster Box", NEW, date(2026, 6, 1), "120.00"),
    ("sealed-etb", "Synthetic Elite Trainer Box", "Elite Trainer Box", NEW, date(2026, 6, 1),
     "45.50"),
    ("sealed-pack", "Synthetic Booster Pack", "Booster Pack", NEW, date(2026, 6, 1), "4.25"),
    ("sealed-tin", "Synthetic Tin", "Tin", OLD, date(2025, 6, 1), "18.00"),
    ("sealed-unpriced", "Synthetic Unpriced Collection", "Collection", OLD, date(2025, 6, 1), None),
)
# Made-up list prices of the synthetic cards: set, number, name, price, several.
CARD_PRICES = (
    *((NEW, str(n), f"Testmon {n:02}", f"{n * 3}.00", n % 5 == 0) for n in range(1, 29)),
    (OLD, "1", "Oddmon Noimage", "200.00", False), (OLD, "2", "Oddmon Broken", "0.50", False),
    (OLD, "3", "Oddmon Elsewhere", "4.25", False),
)


def load_sealed(engine):
    with Session(engine) as session, session.begin():
        for product_id, name, kind, set_name, released, _ in PRODUCTS:
            session.add(SealedProduct(
                id=product_id, name=name, type=kind, set_name=set_name, released_on=released,
                last_seen_at=SAVED))
        session.flush()
        for product_id, *_, market in PRODUCTS:
            price = None if market is None else Decimal(market)
            session.add(SealedPriceRecord(
                sealed_product_id=product_id, source="synthmarket", currency="USD",
                market=price, updated_at=price and SAVED, saved_at=SAVED))
        session.add(SealedSync(provider="e2e", group_id="", synced_at=SAVED))
        for row, (set_name, number, name, price, several) in enumerate(CARD_PRICES):
            session.add(CardListPrice(
                provider="e2e", external_id=str(row), group_id=set_name, set_name=set_name,
                number=number, name=name, price=Decimal(price), several=several, saved_at=SAVED))
