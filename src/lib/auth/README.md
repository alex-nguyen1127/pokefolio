# Server session integration

`getServerSession()` reads `pokefolio_session` from asynchronous Next.js `cookies()`
and calls the configured FastAPI `/auth/me` directly. Only that cookie is sent;
the destination comes from server-only `POKEFOLIO_BACKEND_ORIGIN` (default
`http://127.0.0.1:8000`), shared with the API proxy. No client identity or Origin
headers are manufactured. Redirects are never followed.

The result is a discriminated union:

- `authenticated`: runtime-validated `user` and `error: null`.
- `unauthenticated`: absent/empty cookie or FastAPI 401; `user` and `error` are null.
- `error`: session verification could not be completed; `user: null` and a sanitized
  `ApiError` distinguish configuration, HTTP, invalid response, network, and timeout
  failures. This does not establish that the user is signed out.

After checking `result.status !== "error"`, the result is an `InitialAuthState`
and can be passed directly to `<AuthProvider initialState={result}>`. Both confirmed
states skip browser initialization, including Strict Mode effect replay. Handle
verification errors explicitly on the server with retry/error UI; an `ApiError`
class instance is not a serializable Client Component prop. The provider treats
initialState as a mount-time snapshot; future auth mutations must still refresh
server-rendered state as appropriate.

## Cache Components and authorization

Cache Components and partial prefetching are enabled. A future protected layout
must render a nested async Server Component **inside an explicit Suspense
boundary**, with session validation inside that component. Its fallback must not
contain private information. A loading.tsx below the layout does not cover a
cookie read in the layout above it. Keep cookie reads outside network error
handlers so Next.js request-time/prerender control signals propagate correctly.

Every invocation reads the current request cookie. Requests use `cache: "no-store"`
and a 15-second deadline (configurable from 1 to 30,000 ms), covering headers and
body consumption. There is no persistent cache, `use cache`, or module-level user
state. Do not wrap session validation in a persistent or private cache. The
adapter does not set cookies, extend sessions, or forward upstream Set-Cookie.

A layout check is a UI convenience, not an authorization boundary: layouts can
persist during client navigation, and child route segments can render
independently. Protected pages/data helpers must authenticate close to data
access. FastAPI must continue to validate sessions and enforce ownership for
every protected API operation.

`safeReturnPath(value)` permits `/dashboard` and descendants and preserves safe
queries. All other inputs fall back to `/dashboard`. It rejects fragments,
traversal, ambiguous separators, recursive/malformed encoding, backslashes, and
control characters. It is intentionally conservative; it performs no navigation.

## Registration success indicator (Step 5.5)

Registration replaces the route with `/login?registered=1` after a validated 201
response. The future login page should recognize the exact `registered=1` value
and show “Account created. Sign in to continue.” This is a presentation hint,
not proof of authentication or registration; it can be set manually. The URL
contains no email or credentials. Registration never logs in or changes Context.

The registration form uses a POST fallback to avoid placing credentials in the URL
before hydration. It requires JavaScript; there is no registration Server Action.
Rate-limit cooldowns honor Retry-After with a 1–300 second UI bound (60 seconds
when absent). They never retry automatically; backend enforcement remains final.

## Login integration (Step 5.5)

`/login` resolves cookies and asynchronous searchParams in `LoginSession`, below
an explicit page-level Suspense boundary. `next` is the optional return path;
only a single safe dashboard path is accepted. Authenticated sessions redirect
on the server; streaming responses may use Next.js refresh metadata instead of
a 307 Location header. Repeated/unsafe next values fall back to `/dashboard`.

Confirmed anonymous sessions seed an AuthProvider scoped to this login page,
so mounting does not trigger another browser /me request. Verification errors
show retry UI that calls router.refresh(), without mounting a provider or form.
The error object is never serialized into client props. No session result is
persistently cached. The root/public layout does not mount a provider.

The form calls useAuth().login(), then replaces the route with the validated
return path and refreshes server-rendered state. Only exact registered=1 shows
the non-sensitive account-created message. Passwords remain unchanged; credentials
are never placed in URLs, browser storage, or Context. The dashboard destination
is intentionally left to Step 5.6.

`test:login` runs real React DOM, Context, API client and session adapter logic
with mocked Next navigation/cookie APIs and mocked Fetch. `test:login:integration`
starts real Next.js and FastAPI processes with disposable SQLite data; it checks
HTTP rendering, server redirects and outages, but not browser hydration. Its
disposable SQLite user timestamp is seeded with a UTC offset to match PostgreSQL
timestamptz behavior without relaxing the production User validator.

## Protected dashboard (Step 5.6)

The `(protected)` layout supplies the public frame and an explicit Suspense
boundary around `ProtectedLayoutSession`. The dashboard page independently
checks `requireProtectedSession()` under its own Suspense boundary. Its private
React subtree is constructed only after that page's check succeeds. Loading
fallbacks contain no identity or financial data. A layout alone cannot protect
independently rendered child pages or their RSC payloads. Future protected data
helpers must perform the same check; FastAPI authorization remains mandatory.

