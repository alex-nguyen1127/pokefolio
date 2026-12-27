# Chromium browser testing

Run from the repository root:

```sh
npm ci
# Only if the existing backend environment is absent:
python3 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements-dev.txt
npx playwright install chromium

# Full suite: 16 authentication, 16 card and 22 portfolio scenarios plus the public smoke test
npm run test:e2e
npm run test:e2e -- --production

# Individual scenarios, always with isolated services
npm run test:e2e -- --grep auth-12
npm run test:e2e -- --grep cards-
npm run test:e2e -- --production --grep auth-15
npm run test:e2e -- --grep 'public pages'
```

Only Chromium is targeted. Linux may require `npx playwright install --with-deps
chromium`, with administrator permission for OS packages. The managed runner
rejects unrelated CLI options, including options enabling recordings. Direct
Playwright invocation without its isolation manifest fails safely.

## Scenarios and provenance

| ID | Coverage | Backend/fault source |
| --- | --- | --- |
| smoke | Public navigation, rendered forms, visibility-toggle hydration, anonymous dashboard redirect | Real Next.js/FastAPI; no accounts |
| auth-01 | Homepage → registration → login → dashboard, no registration session, HttpOnly cookie properties, storage, reload, shared tab and independent context | Real UI requests and real backend |
| auth-02 | Invalid email/password, mismatch, no invalid submission, corrected registration | Client validation followed by real registration |
| auth-03 | Duplicate registration, invalid login format, generic incorrect-credentials response, correction | Real 409/401 and successful login |
| auth-04 | Registration/login pending states and duplicate prevention | Outgoing requests held deterministically, then continued to the real backend |
| auth-05 | Rate-limit feedback, Retry-After and cooldown recovery | Real limiter with its unchanged quotas; controlled backend clock and browser clock |
| auth-06 | UI logout, pending lock, cookie deletion, dashboard denial, old-token replay | Held outgoing request, then real 204 and real replay rejection |
| auth-07 | Same-account independent sessions and other-user isolation after logout | Real backend sessions in independent browser contexts |
| auth-08/09 | Expired and revoked sessions cannot authorize new requests | Guarded SQL fixture changes to synthetic sessions, then real backend validation |
| auth-10 | Logout receives 401 for an already revoked session | Real backend 401 |
| auth-11 | Back/Forward, reload and direct dashboard request after logout | Real browser history and real server checks; records pageshow.persisted |
| auth-12 | Shared-context dashboard clears private content before tab activation after logout | Real BroadcastChannel, cookies, /me and server gates |
| auth-13 | A → logout → B, shared-tab identity, independent-context A, no A reuse | Real UI and backend, keyed provider remounts |
| auth-14 | Safe query return, external/protocol-relative/encoded targets, authenticated redirect | Existing safeReturnPath and real server/client redirects |
| auth-15 | Verification outage, login/logout service errors and successful retry | Controlled 503s from the test-only ASGI harness; successful auth remains real |
| auth-16 | Lost logout response after real revocation; safe error and 401 retry | route.fetch commits real logout, then route.abort blocks delivery |

### Card pages (`cards.spec.ts`)

Card data comes from a synthetic provider (`scripts/e2e_cards.py`) registered
only in the disposable backend. The runner sets the image host to
`images.example.test`; the specs answer those images themselves and abort, then
fail on, any other external request.

