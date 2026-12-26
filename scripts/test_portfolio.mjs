// React DOM/jsdom tests exercise the dashboard, holding and history pages, the trade form
// and response checks.
// Next navigation, Link, cookies and the server-only marker are mocked in the
// temporary module graph; the browser test exercises actual Next routing.
import ts from 'typescript';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { test, after, afterEach } from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';

const directory = await realpath(await mkdtemp(join(tmpdir(), 'pokefolio-portfolio-')));
const prefix = pathToFileURL(`${directory}/`).href;
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
await symlink(resolve('node_modules'), join(directory, 'node_modules'));
for (const file of ['lib/auth/events.ts', 'lib/auth/types.ts', 'lib/auth/server.ts', 'lib/auth/redirect.ts', 'lib/auth/protected.ts',
  'lib/api/client.ts', 'lib/api/errors.ts', 'lib/api/auth.ts', 'lib/api/cards.ts', 'lib/api/portfolio.ts', 'lib/api/backend-origin.ts',
  'lib/cards/search.ts', 'lib/cards/image.ts', 'lib/portfolio/view.ts', 'lib/portfolio/format.ts', 'proxy.ts',
  'components/auth/auth-provider.tsx', 'components/auth/logout-button.tsx', 'components/navigation/brand.tsx', 'components/navigation/authenticated-navigation.tsx',
  'components/dashboard/use-protected-session.ts', 'components/dashboard/dashboard-shell.tsx', 'components/dashboard/dashboard-loading.tsx',
  'components/dashboard/session-error.tsx', 'components/dashboard/authenticated-dashboard.tsx',
  'components/cards/card-detail.tsx', 'components/cards/card-image.tsx', 'components/cards/use-card-request.ts', 'components/cards/styles.ts',
  'components/portfolio/use-portfolio-request.ts', 'components/portfolio/shared.tsx', 'components/portfolio/dashboard-portfolio.tsx',
  'components/portfolio/trade-form.tsx', 'components/portfolio/card-trade-provider.tsx', 'components/portfolio/holding-view.tsx',
  'components/portfolio/history-view.tsx', 'components/portfolio/authenticated-portfolio.tsx',
  'app/(portfolio)/dashboard/holdings/[cardId]/page.tsx', 'app/(portfolio)/dashboard/transactions/page.tsx']) {
  const source = await readFile(`src/${file}`, 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const destination = join(directory, file.replace(/\.tsx?$/, '.js'));
  await mkdir(join(destination, '..'), { recursive: true });
  await writeFile(destination, output);
}
await writeFile(join(directory, 'navigation.js'), `
import { useSyncExternalStore } from 'react';
export const replacements = []; export const listeners = new Set();
const router = { replace: path => replacements.push(path), refresh: () => {} };
export function useRouter() { return router; }
const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
export function useSearchParams() {
  return new URLSearchParams(useSyncExternalStore(subscribe, () => window.location.search));
}
export function redirect(path) { throw Object.assign(new Error('redirect'), { destination: path }); }
`);
await writeFile(join(directory, 'link.js'), `
import { createElement } from 'react';
export default function Link(props) {
  const attributes = { ...props }; delete attributes.prefetch;
  return createElement('a', attributes);
}
`);
await writeFile(join(directory, 'headers.js'), `
let value; let sent = new Map();
export function setCookie(next) { value = next; }
export function setHeaders(next) { sent = new Map(Object.entries(next)); }
export async function cookies() { return { get: name => name === 'pokefolio_session' && value ? { value } : undefined }; }
export async function headers() { return sent; }
`);
await writeFile(join(directory, 'server.js'), `
export async function connection() {}
export const NextResponse = { next: init => init };
`);
await writeFile(join(directory, 'server-only.js'), 'export {};');
const mocks = { 'server-only': 'server-only.js', 'next/headers': 'headers.js', 'next/server': 'server.js', 'next/navigation': 'navigation.js', 'next/link': 'link.js' };
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(prefix)) {
    if (mocks[specifier]) return { url: new URL(mocks[specifier], prefix).href, shortCircuit: true };
    if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return nextResolve(`${specifier}.js`, context);
  }
  return nextResolve(specifier, context);
} });
const load = path => import(new URL(path, prefix));
const { replacements, listeners } = await load('navigation.js');
const { setCookie, setHeaders } = await load('headers.js');
const view = await load('lib/portfolio/view.js');
const format = await load('lib/portfolio/format.js');
const portfolioApi = await load('lib/api/portfolio.js');
const { safeReturnPath, RETURN_PATH_HEADER } = await load('lib/auth/redirect.js');
const { requireProtectedSession } = await load('lib/auth/protected.js');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/dashboard' });
const originalFetch = globalThis.fetch;
const originalFormData = globalThis.FormData;
globalThis.window = dom.window; globalThis.document = dom.window.document;
globalThis.FormData = dom.window.FormData; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const pushState = dom.window.history.pushState.bind(dom.window.history);
dom.window.history.pushState = (state, title, url) => { pushState(state, title, url); listeners.forEach(listener => listener()); };
const { createRoot } = await import('react-dom/client');
const { AuthProvider } = await load('components/auth/auth-provider.js');
const { DashboardShell } = await load('components/dashboard/dashboard-shell.js');
const { AuthenticatedDashboard } = await load('components/dashboard/authenticated-dashboard.js');
const { DashboardPortfolio } = await load('components/portfolio/dashboard-portfolio.js');
const { HoldingView } = await load('components/portfolio/holding-view.js');
const { HistoryView } = await load('components/portfolio/history-view.js');
const { CardDetailView } = await load('components/cards/card-detail.js');
const { CardTradeProvider } = await load('components/portfolio/card-trade-provider.js');
const { HoldingSession } = await load('app/(portfolio)/dashboard/holdings/[cardId]/page.js');
const { HistorySession } = await load('app/(portfolio)/dashboard/transactions/page.js');
const { proxy, config } = await load('proxy.js');

