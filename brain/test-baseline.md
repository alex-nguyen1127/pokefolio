PASS

# Test baseline

Related: [[project-notes]], [[index]].

All suites and static checks exited 0. Nothing failed, was skipped or was blocked.

- Date: 2026-12-25
- Commit: `8e39e7a8e48311b6f9f7a3ce742bb49ad6cb019f`
- Branch: `feature/frontend-auth`
- The working tree has uncommitted changes (modified and untracked files,
  including most frontend source and test files). This baseline describes the
  working tree, not only that commit.
- Environment: Node v26.12.1, npm 11.20.0, Python 3.14.7 (system and
  `backend/.venv`), Playwright 1.66.1, PostgreSQL image `postgres:17.11`
- `NEXT_TELEMETRY_DISABLED=1` was set. Suites ran one at a time.

## Results

Each suite ran once; no reruns. Commands run from the repository root unless noted.

| Suite | Command | Exit | Passed | Failed | Skipped | Result |
| --- | --- | --- | --- | --- | --- | --- |
| Lint | `npm run lint` | 0 | - | 0 errors, 0 warnings | - | PASS |
| Type check | `npx --no-install tsc --noEmit` | 0 | - | 0 errors | - | PASS |
| Backend | `cd backend && .venv/bin/python -m unittest discover -s tests -v` | 0 | 107 | 0 | 0 | PASS |
| API client | `npm run test:api` | 0 | 10 | 0 | 0 | PASS |
| Auth provider | `npm run test:auth` | 0 | 15 | 0 | 0 | PASS |
| Server session | `npm run test:session` | 0 | 16 | 0 | 0 | PASS |
| Register form | `npm run test:register` | 0 | 17 | 0 | 0 | PASS |
| Login form | `npm run test:login` | 0 | 21 | 0 | 0 | PASS |
| Dashboard | `npm run test:dashboard` | 0 | 12 | 0 | 0 | PASS |
| Navigation | `npm run test:navigation` | 0 | 19 | 0 | 0 | PASS |
| Proxy integration | `npm run test:proxy` | 0 | script | 0 | 0 | PASS |
| Login integration | `npm run test:login:integration` | 0 | script | 0 | 0 | PASS |
| Dashboard integration | `npm run test:dashboard:integration` | 0 | script | 0 | 0 | PASS |
| E2E, dev server | `npm run test:e2e` | 0 | 17 | 0 | 0 | PASS |
| E2E, production build | `npm run test:e2e -- --production` | 0 | 17 | 0 | 0 | PASS |
| Build | `npm run build` | 0 | - | 0 | - | PASS |

The integration runners report `PASS:` lines, not individual test counts.

## Notes on the run

- The 3 PostgreSQL tests ran (status `ok`, not skipped) against `pokefolio_test`.
  Afterwards that database had no non-system schema other than `public`.
- Lint warnings: 0.
- The backend run printed one `StarletteDeprecationWarning` from
  `fastapi.testclient` (use of `httpx` is deprecated).
- E2E observations in both modes: bfcache not observed; background private
  content cleared before activation.

## Setup actions

None. The database container was already running and healthy, and Playwright
Chromium was already installed. Port 3000 was free.

## Side effects

- `npm run build` wrote to the Git-ignored `.next/`. Type checking and the build
  may also have refreshed the ignored `tsconfig.tsbuildinfo`.
- `tsconfig.json` and `next-env.d.ts` have the same checksums as before. All
  previously tracked and untracked files (ignored files excluded) are unchanged.
- An empty `.Rhistory` appeared at the repository root during the run. No command
  in this run invokes R, so its origin is unknown. It was left in place.
- No processes from the run remain and port 3000 is free. The database container
  is still running, as it was before.
- A temporary directory `pokefolio-session-*` was present before the run and
  was left alone.

## Passing tests

Use these names for regression comparison.

### Backend (107)