Confirmed anonymous sessions redirect to `/login?next=%2Fdashboard`, with the
return path validated by safeReturnPath(). Verification failures return a public
SessionError with router.refresh() retry, without private children, a provider,
or a redirect. Unexpected descendant errors use the installed Next.js error
boundary's `retry` prop, which refetches and rerenders the segment. Error details
are not rendered or logged by these components.

AuthProvider mounts inside the page's authenticated boundary and is keyed by
validated user ID, email, and a fresh per-validation snapshot nonce. Identity changes discard the previous provider and
its client subtree. The public layout contains no persistent user state. The
client DashboardShell consumes useAuth() and hides its children unless status
is authenticated. This display check does not authorize data access.

All session reads remain request-time and no-store. Independent layout/page
checks deliberately remain in place. React.cache was evaluated, but live tests
with the installed Cache Components development renderer did not establish a
single backend lookup per HTTP request, even after warmup. That optimization was
removed; extra server lookups are a known performance tradeoff. There is no
persistent cache, private cache, module-level user state, or redundant browser
initialization after a server-validated provider mount. Live tests verify fresh
reads on later requests and isolate both HTML and Flight payloads across users.

`test:dashboard` uses React DOM/jsdom with mocked Next navigation, cookies, and
Fetch. `test:dashboard:integration` uses real Next.js and FastAPI, an isolated
SQLite database, and a temporary ASGI wrapper for counting reads/injecting 503s.
It also stops the backend to test a real network outage. No development database
is used. It checks registration/API login/dashboard, expiry/revocation, HTML/RSC
privacy and recovery on a fresh request. It is not browser hydration coverage.

## Navigation, landing and logout (Step 5.7)

The public root page reads sessions under Suspense and shows sign-in/registration
links only after a confirmed anonymous result, or Dashboard after confirmed
authentication. An unknown result gets explicit verification-error/retry UI.
The public auth-page layout reuses neutral sign-in/registration navigation;
links alone do not assert session status. No public page mounts AuthProvider.

AuthenticatedNavigation lives in the existing page-scoped, identity-keyed
provider. A direct sign-out button avoids dropdown focus/keyboard complexity.
The navigation/control stays mounted when Context changes to error or signed
out, so logout can display its failure/retry state or complete navigation. On
error, the email is labeled as the last verified account, Dashboard links and
protected children are hidden, and the existing provider remains authoritative
for subsequent client state. No Context or transport session logic is duplicated.

LogoutButton calls useAuth().logout(), synchronously blocks duplicate actions,
and waits for confirmed 204 or provider-handled 401 before replacing /login and
refreshing server-rendered state. Errors remain retryable and never navigate.
429 has a bounded 1–300 second cooldown (60-second fallback); no automatic
mutation retries occur. Unmounting does not attempt to reverse server mutations.
The HttpOnly cookie is managed exclusively by browser/backend responses.

Server layout/page checks and FastAPI revocation/ownership checks are unchanged.
A stale client link, Context snapshot or navigation entry never authorizes a new
protected request. No private results are persistently cached across users.

### Browser verification (Step 5.8B)

Real Chromium tests now cover registration/login/logout, cookies, history,
independent contexts and shared tabs in development and production modes. See
[the E2E guide](../../../tests/e2e/README.md) for scenarios and execution results.
Hydrated protected tabs receive data-free auth-change notifications and revalidate
against FastAPI, including in the background. Focus, visibility return and
persisted pageshow are additional fallbacks; there is no polling or saved auth
state. No universal instant synchronization or browser-history erasure is claimed.
The server key includes a fresh non-token snapshot nonce, so a new server
validation replaces the earlier client subtree, even for the same user. A tab
recheck that finds the same user does not ask for one: it keeps the page and what
was typed. Child content is hidden during identity changes until a fresh keyed
server subtree arrives.

### Pages shown again

Next keeps left pages in the DOM and can show them again, or rebuild one from a
payload it kept, without asking the server. `DashboardShell`, through
`useProtectedSession`, treats a server validation as good for one showing. When a
page is shown again (Back/Forward, a link, a rebuilt page), or the tab or document
is left (`visibilitychange` to hidden, `pagehide`), the page is hidden before it
can be painted. It is shown only after a new `/auth/me` succeeds for the same
user, and removed if the check fails or the identity changes. Hidden content stays
in the DOM during a check, so this is a display gate, not erasure.

A new protected page gets this by rendering inside `AuthProvider` and
`DashboardShell`, as `AuthenticatedDashboard` and `AuthenticatedCards` do.
Protected content rendered outside the shell is not covered. `test:protected`
checks that pages in `(protected)` and `(cards)` use one of those two gates. A new
route group must be added to that test.

The sign-in and registration submit buttons are disabled until the form is
interactive, so an early click cannot submit natively and lose what was typed.
These forms and sign-out unlock when a page that had succeeded is left.

The React DOM/jsdom navigation suite mocks Next APIs and Fetch. The extended live
HTTP dashboard suite checks cookie deletion/revocation, rejected token replay,
same-account independent sessions, other-user isolation, landing states, and
protected HTML/RSC responses. These are not real browser tests.