const user = { id: '12345678-1234-1234-1234-123456789abc', email: 'portfolio@example.com', created_at: '2026-12-23T12:00:00Z' };
const api = `/api/users/${user.id}`;
const trade = (more = {}) => ({ id: 't1', card_id: 'card1', type: 'BUY', quantity: 2, price_per_unit: '75.00', printing: 'holofoil',
  traded_on: '2026-12-05', card_name: 'Testmon', set_name: 'Beta Set', card_number: '4', ...more });
const position = (more = {}) => ({ card_id: 'card1', card_name: 'Testmon', card_number: '4', set_name: 'Beta Set', image_url: null,
  printing: 'holofoil', quantity: 2, average_cost: '78.33', cost: '156.67', realized_profit: '21.67', market_price: '100.00',
  value: '200.00', unrealized_profit: '43.33', price_updated_at: '2026-12-20T23:30:00Z', ...more });
const totals = (more = {}) => ({ value: '200.00', priced_cost: '156.67', unrealized_profit: '43.33', realized_profit: '-3.50', unpriced_count: 0, unpriced_cost: '0.00', ...more });
const portfolio = (more = {}) => ({ totals: totals(), holdings: [position()], page: 1, page_size: 24, total: 1, owned_count: 1, sets: [{ id: 'setb', name: 'Beta Set' }], ...more });
const nothing = portfolio({ totals: totals({ realized_profit: '0.00' }), holdings: [], total: 0, owned_count: 0, sets: [] });
const holding = (more = {}) => ({ card_id: 'card1', card_name: 'Testmon', card_number: '4', set_name: 'Beta Set', image_url: null,
  last_checked_at: null, known_printings: ['holofoil', 'normal'], holdings: [{ ...position(), transactions: [trade()] }], ...more });
const cardDetail = { id: 'card1', name: 'Testmon', number: '4', set_id: 'setb', set_name: 'Beta Set', image_url: null, image_large_url: null,
  card_type: null, types: [], rarity: null, hp: null, artist: null, last_checked_at: null, data_source: null, stale: false,
  prices: [{ source: 's', currency: 'USD', printing: 'holofoil', low: null, mid: null, high: null, market: '101.25', updated_at: null }] };