- `test_csrf.CSRFTests` (11): `test_all_unsafe_methods_protected_including_extensions`, `test_application_mutations_blocked_before_dependencies`, `test_duplicate_headers_rejected`, `test_fetch_metadata_does_not_replace_origin_validation`, `test_fetch_metadata_must_match_same_origin_architecture`, `test_host_forwarded_headers_and_referer_do_not_grant_trust`, `test_ipv6_and_explicit_default_http_port`, `test_missing_or_invalid_configuration_fails_closed`, `test_safe_methods_skip_csrf`, `test_trusted_origins_and_effective_ports`, `test_untrusted_and_malformed_origins`
- `test_current_user.CurrentUserTests` (10): `test_database_failure_does_not_authenticate_or_expose_details`, `test_deleted_user`, `test_dependency_can_be_reused_by_another_route`, `test_dependency_returns_sqlalchemy_user_and_queries_only_digest`, `test_digest_is_not_accepted_as_token`, `test_expired_and_exact_boundary_sessions`, `test_login_cookie_works_with_me`, `test_missing_empty_and_unknown_cookies`, `test_revoked_session`, `test_valid_session_returns_only_safe_fields_and_does_not_mutate`
- `test_current_user.PostgreSQLCurrentUserTests` (1): `test_expiry_uses_instants_with_non_utc_connection_timezone`
- `test_login.LoginTests` (9): `test_each_login_generates_a_fresh_token`, `test_explicit_local_http_configuration`, `test_insecure_production_and_nonlocal_configs_rejected`, `test_insert_and_commit_failures_roll_back_without_cookie`, `test_invalid_credentials_are_identical_and_verify_once`, `test_invalid_data_is_422_without_password_echo`, `test_service_commits_and_uses_aware_times_and_secure_randomness`, `test_valid_login_cookie_hash_expiration_and_response_safety`, `test_verification_operational_failure_is_not_a_success`
- `test_logout.LogoutTests` (7): `test_database_update_and_commit_failures_roll_back_without_cookie_deletion`, `test_local_http_cookie_deletion`, `test_logout_commits_only_current_session_and_deletes_cookie`, `test_missing_invalid_expired_and_revoked_sessions_are_401`, `test_other_device_remains_authenticated`, `test_revoked_token_replay_fails_on_me_portfolio_and_logout`, `test_service_uses_aware_utc_and_reuses_session_after_rollback`
- `test_portfolio.PortfolioTests` (5): `test_multiple_buys_are_grouped_by_card`, `test_sells_reduce_holdings`, `test_user_without_transactions_has_no_holdings`, `test_users_are_isolated`, `test_zero_and_negative_holdings_are_excluded`
- `test_portfolio_api.PortfolioApiTests` (26): `test_authenticated_write_service_receives_idle_session_and_owner`, `test_buy_and_sell_update_holdings_and_return_saved_fields`, `test_cross_user_requests_are_forbidden_before_services`, `test_database_health_failure`, `test_database_health_success`, `test_empty_history`, `test_empty_holdings`, `test_health_remains_independent_of_database`, `test_history_maximum_offset_is_accepted`, `test_history_ordering_and_user_isolation`, `test_history_oversized_offset_is_rejected`, `test_history_pagination`, `test_history_unknown_user_and_malformed_uuid`, `test_invalid_history_pagination`, `test_invalid_transaction_data`, `test_malformed_uuid`, `test_maximum_numeric_price_is_accepted`, `test_missing_transaction_user_or_card`, `test_other_cards_holdings_cannot_be_sold`, `test_other_users_holdings_cannot_be_sold`, `test_oversell_rolls_back_without_changing_holdings`, `test_request_body_cannot_override_authenticated_identity`, `test_service_rolls_back_insert_failure_and_session_can_be_reused`, `test_successful_retrieval_is_scoped_to_user`, `test_unauthenticated_and_invalid_sessions_never_reach_services`, `test_unknown_user`
- `test_rate_limit.RateLimitTests` (15): `test_capacity_is_bounded_and_active_buckets_are_not_evicted`, `test_capacity_retry_waits_for_a_whole_bucket_to_expire`, `test_concurrent_admissions_are_atomic`, `test_csrf_rejections_do_not_consume_allowance`, `test_endpoint_and_client_isolation`, `test_forwarding_headers_cannot_change_identity`, `test_login_and_registration_thresholds`, `test_missing_peer_and_equivalent_ipv6_share_identity`, `test_other_endpoints_and_safe_methods_unaffected`, `test_real_app_limits_before_validation_database_and_argon2`, `test_real_app_validation_failures_count_toward_limit`, `test_rolling_window_boundary_and_retry_after_rounding`, `test_success_and_failure_outcomes_share_quota`, `test_trailing_slash_uses_same_quota`, `test_window_is_rolling_and_rejections_do_not_extend_it`
- `test_registration.RegistrationTests` (8): `test_duplicate_normalized_email_is_conflict`, `test_duplicate_rolls_back_and_session_is_reusable`, `test_hashing_failure_does_not_persist_user`, `test_invalid_inputs_are_422_without_echoing_values`, `test_password_boundaries_and_whitespace_preserved`, `test_postgresql_unique_violation_maps_to_conflict`, `test_success_normalization_hashing_and_safe_response`, `test_unrelated_integrity_failure_is_not_reported_as_duplicate`
- `test_registration_postgres.PostgreSQLRegistrationTests` (1): `test_concurrent_registrations_have_one_winner`
- `test_security.PasswordSecurityTests` (7): `test_correct_password`, `test_hash_uses_argon2id_profile`, `test_incorrect_password`, `test_library_verification_errors_fail_closed`, `test_malformed_and_unsupported_hashes`, `test_unexpected_operational_errors_propagate`, `test_unique_salts`
- `test_sessions.SessionMigrationTests` (3): `test_postgresql_ddl`, `test_revision_chain`, `test_upgrade_and_downgrade`
- `test_sessions.SessionModelTests` (3): `test_constraints`, `test_defaults_and_revocation`, `test_metadata`
- `test_transactions_postgres.PostgreSQLConcurrencyTests` (1): `test_concurrent_sells_cannot_oversell`