| ID | Coverage | Backend/fault source |
| --- | --- | --- |
| cards-01 | Signed-out search and card addresses return after login with their query; Browse cards navigation | Real pages, session gate and backend |
| cards-02 | Submit-only search, pages, filters, searchable set list, reload, Back/Forward, page past the end | Real backend with synthetic cards |
| cards-03 | Card details, prices, source, date and notes; back link and browser Back restore the search | Real backend with synthetic cards |
| cards-04 | Missing, failed and unexpected-host images; no price; unknown card | Real 404 from the backend; image answers supplied by the spec |
| cards-05 | Outage, retry, failed set list, out-of-order responses, stale and incomplete results | Intercepted `/api/cards` responses |
| cards-06 | Session revoked while browsing returns to the same search and page | Guarded SQL fixture and real 401 |
| cards-07 | Keyboard use and a 360px screen without sideways scrolling | Real backend with synthetic cards |
| cards-08 | Sign-out on a card page, then Back, shows no card or account content | Real logout and backend |
| cards-09 | Signed-out HTML and RSC requests get a login redirect and no page content | Real pages and session gate |
| cards-10 | Returning to the tab hides the page while rechecking, then keeps text, focus, scroll and results; a revoked session removes it | Real session check, delayed by the spec |
| cards-11 | Sign-out in another tab while a session check is in flight never shows the page again | Real /me answer taken before the sign-out and delivered after it |
| cards-12 | Back or a link to a kept dashboard or card page after revocation or during an outage exposes nothing, in any frame | Guarded SQL fixture; 503 supplied by the spec |
| cards-13 | Back from the home page after signing out in another tab exposes no dashboard, search or card page | Real logout and history |
| cards-14 | A page shown again (Back, Forward, tab and document events, rebuilt from Next's cache) stays hidden until checked | Real session check, delayed by the spec; events dispatched |
| cards-15 | Registration, sign-in and sign-out work again when returned to in the same tab | Real backend and sessions |
| cards-16 | Sign-in and registration cannot submit before they are interactive; early typing is kept | Scripts delayed by the spec |

### Portfolio pages (`portfolio.spec.ts`)

Same synthetic cards and isolation. Transactions not entered through the form are
created through the real API.

| ID | Coverage | Backend/fault source |
| --- | --- | --- |
| portfolio-01 | Buy on the card page with a past date, sell on the holding page, exact average-cost numbers on holding and dashboard | Real backend |
| portfolio-02 | Invalid input and future date never sent; oversell and backdated sale refused; nothing left to sell | Real 409 |
| portfolio-03 | Delete confirmation and focus, refusal, delete, updated numbers after Back | Real 409 and 204 |
| portfolio-04 | Printings kept apart, unpriced never zero, unknown holding | Real backend |
| portfolio-05 | History filters, pages, reload, Back, page past the end | Real backend |
| portfolio-06 | Dashboard search, set, sort, pages, reload, Back, no match, login return | Real backend |
| portfolio-07 | Price refresh over two batches | Real backend and synthetic provider |
| portfolio-08 | Empty portfolio and history, failed load and retry | 503s supplied by the spec |
| portfolio-09 | Signed-out HTML/RSC carry no portfolio content; login returns to the same view | Real session gates |
| portfolio-10 | Revoked session on kept pages, Back and Forward | Guarded SQL fixture |
| portfolio-11 | Keyboard form and delete; 360px without sideways scrolling | Real backend |
| portfolio-12 | Cancel and Buy/Sell during a delayed save leave the form; one row saved per save | Save held by the spec, then the real backend |

### Analytics page (`analytics.spec.ts`)

Run with `--grep 'portfolio-(1[3-9]|2)'`. These run first, and price only `Testmon 01`
and `04`, which later portfolio scenarios price anyway. Only one day of prices can
exist in a run; longer histories are covered by the backend and Node tests.

| ID | Coverage | Backend/fault source |
| --- | --- | --- |
| portfolio-13 | Totals and today's row equal the dashboard, time zone sent, allocation, ranking, sales | Real backend, browser zone Pacific/Kiritimati |
| portfolio-14 | Range, split and ranking through reload, Back and sign-in | Real backend |
| portfolio-15 | Nothing owned, no saved price, refresh, one day, failed load and retry | 503 supplied by the spec |
| portfolio-16 | A trade and a delete show at once, also after Back | Real backend |
| portfolio-17 | Signed out, revoked and another user's session | Real session gates, guarded SQL fixture |
| portfolio-18 | Chart tooltips by keyboard and touch, tables, 360px | Real backend |
| portfolio-19 | Only the analytics page downloads Recharts | Real Next server |
| portfolio-20 | An open touch tooltip is hidden while the session is rechecked, and stays closed | Recheck held by the spec, then the real backend |
| portfolio-21 | Mouse and keyboard tooltips close for a session check and stay closed | Recheck held by the spec, then the real backend |
| portfolio-22 | Hidden tab, pagehide, Back, outage and revocation paint no tooltip or self-visible element | Events dispatched by the spec; guarded SQL fixture |
| portfolio-23 | Dashboard, cards, history and analytics send no page or session request while left alone | Three quiet seconds each; `reload.spec.ts` |
| portfolio-24 | All, Cards and Sealed search keep their view through reload, Back and sign-in; the one list in All, filters, first download and a failing source | Synthetic sealed data; failures stubbed by the spec |
| portfolio-25 | Buy, open and add pulls; dashboard, analytics and history agree; an opening with pulls cannot be deleted | Real backend; `sealed.spec.ts` |
| portfolio-26 | Sealed pages need a session, return after login, work at 360 px and by keyboard, and show not-found states | Real backend; guarded SQL fixture |
| portfolio-27 | A pull whose answer is lost is not sent again, and Back shows what was saved | Answer dropped by the spec after the backend saved |
| portfolio-28 | A lost session on sealed pages returns to the same place after login | Tester scenario; `sealed-session.spec.ts` |
| portfolio-29 | Every pull match is reachable by page and set; openings are told apart; analytics shows openings with nothing owned; unknown printings are not saved silently | Printing failure stubbed by the spec |
| portfolio-30 | The one list appears when both sources answer and survives one failing; a lost session returns to the whole card search | Sealed search delayed and failed by the spec |
| portfolio-31 | Long unbroken names fit 360 px on every new and changed page | Real answers with names lengthened by the spec |
| portfolio-32 | All alternates cards and products, pages both, and a product leads back to the same page, also after sign-in and a trade | Real cards; sealed answers made by the spec |
| portfolio-33 | Back to All keeps the scroll position at 360 px, as Cards does | Sealed answers made and delayed by the spec |
| portfolio-34 | A retry keeps the other list; a page past one end offers page 1 and retry; a sealed 401 returns to the whole search | Sealed search delayed, failed and really refused |
| portfolio-35 | Back to Sealed keeps the scroll position at 360 and 1280 px, as Cards does | Sealed answers made and delayed by the spec |
| portfolio-36 | A set's name finds its cards beside its sealed products, in All, Cards and the pull search; the Sealed failure wording | Real backend; `sealed.spec.ts` |
| portfolio-37 | A sort orders cards and products together through pages, reload, Back, sign-in and both product and card pages | Real backend; `search-sort.spec.ts` |
| portfolio-38 | Cards and Sealed sort their own lists; card filters hide sealed products; 360 and 1280 px | Real backend; `search-sort.spec.ts` |
| portfolio-39 | Back to a sorted list keeps the scroll position; session recheck asks nothing; retry; a 401 returns to the sorted list | Search delayed, failed and really refused |

A test leaving a page right after Back must first wait for that page's requests.
Clicking a link while Next's router is still restoring the Back can make it ignore
the next Back. This also happens on the History page without the analytics work.

The pending gates fabricate no successful responses. The lost-response scenario
is explicitly network interception, not a physical network outage. Playwright's
route.fetch applies Set-Cookie to its API cookie jar even when delivery is aborted;
the scenario restores the original synthetic cookie in memory to model a browser
that did not receive deletion, and separately replays it in a fresh context.
Both real /me checks must reject it. Tokens are never printed or exported.

Browser console resource errors are allowed only for each scenario's explicitly
expected API path/status (or its deliberate ERR_FAILED interception). Unexpected
console errors, hydration warnings and uncaught exceptions still fail tests.
Form alerts are scoped to the active form/account navigation: Next.js also has
an accessibility route-announcer with role=alert. Route URLs and destination
headings are awaited before using destination navigation; retained route DOM is
not treated as active UI.

## Database, service and browser isolation

The Python runner owns two distinct ephemeral loopback ports, an isolated Next
output directory and a new `pokefolio-proxy-e2e-*` temporary directory. A random,
non-authentication health marker and live process checks prevent accepting a
foreign service that wins a port race. Existing servers are never reused.

`scripts/e2e_backend.py` reuses the guarded `backend/tests/proxy_backend.py`
fixture. It refuses preexisting/out-of-scope databases, overrides every database
dependency with its disposable SQLite engine, and forbids the development
PostgreSQL factory. DATABASE_URL and POKEFOLIO_TEST_DATABASE_URL are explicitly
empty. A read-only schema check and isolation manifest are required before the
browser starts. No development database, migrations or backend auth code changes
are involved.

A SQLite-only insertion trigger gives synthetic user timestamps UTC offsets,
matching PostgreSQL timestamptz serialization before real registration responses
are validated. It does not fabricate users or responses or relax User validation.
The session fixture changes only expiry/revocation of synthetic `e2e-*@example.com`
accounts in that guarded file, and fails if no target sessions exist.

Workers run serially with fresh browser contexts and no retries. Every test has
unique synthetic accounts and a new rate-limiter generation. The real limiter
class, quotas (3 registrations/5 logins per 60 seconds) and middleware remain
intact. The rate-limit test first observes a real 429, then advances only its
injected limiter clock and browser timers; no arbitrary sleeps or disabled limits.
Controls live in a private, atomically replaced file, not an HTTP control endpoint.
Only the test harness reads them. Fault controls reset between cases.

The exact loopback frontend origin is trusted for CSRF. Cookie insecurity is
allowed only through the backend's existing explicit development/loopback flags.
Browser UI requests use native Origin/cookie behavior; API setup requests supply
the trusted Origin as required by existing CSRF rules. SameSite=Lax, HttpOnly,
Path=/, host-only domain and Secure=false are asserted for this local HTTP profile.
This does not test production HTTPS Secure-cookie delivery.

The runner strips inherited external-browser connection/context-reuse/debug
options. No personal browser profile or real accounts are used. Each browser
context starts with empty storage and is closed; cookies/passwords stay in memory
or the browser's disposable context. No authentication state is saved for reuse.

Timeouts: readiness 50 seconds per service; navigation 45 seconds; actions and
assertions 15 seconds; each test 90 seconds; suite 840 seconds; Playwright child
900 seconds; production build 180 seconds. Normal failures, timeouts, Ctrl+C and
SIGTERM unwind owned processes and temporary resources and restore Next-generated
TypeScript files. SIGKILL/host failure cannot guarantee cleanup. Do not run this
and the other Next.js integration runners concurrently.

## Development, production and safe diagnostics

Default runs use **next dev**. `--production` builds into a new temporary directory
and starts **next start**. Both use the isolated HTTP test backend, not a public
production deployment or a production PostgreSQL service.

Screenshots, video, traces, HTML/JSON/JUnit reports and saved storage state remain
disabled. Playwright's automatic copy-prompt page snapshot is disabled. Auth tests
redact error messages, stacks, causes and matcher context before automatic error
context/report generation; failure counts/statuses are preserved. Raw subprocess
logs are private and discarded. Reports expose only static case IDs, stages,
fixed diagnostic vocabulary and non-sensitive observations. Output uses the
owned temporary directory with preserveOutput=never and is deleted. Generated
artifact directories are also ignored in Git as defense in depth.

Inspect failures by static ID and last stage; rerun the scenario with --grep.
Never enable recordings or log request bodies, cookies, storage state or entered
credentials. Unexpected browser errors are not filtered merely to obtain a pass.
The focused Node/jsdom tests mock Next APIs and Fetch; the live Python integration
tests exercise HTTP/server rendering; this suite executes actual Chromium UI,
hydration and navigation. Intercepted and injected cases are identified above.

## Defects and regression fixes

- Session transport was reachable in Next's development prerender validation,
  which reported an unstable platform value. `await connection()` now explicitly
  places the entire server session operation at request time, outside network
  exception handling. The real workflow and a focused ordering test cover it.
- Auth guards intentionally redirect or withhold child segments. Their pages and
  group layouts declare `instant=false`: they do not promise instantaneous
  rendering of those segments. This is the installed Next.js guide's explicit
  blocking-route configuration, not disabled auth/CSRF checks, a console filter,
  or skipped assertions. Suspense and no-store validation remain.
- Hydrated dashboard tabs previously retained another tab's old authentication
  snapshot. A data-free BroadcastChannel notification triggers a fresh /me,
  including in background tabs. A server validation (a page refresh) follows only
  if the answer is not the same user already on screen. The sender excludes itself;
  subscriptions close when the page is hidden or unmounted. Focus, visibility
  return and persisted pageshow also check, with no polling. A page that is left
  or shown again stays hidden until such a check succeeds.
- A refreshed same-user server page could reuse a cached signed-out/error Context
  because the provider key contained only identity. A new per-validation nonce
  now remounts the protected provider even for the same identity. It is generated
  after request-time validation, is not a token, and is never stored. Old-identity
  children remain hidden while an identity change awaits its fresh server subtree.

The protected provider stays page-scoped; no global provider, backend, database
model, migration, API proxy or UI redesign was introduced.

## History, cross-tab observations and limits

Back/Forward, reload and direct protected access after logout are checked in real
Chromium. These are distinct from HTTP caching and from Next's in-memory Router
Cache; the backend independently rejects revoked sessions. A correct client
navigation, or a cleared Context, is not proof that browser history/memory was
erased. The history scenario reports whether pageshow.persisted was observed.
No bfcache guarantees are inferred from ordinary SPA history traversal.

Background-tab clearing is asserted **before** bringing that tab to the front.
It is verified message-driven invalidation in hydrated same-origin tabs, not a
claim of universal instantaneous cross-tab synchronization. Playwright's headless
focus emulation did not emit the native focus transition in our probe. Returning
to a tab is covered by tab activation plus invalidation; native OS window focus and actual persisted restoration need headed/browser-specific follow-up.
Focus/persisted-pageshow handler logic also has focused jsdom regression tests.

Without BroadcastChannel, missed notifications, externally expired/revoked
sessions, suspended/pre-hydration tabs and public auth headers are rechecked on
relevant lifecycle events or the next server/API request, not by polling. No
background client snapshot grants authorization. Coverage remains Chromium on
loopback HTTP and disposable SQLite: other browsers, HTTPS deployment behavior
and PostgreSQL-specific concurrency are separate validation tasks.

This execution environment requires explicit approval for process/port/browser
startup; unapproved invocations can fail with Operation not permitted (errno 1).
Earlier Turbopack port failures did not require an application workaround: the
isolated production build/start harness succeeded with approved permissions.

## Verified execution — Step 5.8B

| Check | Final result |
| --- | --- |
| Chromium, development server | 17 passed, 0 failed, 0 skipped |
| Chromium, production build/start | 17 passed, 0 failed, 0 skipped; isolated build succeeded |
| Focused API/provider/session/registration/login/dashboard/navigation tests | 110 passed (103 existing plus 7 regressions) |
| Live dashboard/logout integration | Passed |
| Live login integration | Passed |
| Live API proxy integration | Passed, including CSRF and production cookie-header checks |
| ESLint / TypeScript / git diff --check | Passed |

Both browser runs observed background private content clearing before activation.
Neither observed `pageshow.persisted`; actual bfcache restoration is unverified.
Owned E2E service groups exited and temporary databases, browser artifacts and
Next output directories were removed. Production cookie-header integration checks
are distinct from HTTPS browser-delivery coverage, which remains unverified.