const history = (items = [trade()], more = {}) => ({ transactions: items, total: items.length, limit: 20, offset: 0, ...more });

let root; let container; let calls = []; let routes = {};
/** Routes are keyed by "METHOD path"; a value is data, a Response, or a function. */
function serve(overrides = {}) {
  routes = overrides;
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method ?? 'GET';
    calls.push({ method, url, body: options.body && JSON.parse(options.body) });
    const value = routes[`${method} ${url}`] ?? routes[`${method} ${url.split('?')[0]}`];
    assert.ok(value !== undefined, `Unexpected request ${method} ${url}`);
    const answer = typeof value === 'function' ? await value(url) : value;
    return answer instanceof Response ? answer.clone() : Response.json(answer);
  };
}
const sent = (method, path) => calls.filter(call => call.method === method && call.url.split('?')[0] === path);
const failure = status => Response.json({ detail: 'secret-backend-message' }, { status });
const signedIn = child => React.createElement(AuthProvider, { initialState: { status: 'authenticated', user, error: null } }, child);
async function render(tree) {
  if (!root) { container = document.createElement('div'); document.body.append(container); root = createRoot(container); }
  await act(async () => root.render(React.createElement(React.StrictMode, null, tree)));
}
async function at(path, component, props) {
  dom.window.history.replaceState(null, '', path);
  await render(signedIn(React.createElement(component, props)));
}
const dashboard = (query = '', props) => at(`/dashboard${query}`, DashboardPortfolio, props);
const holdingView = () => at('/dashboard/holdings/card1', HoldingView, { cardId: 'card1' });
const historyView = (query = '') => at(`/dashboard/transactions${query}`, HistoryView);
const text = () => container.textContent;
const byLabel = label => [...container.querySelectorAll('label')].find(node => node.textContent === label).control;
const button = name => [...container.querySelectorAll('button')].find(node => node.textContent === name);
const press = async name => act(async () => button(name).click());
async function set(label, value) {
  const input = byLabel(label);
  const type = input.tagName === 'SELECT' ? dom.window.HTMLSelectElement : dom.window.HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(type.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new dom.window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
}
const options = label => [...byLabel(label).options].map(option => option.textContent);
const submit = async selector => act(async () => container.querySelector(selector).dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));
const save = () => submit('form:not([role="search"])');
const visit = async path => act(async () => { dom.window.history.replaceState(null, '', path); listeners.forEach(listener => listener()); });

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  root = undefined; container?.remove(); globalThis.fetch = originalFetch; setCookie(undefined); setHeaders({});
  calls = []; replacements.length = 0;
  delete document.visibilityState;
});
after(async () => {
  hooks.deregister(); dom.window.close(); globalThis.FormData = originalFormData;
  await rm(directory, { recursive: true, force: true });
});

test('dashboard and history addresses keep only known values and survive sign-in', () => {
  const state = view.parseDashboard(new URLSearchParams('q=%20Fire%20%23%25%20&set=name%3AOld+Set&sort=profit&order=asc&page=3&next=https://evil.example'));
  assert.deepEqual(state, { q: 'Fire', set: 'name:Old Set', sort: 'profit', order: 'asc', page: 3 });
  assert.deepEqual(view.parseDashboard({ sort: 'x', order: 'x', page: '-1' }), { q: '', set: '', sort: 'value', order: 'desc', page: 1 });
  assert.equal(view.dashboardPath(view.parseDashboard({})), '/dashboard');
  const filters = view.parseHistory({ q: 'Poké & co', type: 'SELL', card: 'card1', from: '2026-02-30', to: '2026-03-01', page: '2' });
  assert.deepEqual(filters, { q: 'Poké & co', type: 'SELL', card: 'card1', from: '', to: '2026-03-01', page: 2 });
  assert.equal(view.historyQuery(filters), 'q=Pok%C3%A9+%26+co&type=SELL&card_id=card1&to=2026-03-01&limit=20&offset=20');
  for (const path of [view.dashboardPath(state), view.historyPath(filters), view.holdingPath('a.b_c-1')]) assert.equal(safeReturnPath(path), path);
});