### Node (110)

`test:api`, API client (10):

- JSON success preserves status and enforces browser fetch settings
- auth operations use exact endpoints, methods and credential fields
- 204 never consumes body
- HTTP failures preserve status, sanitize messages and do not retry
- validation maps only known fields without reflecting input or messages
- rate limit supports seconds and date Retry-After
- non-JSON and malformed success/error responses are safe
- User runtime validation rejects invalid shapes and sensitive extras
- network failures, bounded timeouts (headers and body), and cancellation
- unsafe paths and invalid request options are rejected before fetch

`test:auth`, Auth provider (15):

- initial loading then validated session
- server-validated authenticated and anonymous initial states skip initialization even in Strict Mode
- 401 initializes as unauthenticated
- outage is verification error and refresh can retry
- successful login and failed login retain typed form errors
- logout clears user after 204 and treats 401 as already signed out
- failed logout preserves last known identity and error for retry, including 403
- obsolete session responses cannot overwrite login or logout
- overlapping refreshes cancel old reads and only latest result wins
- mutations reject overlap and refresh while mutation is in flight
- Strict Mode aborts obsolete initialization; unmount cancels reads
- unmount does not pretend to reverse in-flight mutations or publish their results
- hook outside provider reports misuse clearly
- malformed users, forbidden responses, and timeouts are verification errors
- failed login during initialization exits loading and permits verification retry

`test:session`, Server session (16):

- server-only markers remain on both production server modules
- missing and empty cookies return unauthenticated without contacting backend
- validated user, direct trusted destination, only session cookie, uncached request
- 401 represents an invalid/expired session without consuming body
- network and HTTP outages are verification errors with sanitized details
- deadline covers headers and body consumption, aborts pending transport
- non-JSON, malformed JSON, invalid users, and sensitive extras are rejected
- redirects are returned as verification errors and never followed
- origin validation is shared, defaults locally, and rejects unsafe configuration
- invalid cookie octets cannot inject unrelated cookies or headers
- Next request-time control signals propagate rather than becoming signed out/errors
- separate invocations read their own cookies and do not retain user state
- safe dashboard destinations preserve legitimate paths and query parameters
- unsafe, ambiguous, malformed, and out-of-scope destinations use fixed fallback
- confirmed server results seed real AuthProvider without duplicate browser initialization
- session adapter enters request time before reading cookies or transport

`test:register`, Register form (17):

- public layout and page provide branding, labels, autocomplete, metadata and sign-in link
- required fields are associated with accessible errors and first invalid field receives focus
- email format and backend length limit are checked before requests
- password length limits and confirmation mismatch prevent requests
- backend password boundaries count Unicode characters without trimming
- exact registration payload and safe success replace; no login, storage or auth initialization
- synchronous duplicate submits are blocked, with accessible pending state
- 409 shows duplicate email field error, submission alert, and allows manual retry
- 422 maps sanitized backend field errors to associated inputs
- 403 rejection offers a refresh and does not redirect
- 429 Retry-After disables submissions during bounded cooldown without automatic retry
- 429 cooldown caps extreme Retry-After and uses a fallback when absent
- 429 without Retry-After defaults to 60 seconds
- network, HTTP and malformed response failures remain retryable without exposing raw data
- timeout reports uncertain account creation without automatically retrying
- password visibility toggles both fields without submitting or losing values
- unmount ignores late success without pretending to reverse account creation

`test:login`, Login form (21):

