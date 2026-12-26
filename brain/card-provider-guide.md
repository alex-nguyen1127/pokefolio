# Card provider guide

How to add or switch the external card API. Related: [[api-integration-spec]],
[[api-integration-build]], [[index]].

Users' transactions, endpoints and pages use only app card IDs, so they do not
change. Paths below are under `backend/app/`.

## What a provider is

One module in `cards/providers/` implementing `CardProvider`
(`cards/provider.py`), plus one line in `cards/registry.py`. `tcgdex.py` is the
example.

| Method | Returns |
| --- | --- |
| `search(query, catalog, cursor, deadline)` | `SearchPage`: cards newest set first, optional total, opaque next cursor |
| `get_card(external_id, deadline)` | `CardDetail` for exactly that card, with prices |
| `list_sets(deadline)` | `SetCatalog`; a higher `order` is newer |
| `list_series(deadline)` | series name by external set ID; `{}` if there are none |
| `list_filters(deadline)` | `FilterChoices` (rarity display text) |

Rules:

- Keep every URL, field name, query syntax and quirk inside the module.
- Make all calls through `ProviderGateway.get_json`. It applies the call limits,
  timeout, size limit and pauses.
- Raise only `ProviderError` subclasses. Treat responses as untrusted.
- Card and Pokémon types must come from the app's lists in `cards/types.py`.
- Leave out sets the app must not show, and cards from them.
- User text and rarity must not be able to change the query.

## Add one

1. Read the API's terms and limits, and do a small approved live check.
2. Write the module with a factory taking the gateway.
3. Give the class a `display_name` (users see it on the search and card pages)
   and register it: `PROVIDERS["name"] = (Provider.display_name, Factory)`.
4. Add a fake of its responses and a subclass of `AdapterContract` in
   `tests/test_cards_tcgdex.py`. Run the whole backend suite.
5. Add its terms to the boundary test's pattern and its module to `ALLOWED` in
   `tests/test_cards_swap.py`.
6. Set `NEXT_PUBLIC_CARD_IMAGE_HOST` to its HTTPS image host (default in
   `next.config.ts`): a lowercase host name, optionally with a non-default port,
   without `https://` or a path. A malformed value is a configuration error.
   The value is written into the built files, so a production build must be
   rebuilt (`npm run build`) after changing it; `next dev` only needs a restart.
   Other hosts show a placeholder.

A metered API also needs a key setting and credit tracking. Neither exists yet.
Keys go in the environment or `.env`, never in code or notes.

## Switch to it

1. **Link existing data first.** Insert rows into `card_set_external_ids` and
   `card_external_ids` with the new provider name, pointing at existing app IDs.
   Match by set, number and name. List unclear cases for the user; never guess.
   The matching tool is not built.
2. Set `CARD_API_PROVIDER=name` and restart the backend.
3. Check search, a card page and a user's holdings.

Searching before linking creates **new** app cards for cards that already exist,
and later linking then collides with those rows. That is why linking comes first.

After the switch:

- An unlinked card shows its saved data marked stale.
- A linked card keeps its saved data and source name until it is 24 hours old,
  then refreshes from the new provider.
- Caches are kept per provider, so old results are not reused.

To go back, set the old name again. Its links are kept.