test('amounts are shown as sent, with words for profit and loss and no date shift', () => {
  assert.equal(format.money(null), 'Unavailable'); assert.equal(format.money('0.00'), '$0.00'); assert.equal(format.profit(null), 'Unavailable');
  assert.equal(format.profit('43.33'), '+$43.33 profit'); assert.equal(format.profit('-3.50'), '-$3.50 loss'); assert.equal(format.profit('0.00'), '$0.00 no change');
  const zone = process.env.TZ;
  for (const name of ['Pacific/Honolulu', 'Pacific/Kiritimati']) {
    process.env.TZ = name;
    assert.equal(format.day('2026-12-05'), 'Dec 5, 2026', name);
    assert.equal(format.localToday(new Date(2026, 0, 2, 23, 59)), '2026-01-02', name);
  }
  if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
});

test('portfolio responses are validated before use', async () => {
  for (const bad of [{}, portfolio({ totals: totals({ value: 5 }) }), portfolio({ holdings: [position({ cost: null })] })]) {
    serve({ [`GET ${api}/portfolio`]: bad });
    await assert.rejects(portfolioApi.getPortfolio(user.id, ''), error => error.kind === 'invalid-response');
  }
  serve({ [`POST ${api}/transactions`]: Response.json({ detail: [{ loc: ['body', 'traded_on'], msg: 'secret' }] }, { status: 422 }) });
  await assert.rejects(portfolioApi.createTransaction(user.id, {}), error => error.fieldErrors.traded_on[0] === 'The date can’t be in the future');
});

test('the dashboard address reaches the session gate, so sign-in returns to the same view', async () => {
  assert.equal(config.matcher, '/dashboard');
  const { request } = proxy({ headers: new Headers({ [RETURN_PATH_HEADER]: '/elsewhere' }), nextUrl: new URL('http://localhost/dashboard?sort=name&q=a&_rsc=x') });
  assert.equal(request.headers.get(RETURN_PATH_HEADER), '/dashboard?q=a&sort=name');
  for (const [header, expected] of [['/dashboard?q=a&page=2', '/dashboard?q=a&page=2'], ['https://evil.example', '/dashboard']]) {
    setHeaders({ [RETURN_PATH_HEADER]: header });
    await assert.rejects(requireProtectedSession(), error => error.destination === `/login?${new URLSearchParams({ next: expected })}`);
  }
});

test('signed-out visitors to the holding and history pages are sent to login with their address', async () => {
  globalThis.fetch = async () => assert.fail('Missing cookie should not fetch');
  for (const [operation, path] of [
    [() => HoldingSession({ params: Promise.resolve({ cardId: 'card1' }) }), '/dashboard/holdings/card1'],
    [() => HistorySession({ searchParams: Promise.resolve({ q: 'a', page: '2' }) }), '/dashboard/transactions?q=a&page=2'],
  ]) {
    const element = await operation();
    await assert.rejects(element.type(element.props), error => error.destination === `/login?${new URLSearchParams({ next: path })}`);
  }
});

test('the server shows the empty dashboard only when it knows there are no transactions', async () => {
  setCookie('valid');
  for (const [answer, empty] of [[{ total: 0 }, true], [{ total: 2 }, false], [null, false]]) {
    globalThis.fetch = async url => String(url).endsWith('/auth/me') ? Response.json(user) :
      answer ? Response.json(answer) : new Response(null, { status: 500 });
    const tree = await AuthenticatedDashboard();
    const children = [tree.props.children.props.children].flat();
    assert.equal(children.at(-1).props.initiallyEmpty, empty);
  }
});

test('the dashboard shows server totals, unavailable prices and what was left out', async () => {
  serve({ [`GET ${api}/portfolio`]: portfolio({
    totals: totals({ unpriced_count: 1, unpriced_cost: '9.00' }), total: 2, owned_count: 2,
    holdings: [position(), position({ printing: null, market_price: null, value: null, unrealized_profit: null, price_updated_at: null })],
  }) });
  await dashboard();
  for (const expected of ['$200.00', '$156.67', '+$43.33 profit', '-$3.50 loss', '1 holding has no market price', '$9.00', 'Not specified', 'Unavailable', 'as of Dec 20, 2026']) {
    assert.ok(text().includes(expected), expected);
  }
  assert.equal(text().includes('$0.00'), false);
});