- labels, current-password autocomplete, registration link, POST fallback, and seeded provider
- required fields, email format/length, and password length
- correct unchanged payload, Context update, safe replacement and server refresh
- unsafe return destination falls back after successful login
- account-created message is optional and contains no submitted information
- duplicate submissions are synchronously locked with pending feedback
- 401 shows generic invalid credentials and permits manual retry
- 422 errors are associated with fields without reflecting raw input
- 403 requests a refresh and does not clear an existing Context identity
- rate-limit cooldown honors Retry-After, blocks resubmission and never retries automatically
- cooldown caps excessive headers
- cooldown uses registration-consistent fallback when header absent
- network, server, non-JSON and malformed User responses are retryable without navigation
- timeout releases pending state without auto-retry
- visibility toggle is keyboard-focusable and never submits
- unmount ignores late successful login navigation
- page places request-time server component below Suspense
- already-authenticated server redirects validate next, including repeated query values
- confirmed signed-out server result mounts provider without browser /me and recognizes exact registered=1
- missing cookie renders form without backend request and rejects forged registration hint values
- server verification failures show retry UI rather than mounting provider or form

`test:dashboard`, Dashboard (12):

- layout and page explicitly cover request-time work with Suspense
- both page and layout independently reject missing sessions
- invalid, expired or revoked sessions receiving 401 redirect rather than render
- return destinations are validated before building login URL
- validated User seeds page-scoped provider, with no browser initialization
- identity changes remount provider rather than keeping earlier user state
- verification failures hide children and offer refresh retry without a login redirect
- error boundary ignores raw exceptions and shows no protected children
- loading fallbacks carry accessible feedback without identity or portfolio details
- client shell hides its children when Context session verification fails
- email text is escaped rather than interpreted as markup
- fresh same-user validation replaces a cached signed-out provider

`test:navigation`, Navigation (19):

- landing page has public purpose text and Suspense-wrapped session access
- confirmed anonymous landing offers working auth links without fetching
- confirmed authenticated landing links to dashboard without exposing identity
- landing verification errors preserve unknown status and retry server validation
- public loading navigation does not infer signed-out state
- authenticated navigation includes escaped account email and a direct keyboard-accessible sign-out button
- confirmed 204 logout clears Context, hides private content, replaces route and refreshes
- 401 logout is already signed out and navigates normally
- duplicate logout attempts are blocked, with pending feedback
- failed logout retains retry control and labels last-known identity without exposing private children
- 403 and unexpected responses remain errors without automatic retries or navigation
- 429 cooldown is bounded, blocks retry and never schedules a mutation
- logout timeout does not claim success
- unmount does not cancel backend mutation or navigate from stale control
- protected focus revalidation clears revoked state without a duplicate initial read
- identity changes hide old page children until a keyed server subtree arrives
- background auth invalidation uses no identities or tokens and ignores unrelated messages
- auth invalidation excludes its sender and closes subscriptions on unmount
- persisted page restoration revalidates while normal pageshow avoids redundant reads

### Integration scripts

- `proxy`: PASS: registration/login/me/logout, session revocation, portfolio ownership, CSRF, caching, shared quota
- `proxy`: PASS: production Secure/HttpOnly/SameSite cookie attributes preserved
- `proxy`: PASS: isolated proxy integration complete; test processes and database removed
- `login-int`: PASS: live Next.js login render, query indicators, session redirects and outage handling
- `dash-int`: PASS: live protected dashboard, HTML/RSC privacy, user isolation, fresh validation, session expiry/revocation, outage/retry, landing navigation, logout/replay and independent sessions

### E2E (17, identical list in dev and production modes)

`auth-01`, `auth-02`, `auth-03`, `auth-04`, `auth-05`, `auth-06`, `auth-07`, `auth-08`, `auth-09`, `auth-10`, `auth-11`, `auth-12`, `auth-13`, `auth-14`, `auth-15`, `auth-16`, `public browser smoke`

## Added after the baseline

### 2026-12-25: app runner

The results above are unchanged. See [[app-runner-test]].

| Suite | Command | Exit | Result |
| --- | --- | --- | --- |
| App runner | `npm run test:runner` | 0 | PASS |

Passing check groups (`PASS:` lines of `scripts/test_app_runner.py`):

- npm scripts exist and runner state is ignored by Git
- start reports ready only when healthy; servers survive it; state and logs are private
- status is correct when stopped and running; second start starts no duplicates
- stop ends the whole process group, frees both ports and is safe to repeat
- a partly running app is reported; stop reaches children whose parent exited
- a stale or reused process ID is not signalled
- busy IPv4, IPv6 and wildcard ports are named and left alone
- pending migrations exit 3 without servers; alembic errors are withheld; nothing can migrate
- missing prerequisites, stopped Docker and a failed database give clear nonzero exits
- an exit, hang or unhealthy response stops both servers and names the step and log
- Ctrl+C, termination and hangup during startup clean up; concurrent commands are refused
