"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { deleteTransaction, getHistory, outcomeUnknown, type Transaction } from "../../lib/api/portfolio";
import { ApiError } from "../../lib/api/errors";
import {
  HISTORY_PATH, HISTORY_SIZE, historyPath, historyQuery, holdingPath, parseHistory, type HistoryState,
} from "../../lib/portfolio/view";
import { useSignInRedirect } from "../cards/use-card-request";
import { errorClass, eyebrowClass, fieldClass, linkClass, primaryButton, secondaryButton } from "../cards/styles";
import { LoadError, Pager, describe, panelClass, useOwnerId } from "./shared";
import { usePortfolioRequest } from "./use-portfolio-request";

function Row({ item, userId, done }: { item: Transaction; userId: string; done: (error?: ApiError) => void }) {
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const opener = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);
  const id = useId();
  // Focus goes to the safe choice, and back to Delete when the question closes.
  useEffect(() => {
    if (asking) cancel.current?.focus();
    else if (closed.current) opener.current?.focus();
  }, [asking]);
  useEffect(() => () => setAsking(false), []);
  const close = () => { closed.current = true; setAsking(false); };
  async function confirm() {
    if (lock.current) return;
    lock.current = true;
    closed.current = false; // Focus goes to the list's heading, not back to Delete.
    setPending(true);
    let error: ApiError | undefined;
    try {
      await deleteTransaction(userId, item.id);
    } catch (cause) {
      error = cause instanceof ApiError ? cause : new ApiError("network", "Unable to delete");
    }
    lock.current = false;
    setPending(false);
    setAsking(false);
    done(error);
  }
  return (
    <li className={panelClass}>
      <p className="break-words text-sm font-medium">{describe(item)}</p>
      <p className="mt-1 text-xs text-slate-600">{item.set_name} · #{item.card_number}</p>
      <div className="mt-3 flex flex-wrap items-center gap-4 text-sm">
        <Link href={holdingPath(item.card_id)} prefetch={false} className={linkClass}>View holding<span className="sr-only"> of {item.card_name}</span></Link>
        <button ref={opener} type="button" aria-expanded={asking} onClick={() => setAsking(true)} className={linkClass}>Delete<span className="sr-only">: {describe(item)}</span></button>
      </div>
      {asking && (
        <div role="alertdialog" aria-labelledby={`${id}title`} aria-describedby={`${id}text`}
          onKeyDown={event => { if (event.key === "Escape" && !pending) close(); }} className={`mt-3 ${errorClass}`}>
          <h3 id={`${id}title`} className="font-semibold">Delete this transaction?</h3>
          <p id={`${id}text`}>{describe(item)}</p>
          <div className="mt-3 flex flex-wrap gap-3">
            <button type="button" onClick={confirm} disabled={pending} className={primaryButton}>{pending ? "Deleting…" : "Delete transaction"}</button>
            <button ref={cancel} type="button" onClick={close} disabled={pending} className={secondaryButton}>Cancel</button>
          </div>
        </div>
      )}
    </li>
  );
}

function Filters({ state, go }: { state: HistoryState; go: (change: Partial<HistoryState>) => void }) {
  const [draft, setDraft] = useState(state);
  const [shown, setShown] = useState(historyPath({ ...state, page: 1 }));
  // Choices this form has just put in the address; the fields already hold them or something newer.
  const [sent, setSent] = useState<string | null>(null);
  const current = historyPath({ ...state, page: 1 });
  if (shown !== current) {
    // Back and Forward put the address bar's choices in the fields.
    setShown(current);
    setSent(null);
    if (current !== sent) setDraft(state);
  }
  function apply(change: Pick<HistoryState, "q" | "type" | "from" | "to"> & { card: string }) {
    const next = historyPath({ ...change, page: 1 });
    if (next !== current) setSent(next);
    go(change);
  }
  const id = useId();
  const change = (name: "q" | "type" | "from" | "to", value: string) => setDraft({ ...draft, [name]: value });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { q, type, from, to } = parseHistory({ q: draft.q, type: draft.type, from: draft.from, to: draft.to });
    apply({ q, type, from, to, card: state.card });
  }
  return (
    <form role="search" aria-label="Transactions" onSubmit={submit} className={`mt-6 grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-4 ${panelClass}`}>
      <div className="min-w-0">
        <label htmlFor={`${id}q`} className="text-sm font-medium">Card, set or number</label>
        <input id={`${id}q`} type="search" value={draft.q} maxLength={100} autoComplete="off" onChange={event => change("q", event.target.value)} className={fieldClass} />
      </div>
      <div className="min-w-0">
        <label htmlFor={`${id}type`} className="text-sm font-medium">Type</label>
        <select id={`${id}type`} value={draft.type} onChange={event => change("type", event.target.value)} className={fieldClass}>
          <option value="">Buys and sales</option>
          <option value="BUY">Buys</option>
          <option value="SELL">Sales</option>
        </select>
      </div>
      <div className="min-w-0">
        <label htmlFor={`${id}from`} className="text-sm font-medium">From date</label>
        <input id={`${id}from`} type="date" value={draft.from} onChange={event => change("from", event.target.value)} className={fieldClass} />
      </div>
      <div className="min-w-0">
        <label htmlFor={`${id}to`} className="text-sm font-medium">To date</label>
        <input id={`${id}to`} type="date" value={draft.to} onChange={event => change("to", event.target.value)} className={fieldClass} />
      </div>
      <div className="flex flex-wrap gap-3">
        <button type="submit" className={primaryButton}>Apply filters</button>
        <button type="button" onClick={() => { setDraft(parseHistory({})); apply({ q: "", type: "", card: "", from: "", to: "" }); }} className={secondaryButton}>Clear</button>
      </div>
    </form>
  );
}