test('an empty portfolio, a failed load and a retry are explained', async () => {
  serve({ [`GET ${api}/portfolio`]: failure(500) });
  await dashboard();
  assert.match(text(), /couldn’t load your portfolio/); assert.equal(text().includes('secret'), false);
  serve({ [`GET ${api}/portfolio`]: nothing });
  await press('Try again');
  assert.match(text(), /Your portfolio starts here/);
  assert.equal(container.querySelector('a').getAttribute('href'), '/dashboard/cards');
});

test('search, set, sort and page go into the address, and Back follows it', async () => {
  serve({ [`GET ${api}/portfolio`]: portfolio({ total: 30 }) });
  await dashboard();
  await set('Search holdings', 'mon'); await submit('form[role="search"]');
  await set('Set', 'setb'); await set('Sort by', 'name'); await set('Order', 'asc');
  await press('Next');
  assert.equal(window.location.search, '?q=mon&set=setb&sort=name&order=asc&page=2');
  assert.equal(calls.at(-1).url, `${api}/portfolio?q=mon&set=setb&sort=name&order=asc&page=2`);
  await visit('/dashboard?q=old');
  assert.equal(byLabel('Search holdings').value, 'old'); assert.equal(calls.at(-1).url, `${api}/portfolio?q=old`);
  serve({ [`GET ${api}/portfolio`]: portfolio({ holdings: [], total: 0 }) });
  await press('Clear');
  assert.match(text(), /No holdings match your search/);
});

test('a page shown again forgets old numbers until the new answer arrives', async () => {
  let release;
  const tree = mode => signedIn(React.createElement(React.Activity, { mode }, React.createElement(DashboardPortfolio)));
  serve({ [`GET ${api}/portfolio`]: portfolio() });
  dom.window.history.replaceState(null, '', '/dashboard');
  await render(tree('visible'));
  await render(tree('hidden'));
  serve({ [`GET ${api}/portfolio`]: () => new Promise(done => { release = done; }) });
  await render(tree('visible'));
  assert.equal(text().includes('$200.00'), false); assert.match(text(), /Loading your portfolio/);
  await act(async () => release(portfolio({ totals: totals({ value: '300.00' }) })));
  assert.match(text(), /\$300\.00/);
});

test('a session recheck hides the portfolio without breaking or reloading it', async () => {
  let answer;
  serve({ [`GET ${api}/portfolio`]: portfolio(), 'GET /api/auth/me': () => new Promise(done => { answer = done; }) });
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  await at('/dashboard', DashboardShell, { children: React.createElement(DashboardPortfolio) });
  await act(async () => { window.dispatchEvent(new dom.window.Event('focus')); });
  await set('Search holdings', 'typed');
  assert.ok(container.querySelector('.invisible'));
  await act(async () => answer(user));
  assert.equal(byLabel('Search holdings').value, 'typed'); assert.equal(sent('GET', `${api}/portfolio`).filter(call => call.url.includes('typed')).length, 0);
  assert.match(text(), /\$200\.00/);
});

test('a kept page shown again asks for nothing once the session is revoked', async () => {
  const tree = mode => signedIn(React.createElement(React.Activity, { mode },
    React.createElement(DashboardShell, null, React.createElement(DashboardPortfolio))));
  serve({ [`GET ${api}/portfolio`]: portfolio(), 'GET /api/auth/me': failure(401) });
  dom.window.history.replaceState(null, '', '/dashboard');
  await render(tree('visible'));
  await render(tree('hidden'));
  calls = [];
  await render(tree('visible'));
  assert.deepEqual(calls.map(call => call.url), ['/api/auth/me']);
});

test('refresh works in batches until each due card has had one turn, then reloads', async () => {
  const batches = [{ updated: 18, failed: 2, remaining: 7 }, { updated: 7, failed: 0, remaining: 2 }];
  serve({ [`GET ${api}/portfolio`]: portfolio(), [`POST ${api}/portfolio/refresh-prices`]: () => batches.shift() });
  await dashboard(); const before = sent('GET', `${api}/portfolio`).length;
  await press('Refresh prices');
  assert.equal(sent('POST', `${api}/portfolio/refresh-prices`).length, 2);
  assert.match(text(), /Prices updated for 25 cards\. 2 could not be updated/);
  assert.equal(sent('GET', `${api}/portfolio`).length, before + 1);
});

test('refresh cannot loop when cards keep failing or the provider is paused', async () => {
  for (const [name, batch, expected, message] of [
    ['failing', { updated: 0, failed: 20, remaining: 5 }, 2, /could not be updated/],
    ['paused', { updated: 0, failed: 0, remaining: 3 }, 1, /3 not checked yet/],
    ['nothing due', { updated: 0, failed: 0, remaining: 0 }, 1, /No cards were due/],
  ]) {
    calls = [];
    serve({ [`GET ${api}/portfolio`]: portfolio(), [`POST ${api}/portfolio/refresh-prices`]: batch });
    await dashboard(); await press('Refresh prices');
    assert.equal(sent('POST', `${api}/portfolio/refresh-prices`).length, expected, name);
    assert.match(text(), message, name);
    await act(async () => root.unmount()); root = undefined; container.remove();
  }
});

const formRoutes = (more = {}) => ({ [`GET ${api}/portfolio/card1`]: holding(), 'GET /api/cards/card1': cardDetail, ...more });

test('the form sends the local date, shows the price as a hint and reloads the holding', async () => {
  serve(formRoutes({ [`POST ${api}/transactions`]: Response.json({ id: 'new' }, { status: 201 }) }));
  await holdingView(); await press('Buy');
  assert.equal(byLabel('Date').value, format.localToday()); assert.equal(byLabel('Price per card (USD)').value, '');
  assert.match(text(), /Market price: \$101\.25/);
  assert.deepEqual(options('Printing'), ['Holofoil', 'Normal', 'Not specified']);
  await set('Quantity', '3'); await set('Price per card (USD)', '80.5');
  const before = sent('GET', `${api}/portfolio/card1`).length;
  await save();
  assert.deepEqual(sent('POST', `${api}/transactions`)[0].body, { card_id: 'card1', type: 'BUY', quantity: 3, price_per_unit: '80.5', traded_on: format.localToday(), printing: 'holofoil' });
  assert.match(text(), /Transaction saved/); assert.ok(sent('GET', `${api}/portfolio/card1`).length > before);
  assert.equal(document.activeElement, button('Buy'));
});

test('selling offers only owned printings, and bad input never leaves the page', async () => {
  serve(formRoutes());
  await holdingView(); await press('Sell');
  assert.deepEqual(options('Printing'), ['Holofoil (2 owned)']);
  await set('Quantity', '1.5'); await set('Price per card (USD)', '1.234'); await set('Date', '2999-01-01');
  await save();
  for (const label of ['Quantity', 'Price per card (USD)', 'Date']) assert.equal(byLabel(label).getAttribute('aria-invalid'), 'true', label);
  assert.equal(document.activeElement, byLabel('Quantity')); assert.equal(calls.filter(call => call.method === 'POST').length, 0);
});

test('a card never traded can be bought but has nothing to sell', async () => {
  serve(formRoutes({ [`GET ${api}/portfolio/card1`]: failure(404) }));
  await render(signedIn(React.createElement(CardTradeProvider, null,
    React.createElement(CardDetailView, { id: 'card1', backPath: '/dashboard/cards', selfPath: '/dashboard/cards/card1' }))));
  assert.equal(sent('GET', `${api}/portfolio/card1`).length, 0, 'asked only once the form opens');
  await press('Sell');
  assert.match(text(), /don’t own any copies/); assert.equal(button('Save').disabled, true);
  await set('Type', 'BUY');
  assert.deepEqual(options('Printing'), ['Holofoil', 'Not specified']); assert.equal(button('Save').disabled, false);
});