export function HistoryView() {
  const userId = useOwnerId();
  const state = parseHistory(useSearchParams());
  const path = historyPath(state);
  const load = useCallback((query: string, options: { signal: AbortSignal }) => getHistory(userId, query, options), [userId]);
  const request = usePortfolioRequest(historyQuery(state), load);
  const [ended, setEnded] = useState<ApiError>();
  const [notice, setNotice] = useState("");
  useSignInRedirect(request.error?.status === 401 ? request.error : ended, path);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => () => setNotice(""), []);
  const data = request.error ? undefined : request.data;

  function go(change: Partial<HistoryState>) {
    const current = parseHistory(new URLSearchParams(window.location.search));
    const next = historyPath({ ...current, page: 1, ...change });
    setNotice("");
    if (next === historyPath(current)) request.reload();
    else window.history.pushState(null, "", next);
  }
  function deleted(error?: ApiError) {
    if (error?.status === 401) return setEnded(error);
    setNotice(!error ? "Transaction deleted." :
      error.status === 409 ? "Not deleted: later sales depend on this purchase. Delete those sales first." :
      error.status === 404 ? "That transaction was already deleted." :
      outcomeUnknown(error) ? "We couldn’t confirm the delete. Check the list below before trying again." :
      "Not deleted: the request was refused. Reload the page and try again.");
    heading.current?.focus();
    request.reload();
  }

  const pages = data ? Math.max(1, Math.ceil(data.total / HISTORY_SIZE)) : 1;
  const filtered = Boolean(state.q || state.type || state.card || state.from || state.to);
  const status = request.error ? "" : !data || request.loading ? "Loading transactions…" :
    data.total === 0 ? (filtered ? "No transactions match these filters." : "You have no transactions yet.") :
    state.page > pages ? `There are no results on page ${state.page}.` :
    `Page ${state.page} of ${pages} · ${data.total} ${data.total === 1 ? "transaction" : "transactions"}`;
  return (
    <>
      <p className={eyebrowClass}>YOUR COLLECTION</p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">Transaction history</h1>
      <Filters state={state} go={go} />
      {state.card && <p className="mt-3 text-sm">Showing one card only. <button type="button" onClick={() => go({ card: "" })} className={linkClass}>Show all cards</button></p>}
      <section aria-label="Transaction list" aria-busy={request.loading} className="mt-8">
        <h2 ref={heading} tabIndex={-1} className="rounded text-xl font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-700">Transactions</h2>
        <p role="status" data-testid="history-notice" className="mt-2 text-sm font-medium">{notice}</p>
        <p role="status" data-testid="history-status" className="mt-2 text-sm text-slate-600">{status}</p>
        {request.error && <LoadError error={request.error} retry={request.reload} returnTo={path} />}
        {data && data.total === 0 && !filtered && <p className="mt-3"><Link href="/dashboard/cards" prefetch={false} className={linkClass}>Find cards to add</Link></p>}
        {data && data.transactions.length > 0 && (
          <ul className="mt-5 space-y-3">
            {data.transactions.map(item => <Row key={item.id} item={item} userId={userId} done={deleted} />)}
          </ul>
        )}
        {data && !request.loading && data.total > 0 && <Pager page={state.page} pages={pages} turn={page => { go({ page }); heading.current?.focus(); }} />}
        {path !== HISTORY_PATH && data?.total === 0 && <p className="mt-3"><Link href={HISTORY_PATH} prefetch={false} className={linkClass}>Show all transactions</Link></p>}
      </section>
    </>
  );
}