test('refusals are explained and can be corrected', async () => {
  for (const [status, message] of [[409, /don’t own enough copies/], [422, /check the highlighted fields/]]) {
    const answer = status === 409 ? failure(409) : Response.json({ detail: [{ loc: ['body', 'printing'], msg: 'secret' }] }, { status });
    serve(formRoutes({ [`POST ${api}/transactions`]: answer }));
    await holdingView(); await press('Sell'); await set('Price per card (USD)', '1'); await save();
    assert.match(container.querySelector('[role="alert"]').textContent, message);
    assert.equal(button('Save').disabled, false); assert.equal(text().includes('secret'), false);
    if (status === 422) assert.match(text(), /isn’t known for the card/);
    await act(async () => root.unmount()); root = undefined; container.remove();
  }
});

test('double submits are blocked, and an unconfirmed save is never repeated', async () => {
  let reject;
  serve(formRoutes({ [`POST ${api}/transactions`]: () => new Promise((_, fail) => { reject = fail; }) }));
  await holdingView(); await press('Buy'); await set('Price per card (USD)', '1');
  await save(); await save();
  assert.equal(sent('POST', `${api}/transactions`).length, 1); assert.equal(button('Saving…').getAttribute('aria-disabled'), 'true');
  await act(async () => reject(new TypeError('offline')));
  assert.match(text(), /may have been saved/); assert.equal(button('Save').getAttribute('aria-disabled'), 'true');
  await save();
  assert.equal(sent('POST', `${api}/transactions`).length, 1);
  assert.ok(container.querySelector('a[href="/dashboard/transactions?card=card1"]'));
});

test('while a save is pending the form cannot be closed or replaced on either page', async () => {
  const card = () => render(signedIn(React.createElement(CardTradeProvider, null,
    React.createElement(CardDetailView, { id: 'card1', backPath: '/dashboard/cards', selfPath: '/dashboard/cards/card1' }))));
  for (const [name, open] of [['card', card], ['holding', holdingView]]) {
    calls = [];
    let reject;
    serve(formRoutes({ [`POST ${api}/transactions`]: () => new Promise((_, fail) => { reject = fail; }) }));
    await open(); await press('Buy'); await set('Price per card (USD)', '1');
    button('Save').focus(); await save();
    assert.equal(document.activeElement, button('Saving…'), name);
    for (const other of ['Cancel', 'Sell', 'Buy']) {
      assert.equal(button(other).getAttribute('aria-disabled'), 'true', `${name} ${other}`);
      await press(other);
    }
    assert.match(text(), /Record a purchase/, name); assert.equal(byLabel('Price per card (USD)').value, '1', name);
    await save();
    assert.equal(sent('POST', `${api}/transactions`).length, 1, name);
    await act(async () => reject(new TypeError('offline')));
    assert.match(text(), /may have been saved/, name);
    for (const other of ['Cancel', 'Sell', 'Buy']) assert.equal(button(other).hasAttribute('aria-disabled'), false, `${name} ${other}`);
    await press('Cancel');
    assert.equal(container.querySelector('form'), null, name); assert.equal(document.activeElement, button('Buy'), name);
    await act(async () => root.unmount()); root = undefined; container.remove();
  }
});

test('a kept page left during a save still holds the same form when shown again', async () => {
  serve(formRoutes({ [`POST ${api}/transactions`]: () => new Promise(() => {}) }));
  const tree = mode => signedIn(React.createElement(React.Activity, { mode }, React.createElement(HoldingView, { cardId: 'card1' })));
  await render(tree('visible'));
  await press('Buy'); await set('Price per card (USD)', '1'); await save();
  await render(tree('hidden'));
  await render(tree('visible'));
  assert.ok(button('Saving…')); await press('Sell'); await save();
  assert.match(text(), /Record a purchase/); assert.equal(sent('POST', `${api}/transactions`).length, 1);
});

test('an unconfirmed save reloads the holding without resubmitting and keeps the message', async () => {
  for (const [name, reloaded, shown] of [
    ['reload succeeds', holding({ holdings: [{ ...position({ quantity: 7 }), transactions: [trade()] }] }), /Quantity7/],
    ['reload fails', failure(500), /may be out of date/],
  ]) {
    calls = [];
    serve(formRoutes({ [`POST ${api}/transactions`]: () => {
      routes[`GET ${api}/portfolio/card1`] = reloaded;
      return failure(502);
    } }));
    await holdingView(); await press('Buy'); await set('Price per card (USD)', '1');
    const before = sent('GET', `${api}/portfolio/card1`).length;
    await save();
    assert.equal(sent('GET', `${api}/portfolio/card1`).length, before + 1, name);
    assert.equal(sent('POST', `${api}/transactions`).length, 1, name);
    assert.match(text(), /may have been saved/, name); assert.match(text(), shown, name);
    await act(async () => root.unmount()); root = undefined; container.remove();
  }
});

test('the holding page shows each printing with its transactions, or that there is none', async () => {
  serve(formRoutes({ [`GET ${api}/portfolio/card1`]: holding({ holdings: [
    { ...position(), transactions: [trade()] },
    { ...position({ printing: null, quantity: 0, average_cost: null, market_price: null, value: '0.00', unrealized_profit: '0.00' }), transactions: [trade({ id: 't2', printing: null, type: 'SELL' })] },
  ] }) }));
  await holdingView();
  assert.deepEqual([...container.querySelectorAll('h2')].map(node => node.textContent), ['Holofoil', 'Not specified']);
  assert.match(text(), /Buy 2 × Testmon \(Holofoil\) at \$75\.00 each on Dec 5, 2026/); assert.match(text(), /\+\$21\.67 profit/);
  await act(async () => root.unmount()); root = undefined; container.remove();
  serve({ [`GET ${api}/portfolio/card1`]: failure(404) });
  await holdingView();
  assert.match(text(), /No holding found/);
});

test('history filters and pages use the address', async () => {
  serve({ [`GET ${api}/portfolio/history`]: history([trade()], { total: 45 }) });
  await historyView('?card=card1');
  await set('Type', 'SELL'); await set('From date', '2026-01-01'); await submit('form');
  await press('Next');
  assert.equal(window.location.search, '?type=SELL&card=card1&from=2026-01-01&page=2');
  assert.equal(calls.at(-1).url, `${api}/portfolio/history?type=SELL&card_id=card1&from=2026-01-01&limit=20&offset=20`);
  serve({ [`GET ${api}/portfolio/history`]: history([]) });
  await press('Clear');
  assert.match(text(), /You have no transactions yet/);
});

test('delete asks first, manages focus and reports a refusal or success', async () => {
  serve({ [`GET ${api}/portfolio/history`]: history(), [`DELETE ${api}/transactions/t1`]: failure(409) });
  await historyView();
  const opener = () => container.querySelector('li button');
  await act(async () => opener().click());
  const dialog = container.querySelector('[role="alertdialog"]');
  assert.match(dialog.textContent, /Buy 2 × Testmon/); assert.equal(document.activeElement, button('Cancel'));
  await press('Cancel');
  assert.equal(document.activeElement, opener()); assert.equal(sent('DELETE', `${api}/transactions/t1`).length, 0);
  await act(async () => opener().click()); await press('Delete transaction');
  assert.match(text(), /later sales depend/);
  serve({ [`GET ${api}/portfolio/history`]: history([]), [`DELETE ${api}/transactions/t1`]: new Response(null, { status: 204 }) });
  await act(async () => opener().click()); await press('Delete transaction');
  assert.match(text(), /Transaction deleted/); assert.match(text(), /You have no transactions yet/);
  assert.equal(document.activeElement.textContent, 'Transactions');
});

test('an ended session goes to login and returns to the same view', async () => {
  serve({ [`GET ${api}/portfolio/history`]: failure(401) });
  await historyView('?q=a');
  assert.deepEqual([...new Set(replacements)], [`/login?${new URLSearchParams({ next: '/dashboard/transactions?q=a' })}`]);
});
