// React DOM/jsdom tests of sealed products: search views, trading, opening and pulled
// cards, the All/Cards/Sealed switch, history and response checks.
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

const directory = await realpath(await mkdtemp(join(tmpdir(), 'pokefolio-sealed-')));
const prefix = pathToFileURL(`${directory}/`).href;
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
await symlink(resolve('node_modules'), join(directory, 'node_modules'));
for (const file of ['lib/auth/events.ts', 'lib/auth/types.ts', 'lib/auth/server.ts', 'lib/auth/redirect.ts', 'lib/auth/protected.ts', 'lib/api/client.ts', 'lib/api/errors.ts', 'lib/api/auth.ts', 'lib/api/cards.ts', 'lib/api/portfolio.ts', 'lib/api/sealed.ts', 'lib/api/backend-origin.ts', 'lib/cards/search.ts', 'lib/cards/image.ts', 'lib/sealed/search.ts', 'lib/portfolio/view.ts', 'lib/portfolio/format.ts', 'lib/analytics/view.ts', 'components/auth/auth-provider.tsx', 'components/cards/card-search.tsx', 'components/cards/card-image.tsx', 'components/cards/use-card-request.ts', 'components/cards/styles.ts', 'components/portfolio/use-portfolio-request.ts', 'components/portfolio/shared.tsx', 'components/portfolio/dashboard-portfolio.tsx', 'components/portfolio/history-view.tsx', 'components/portfolio/analytics-view.tsx', 'components/portfolio/analytics-charts.tsx', 'components/portfolio/analytics-table.tsx', 'components/sealed/catalog.tsx', 'components/sealed/trade.tsx', 'components/sealed/product.tsx', 'components/sealed/holding.tsx']) {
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
const view = await load('lib/portfolio/view.js');
const analytics = await load('lib/analytics/view.js');
const sealedSearch = await load('lib/sealed/search.js');
const cardSearch = await load('lib/cards/search.js');
const sealedApi = await load('lib/api/sealed.js');
const portfolioApi = await load('lib/api/portfolio.js');
const { safeReturnPath } = await load('lib/auth/redirect.js');
const { allowedImage } = await load('lib/cards/image.js');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/dashboard' });
const originalFetch = globalThis.fetch;
globalThis.window = dom.window; globalThis.document = dom.window.document;
globalThis.FormData = dom.window.FormData; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const pushState = dom.window.history.pushState.bind(dom.window.history);
dom.window.history.pushState = (state, title, url) => { pushState(state, title, url); listeners.forEach(listener => listener()); };
const { createRoot } = await import('react-dom/client');
const { AuthProvider } = await load('components/auth/auth-provider.js');
const { Catalog } = await load('components/sealed/catalog.js');
const { SealedProductView } = await load('components/sealed/product.js');
const { SealedHoldingView } = await load('components/sealed/holding.js');
const { DashboardPortfolio } = await load('components/portfolio/dashboard-portfolio.js');
const { HistoryView } = await load('components/portfolio/history-view.js');
const { AnalyticsView } = await load('components/portfolio/analytics-view.js');

const user = { id: '12345678-1234-1234-1234-123456789abc', email: 'sealed@example.com', created_at: '2026-12-23T12:00:00Z' };
const api = `/api/users/${user.id}`;
const trades = `${api}/portfolio/transactions`;
const product = (more = {}) => ({ id: 'box', name: 'Test Booster Box', type: 'Booster Box', set_id: null, set_name: 'Test Set', image_url: null,
  market_price: '120.00', price_updated_at: '2026-12-20T20:00:00Z', ...more });
const detail = { ...product(), currency: 'USD', source: 'synthmarket', low_price: null, mid_price: null, high_price: null, checked_at: null };
const found = (products = [product()], more = {}) => ({ products, page: 1, page_size: 24, total: products.length, first_download_complete: true, ...more });
const lists = { sets: [{ id: 'name:Test Set', name: 'Test Set' }], types: ['Booster Box', 'Tin'], first_download_complete: true };
const entry = (more = {}) => ({ id: 't1', card_id: null, kind: 'sealed', sealed_product_id: 'box', product_type: 'Booster Box', type: 'BUY', quantity: 2,
  price_per_unit: '100.00', printing: null, traded_on: '2026-12-05', card_name: 'Test Booster Box', set_name: 'Test Set', card_number: '', opened_from: null, ...more });
const opening = entry({ id: 'open1', type: 'OPEN', quantity: 1, price_per_unit: '0.00', traded_on: '2026-12-06' });
const pulled = entry({ id: 'p1', card_id: 'card1', kind: 'card', sealed_product_id: null, product_type: null, quantity: 1, price_per_unit: '0.00',
  printing: 'holofoil', card_name: 'Testmon', card_number: '4', traded_on: '2026-12-06', opened_from: 'open1' });
const position = (more = {}) => ({ kind: 'sealed', card_id: null, sealed_product_id: 'box', product_type: 'Booster Box', card_name: 'Test Booster Box',
  card_number: '', set_name: 'Test Set', image_url: null, printing: null, quantity: 1, average_cost: '100.00', cost: '100.00', realized_profit: '-100.00',
  market_price: '120.00', value: '120.00', unrealized_profit: '20.00', price_updated_at: '2026-12-20T20:00:00Z', ...more });
const holding = (pulls = []) => ({ holding: position(), transactions: [opening, entry()], openings: [{ transaction_id: 'open1', traded_on: '2026-12-06',
  quantity: 1, cost: '100.00', pulls: pulls.map(item => ({ ...item, market_price: '30.00', value: '30.00' })), pulls_value: pulls.length ? '30.00' : '0.00',
  unpriced_pulls: 0, result: pulls.length ? '-70.00' : '-100.00' }] });
const cards = { cards: [{ id: 'card1', name: 'Testmon', number: '4', set_id: 'setb', set_name: 'Beta Set', image_url: null }], page: 1, page_size: 24, total: 1, has_more: false, stale: false, incomplete: false };
const card = { ...cards.cards[0], image_large_url: null, card_type: null, types: [], rarity: null, hp: null, artist: null, last_checked_at: null, data_source: null, stale: false,
  prices: [{ source: 's', currency: 'USD', printing: 'holofoil', low: null, mid: null, high: null, market: '30.00', updated_at: null }] };
const totals = value => ({ value, priced_cost: '100.00', unrealized_profit: '20.00', realized_profit: '-100.00', unpriced_count: 0, unpriced_cost: '0.00' });
const portfolio = (value, holdings = [position()]) => ({ totals: totals(value), holdings, page: 1, page_size: 24, total: holdings.length, owned_count: holdings.length, sets: [] });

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
const saved = () => Response.json({ id: 'new' }, { status: 201 });
async function at(path, component, props) {
  dom.window.history.replaceState(null, '', path);
  if (!root) { container = document.createElement('div'); document.body.append(container); root = createRoot(container); }
  await act(async () => root.render(React.createElement(React.StrictMode, null,
    React.createElement(AuthProvider, { initialState: { status: 'authenticated', user, error: null } }, React.createElement(component, props)))));
}
const productPage = () => at('/dashboard/sealed/box', SealedProductView, { id: 'box', backPath: '/dashboard/cards?kind=sealed', selfPath: '/dashboard/sealed/box' });
const holdingPage = () => at('/dashboard/holdings/sealed/box', SealedHoldingView, { sealedId: 'box' });
const text = () => container.textContent;
const byLabel = label => [...container.querySelectorAll('label')].find(node => node.textContent === label).control;
const button = name => [...container.querySelectorAll('button')].find(node => node.textContent === name || node.textContent.startsWith(`${name} to `));
const press = async name => act(async () => button(name).click());
const choose = async label => act(async () => byLabel(label).click());
async function set(label, value) {
  const input = byLabel(label);
  const type = input.tagName === 'SELECT' ? dom.window.HTMLSelectElement : dom.window.HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(type.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new dom.window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
}
const submit = async selector => act(async () => container.querySelector(selector).dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));
const save = () => submit('form:not([role="search"])');
const reset = async () => { if (root) await act(async () => root.unmount()); root = undefined; container?.remove(); calls = []; };

afterEach(async () => { await reset(); globalThis.fetch = originalFetch; replacements.length = 0; });
after(async () => { hooks.deregister(); dom.window.close(); await rm(directory, { recursive: true, force: true }); });

test('the view is part of an address only when it is cards or sealed', () => {
  assert.deepEqual(view.parseDashboard({ kind: 'all' }), view.parseDashboard({}));
  assert.equal(view.dashboardPath(view.parseDashboard({ kind: 'sealed', q: 'a' })), '/dashboard?kind=sealed&q=a');
  assert.equal(view.historyPath(view.parseHistory({ kind: 'card', type: 'OPEN' })), '/dashboard/transactions?kind=card&type=OPEN');
  assert.equal(analytics.analyticsPath(analytics.parseAnalytics({ kind: 'sealed' })), '/dashboard/analytics?kind=sealed');
  assert.equal(analytics.performanceQuery(analytics.parseAnalytics({ kind: 'card' }), 'UTC'), 'range=1y&tz=UTC&kind=card');
  const cardsOnly = cardSearch.parseSearch({ q: 'ab', kind: 'card' });
  assert.equal(cardSearch.searchPath(cardsOnly), '/dashboard/cards?kind=card&q=ab');
  assert.equal(cardSearch.searchQuery(cardsOnly), 'q=ab', 'the card API is never sent the view');
  const state = sealedSearch.parseSealedSearch({ q: ' Box %# ', set: 'name:Old Set', type: 'Tin', page: '2' });
  assert.deepEqual(state, { q: 'Box', set: 'name:Old Set', type: 'Tin', page: 2 });
  for (const path of [sealedSearch.sealedSearchPath(state), sealedSearch.sealedProductPath('box', state), view.sealedHoldingPath('box')]) assert.equal(safeReturnPath(path), path);
  assert.equal(view.itemPath(position()), '/dashboard/holdings/sealed/box');
  for (const id of ['filters', '..', 'a/b', '']) assert.equal(sealedSearch.isProductId(id), false, id);
});

test('rows without a kind are cards, and malformed sealed rows are refused', async () => {
  const asCard = { ...position(), kind: undefined, card_id: 'card1', sealed_product_id: undefined };
  serve({ [`GET ${api}/portfolio`]: portfolio('1.00', [asCard]) });
  await portfolioApi.getPortfolio(user.id, '');
  for (const bad of [position({ sealed_product_id: null }), position({ card_id: 'card1' }), { ...asCard, card_id: null }]) {
    serve({ [`GET ${api}/portfolio`]: portfolio('1.00', [bad]) });
    await assert.rejects(portfolioApi.getPortfolio(user.id, ''), error => error.kind === 'invalid-response');
  }
  serve({ 'GET /api/sealed': found([product({ market_price: 5 })]) });
  await assert.rejects(sealedApi.searchSealed(''), error => error.kind === 'invalid-response');
});

test('sealed images load only from their own secure host, beside the card host', () => {
  const before = [process.env.NEXT_PUBLIC_CARD_IMAGE_HOST, process.env.NEXT_PUBLIC_SEALED_IMAGE_HOST];
  process.env.NEXT_PUBLIC_CARD_IMAGE_HOST = 'cards.example.test'; process.env.NEXT_PUBLIC_SEALED_IMAGE_HOST = 'sealed.example.test';
  for (const host of ['cards', 'sealed']) assert.equal(allowedImage(`https://${host}.example.test/1.jpg`), `https://${host}.example.test/1.jpg`);
  for (const url of ['http://sealed.example.test/1.jpg', 'https://user@sealed.example.test/1.jpg', 'https://other.example.test/1.jpg']) assert.equal(allowedImage(url), null, url);
  [process.env.NEXT_PUBLIC_CARD_IMAGE_HOST, process.env.NEXT_PUBLIC_SEALED_IMAGE_HOST] = before;
});

test('the search page shows all, cards or sealed, and each source can fail alone', async () => {
  const card = { 'GET /api/cards/sets': { sets: [], stale: false, incomplete: false }, 'GET /api/cards/filters': { rarities: [], categories: [], types: [], stale: false, incomplete: false }, 'GET /api/cards': cards };
  serve({ ...card, 'GET /api/sealed': found([1, 2, 3, 4, 5].map(n => product({ id: `box${n}`, name: `Box ${n}` }))) });
  await at('/dashboard/cards?q=te', Catalog);
  assert.equal(container.querySelectorAll('section[aria-label="Search results"] li').length, 6);
  assert.equal(container.querySelectorAll('section[aria-label="Sealed products"]').length, 0);
  assert.equal(sent('GET', '/api/sealed')[0].url, '/api/sealed?q=te');
  await reset(); serve({ ...card, 'GET /api/sealed': failure(500) });
  await at('/dashboard/cards?q=te', Catalog);
  assert.match(text(), /Testmon/); assert.ok(container.querySelector('[role="alert"]'));
  await reset(); serve({ 'GET /api/cards/sets': failure(500), 'GET /api/cards/filters': failure(500), 'GET /api/cards': failure(503), 'GET /api/sealed': found() });
  await at('/dashboard/cards?q=te', Catalog);
  assert.match(text(), /Test Booster Box/); assert.match(text(), /Card data is temporarily unavailable/);
  await reset(); serve({ ...card, 'GET /api/sealed': found() });
  await at('/dashboard/cards?kind=card&q=te', Catalog);
  assert.equal(sent('GET', '/api/sealed').length, 0);
  await press('Clear');
  assert.equal(window.location.search, '?kind=card', 'Clear keeps the view');
  serve({ 'GET /api/sealed': found([], { first_download_complete: false }), 'GET /api/sealed/filters': lists });
  await choose('Sealed');
  assert.equal(window.location.search, '?kind=sealed');
  assert.match(text(), /No sealed products are saved yet/); assert.match(text(), /first download/);
  await set('Sealed set', 'name:Test Set'); await set('Product type', 'Tin');
  assert.equal(sent('GET', '/api/sealed').at(-1).url, '/api/sealed?set=name%3ATest+Set&type=Tin');
  assert.match(text(), /No sealed products match your search/);
});

test('opening says the cost counts as spent, sends no price, and offers pulls', async () => {
  serve({ 'GET /api/sealed/box': detail, [`GET ${api}/portfolio/sealed/box`]: holding(), [`POST ${trades}`]: saved });
  await productPage();
  assert.match(text(), /Price date: Dec 20, 2026/); assert.match(text(), /MidUnavailable/);
  await press('Opened');
  assert.match(text(), /counts as spent/); assert.match(text(), /1 owned/);
  assert.equal(container.querySelector('[name="price_per_unit"]'), null);
  await set('Date', '2999-01-01'); await save();
  assert.equal(sent('POST', trades).length, 0); assert.match(text(), /can’t be in the future/);
  await set('Date', '2026-12-06'); await save();
  assert.deepEqual(sent('POST', trades)[0].body, { sealed_product_id: 'box', type: 'OPEN', quantity: 1, traded_on: '2026-12-06' });
  assert.match(text(), /Add the cards you pulled/); assert.match(text(), /Transaction saved/);
});

test('pulls are saved one at a time, listed, and never repeated', async () => {
  let answer;
  serve({ [`GET ${api}/portfolio/sealed/box`]: holding(), 'GET /api/cards': cards, 'GET /api/cards/card1': card,
    [`POST ${trades}`]: () => new Promise((resolve, reject) => { answer = { resolve, reject }; }) });
  await holdingPage(); await press('Add pulled cards');
  const pick = async () => {
    await set('Pulled card name', 'Testmon'); await submit('form[role="search"]');
    await act(async () => [...container.querySelectorAll('li button')].find(node => node.textContent.includes('Testmon')).click());
  };
  await pick();
  assert.equal(byLabel('Price per card (USD)').value, '0.00'); assert.equal(byLabel('Printing').value, 'holofoil');
  await save(); await save();
  assert.equal(sent('POST', trades).length, 1);
  for (const other of ['Cancel', 'Buy', 'Sell', 'Opened', 'Add pulled cards']) await press(other);
  assert.ok(button('Saving…'), 'the form cannot be closed or replaced');
  await act(async () => answer.resolve(saved()));
  assert.deepEqual(sent('POST', trades)[0].body, { card_id: 'card1', opened_from: 'open1', type: 'BUY', quantity: 1, price_per_unit: '0.00', traded_on: '2026-12-06', printing: 'holofoil' });
  assert.match(container.querySelector('[data-testid="pulls-saved"]').textContent, /1 × Testmon \(Holofoil\) at \$0\.00 each/);
  await pick(); await save();
  await act(async () => answer.reject(new TypeError('offline')));
  assert.match(text(), /may have been saved/); assert.equal(button('Save pulled card').getAttribute('aria-disabled'), 'true');
  await save();
  assert.equal(sent('POST', trades).length, 2);
  await press('Cancel');
  assert.equal(container.querySelector('[data-testid="pulls-saved"]'), null);
});

test('a refused sealed trade is explained and can be corrected', async () => {
  serve({ 'GET /api/sealed/box': detail, [`GET ${api}/portfolio/sealed/box`]: holding(), [`POST ${trades}`]: failure(409) });
  await productPage(); await press('Sell'); await set('Price per product (USD)', '1'); await save();
  assert.match(container.querySelector('[role="alert"]').textContent, /don’t own enough/);
  assert.equal(button('Save').hasAttribute('aria-disabled'), false); assert.equal(text().includes('secret'), false);
  await reset(); serve({ 'GET /api/sealed/box': detail, [`GET ${api}/portfolio/sealed/box`]: failure(404) });
  await productPage(); await press('Opened');
  assert.match(text(), /don’t own any of this product to open/);
  await reset(); serve({ 'GET /api/sealed/box': failure(404) });
  await productPage();
  assert.match(text(), /Product not found/);
});

test('the holding shows the opening, its pulls and result', async () => {
  serve({ [`GET ${api}/portfolio/sealed/box`]: holding([pulled]) });
  await holdingPage();
  assert.match(text(), /Result of this opening-\$70\.00 loss/); assert.match(text(), /Testmon \(Holofoil\) × 1, paid \$0\.00 each, worth \$30\.00 today/);
  assert.match(text(), /Opened 1 × Test Booster Box on Dec 6, 2026/);
  await reset(); serve({ [`GET ${api}/portfolio/sealed/box`]: failure(404) });
  await holdingPage();
  assert.match(text(), /No holding found/);
});

test('switching the dashboard view never shows one view’s totals under another’s name', async () => {
  let release;
  serve({ [`GET ${api}/portfolio`]: portfolio('120.00') });
  await at('/dashboard', DashboardPortfolio);
  assert.match(text(), /Showing cards and sealed products/); assert.match(text(), /Sealed/);
  assert.ok(container.querySelector('a[href="/dashboard/holdings/sealed/box"]'));
  serve({ [`GET ${api}/portfolio`]: () => new Promise(done => { release = done; }) });
  await choose('Sealed');
  assert.equal(window.location.search, '?kind=sealed'); assert.equal(text().includes('$120.00'), false);
  assert.equal(document.activeElement === document.body || document.activeElement === byLabel('Sealed'), true);
  await act(async () => release(portfolio('77.00')));
  assert.match(text(), /\$77\.00/); assert.match(text(), /Showing sealed products only/); assert.equal(button('Refresh prices'), undefined);
  assert.equal(sent('GET', `${api}/portfolio`).at(-1).url, `${api}/portfolio?kind=sealed`);
});

test('history says Opened and Pulled from, and explains why a delete is refused', async () => {
  const history = items => ({ transactions: items, total: items.length, limit: 20, offset: 0 });
  serve({ [`GET ${api}/portfolio/history`]: url => history(url.includes('type=OPEN') ? [opening] : [pulled, opening, entry()]),
    [`DELETE ${api}/transactions/open1`]: failure(409), [`DELETE ${api}/transactions/t1`]: failure(409) });
  await at('/dashboard/transactions', HistoryView);
  assert.match(text(), /Opened 1 × Test Booster Box/); assert.match(text(), /Pulled from Test Booster Box, opened Dec 6, 2026/);
  assert.equal(/Sell 1 × Test/.test(text()), false);
  for (const [row, message] of [[1, /cards pulled from this opening/], [2, /later sales or openings depend/]]) {
    const opener = () => [...container.querySelectorAll('ul > li')][row].querySelector('button');
    await act(async () => opener().click()); await press('Delete transaction');
    assert.match(container.querySelector('[data-testid="history-notice"]').textContent, message);
  }
});

const noCards = { sets: [], stale: false, incomplete: false };
const lookups = { 'GET /api/cards/sets': noCards, 'GET /api/cards/filters': { rarities: [], categories: [], types: [], stale: false, incomplete: false } };
const chooseCard = async () => {
  await set('Pulled card name', 'Testmon'); await submit('form[role="search"]');
  await act(async () => [...container.querySelectorAll('li button')].find(node => node.textContent.includes('Testmon')).click());
};

test('every pulled card match is reachable, by page and by set', async () => {
  const many = page => ({ ...cards, page, total: 30, has_more: page === 1,
    cards: [{ ...cards.cards[0], id: `card${page}`, name: 'Testmon', number: String(page === 1 ? 4 : 25) }] });
  serve({ [`GET ${api}/portfolio/sealed/box`]: holding(), 'GET /api/cards/sets': { ...noCards, sets: [{ id: 'setb', name: 'Beta Set', series: 'Second' }] },
    'GET /api/cards': url => many(url.includes('page=2') ? 2 : 1) });
  await holdingPage(); await press('Add pulled cards');
  await set('Pulled card name', 'Testmon'); await submit('form[role="search"]');
  assert.match(text(), /Page 1 of 2 · 30 cards/); assert.match(text(), /Beta Set · #4/);
  await press('Next');
  assert.equal(sent('GET', '/api/cards').at(-1).url, '/api/cards?q=Testmon&page=2'); assert.match(text(), /#25/);
  await set('Pulled card set', 'setb');
  assert.equal(sent('GET', '/api/cards').at(-1).url, '/api/cards?q=Testmon&set=setb', 'a new set starts at page 1');
});

test('unknown printings are never saved as none without being chosen', async () => {
  for (const broken of [failure(503), { ...card, stale: true, prices: [] }]) {
    await reset();
    const routes = { [`GET ${api}/portfolio/sealed/box`]: holding(), 'GET /api/cards/sets': noCards, 'GET /api/cards': cards, 'GET /api/cards/card1': broken, [`POST ${trades}`]: saved };
    serve(routes); await holdingPage(); await press('Add pulled cards'); await chooseCard();
    assert.match(text(), /couldn’t load this card’s printings/);
    await save();
    assert.equal(sent('POST', trades).length, 0); assert.match(text(), /Choose a printing, or load/);
    routes['GET /api/cards/card1'] = card;
    await press('Retry printings');
    assert.equal(byLabel('Printing').value, 'holofoil'); assert.equal(text().includes('couldn’t load this card’s printings'), false);
    assert.equal(text().includes('Choose a printing, or load'), false, 'the message leaves with the retry');
  }
  await reset();
  serve({ [`GET ${api}/portfolio/sealed/box`]: holding(), 'GET /api/cards/sets': noCards, 'GET /api/cards': cards, 'GET /api/cards/card1': failure(503), [`POST ${trades}`]: saved });
  await holdingPage(); await press('Add pulled cards'); await chooseCard();
  await set('Printing', ''); await save();
  assert.equal(sent('POST', trades)[0].body.printing, undefined, 'chosen knowingly');
  await reset();
  serve({ [`GET ${api}/portfolio/sealed/box`]: holding(), 'GET /api/cards/sets': noCards, 'GET /api/cards': cards, 'GET /api/cards/card1': { ...card, prices: [] }, [`POST ${trades}`]: saved });
  await holdingPage(); await press('Add pulled cards'); await chooseCard(); await save();
  assert.equal(sent('POST', trades).length, 1, 'a card that has no printing needs no choice');
});

test('openings of one day are told apart, and closing returns to the button used', async () => {
  const two = holding();
  two.openings = [two.openings[0], { ...two.openings[0], transaction_id: 'open0' }];
  serve({ [`GET ${api}/portfolio/sealed/box`]: two, 'GET /api/cards/sets': noCards });
  await holdingPage();
  const adders = () => [...container.querySelectorAll('button')].filter(node => node.textContent.startsWith('Add pulled cards'));
  assert.deepEqual(adders().map(node => node.textContent), ['Add pulled cards to opening 2, of Dec 6, 2026', 'Add pulled cards to opening 1, of Dec 6, 2026']);
  await act(async () => adders()[1].click());
  assert.match(text(), /Opening 1, opened Dec 6, 2026/);
  await press('Done');
  assert.equal(document.activeElement, adders()[1]);
});

test('a session ending in All returns to the whole card search, whichever source says so', async () => {
  for (const [path, more] of [['/dashboard/cards?q=te&type=Water&page=2', { 'GET /api/cards': failure(401) }],
    ['/dashboard/cards?q=te&set=setb&page=2', { 'GET /api/cards': cards, 'GET /api/sealed': failure(401) }]]) {
    await reset(); replacements.length = 0;
    serve({ ...lookups, ...more });
    await at(path, Catalog);
    assert.deepEqual([...new Set(replacements)], [`/login?${new URLSearchParams({ next: path })}`]);
  }
});

test('analytics shows openings when nothing is owned, and only the start message when nothing was recorded', async () => {
  const empty = { by_percentage: [], by_amount: [] };
  const answer = more => ({ owned_count: 0, has_history: true, opened_cost: '4.00', sales: [], best: empty, worst: empty, by_kind: [],
    allocation: { set: [], card: [], rarity: [] }, totals: { value: '0.00', priced_cost: '0.00', unrealized_profit: '0.00', realized_profit: '-4.00',
      unpriced_count: 0, unpriced_cost: '0.00', total_cost: '0.00', total_profit: '-4.00' }, ...more });
  const routes = { [`GET ${api}/analytics/performance`]: { first_price_date: null, points: [{ date: '2026-12-26', total_cost: '0.00', priced_cost: '0.00', realized_profit: '-4.00', value: '0.00', total_profit: '-4.00', unpriced_count: 0, estimated: false }] } };
  for (const [kind, opened] of [['', '4.00'], ['?kind=sealed', '4.00'], ['', '0.00']]) {
    await reset(); serve({ ...routes, [`GET ${api}/analytics/breakdown`]: answer({ opened_cost: opened }) });
    await at(`/dashboard/analytics${kind}`, AnalyticsView);
    assert.match(text(), /Realized profit-\$4\.00 loss/); assert.ok(container.querySelector('section[aria-label="Performance"]'));
    assert.equal(text().includes('Your portfolio starts here'), false);
  }
  await reset(); serve({ ...routes, [`GET ${api}/analytics/breakdown`]: answer({ has_history: false }) });
  await at('/dashboard/analytics', AnalyticsView);
  assert.match(text(), /Your portfolio starts here/); assert.equal(container.querySelector('section[aria-label="Summary"]'), null);
});

test('after openings only, the dashboard’s words are true in every view', async () => {
  const gone = { ...portfolio('0.00', []), totals: { ...totals('0.00'), realized_profit: '-4.00' } };
  for (const [query, words] of [['', /any cards or sealed products/], ['?kind=sealed', /any sealed products/]]) {
    await reset(); serve({ [`GET ${api}/portfolio`]: gone });
    await at(`/dashboard${query}`, DashboardPortfolio);
    assert.match(text(), words); assert.match(text(), /Realized profit so far/);
    assert.equal(/past sales|first purchase/.test(text()), false);
  }
});

const tiles = () => [...container.querySelectorAll('section[aria-label="Search results"] li a')];
const names = () => tiles().map(node => node.querySelector('span.block').textContent);
const status = () => container.querySelector('[data-testid="search-status"]').textContent;
const cardList = (count, more = {}) => ({ ...cards, total: count, cards: Array.from({ length: count }, (_, n) => ({ ...cards.cards[0], id: `c${n}`, name: `Card ${n}` })), ...more });
const productList = (count, more = {}) => found(Array.from({ length: count }, (_, n) => product({ id: `p${n}`, name: `Product ${n}` })), more);
const all = async (answers, path = '/dashboard/cards?q=te') => { await reset(); serve({ ...lookups, ...answers }); await at(path, Catalog); };

test('All alternates cards and products, names which are sealed, and links back to the list', async () => {
  await all({ 'GET /api/cards': cardList(3), 'GET /api/sealed': productList(1) });
  assert.deepEqual(names(), ['Card 0', 'SealedProduct 0', 'Card 1', 'Card 2']);
  assert.equal(status(), 'Page 1 of 1 · 3 cards and 1 sealed product');
  assert.equal(tiles()[1].getAttribute('href'), '/dashboard/sealed/p0?from=all&q=te');
  assert.match(tiles()[1].textContent, /Booster Box · Test Set\$120\.00/);
  await all({ 'GET /api/cards': cardList(1), 'GET /api/sealed': productList(3) });
  assert.deepEqual(names(), ['Card 0', 'SealedProduct 0', 'SealedProduct 1', 'SealedProduct 2']);
  assert.equal(status(), 'Page 1 of 1 · 1 card and 3 sealed products');
  await all({ 'GET /api/cards': cardList(2), 'GET /api/sealed': productList(0) });
  assert.equal(status(), 'Page 1 of 1 · 2 cards', 'exactly as with cards alone');
});

test('All pages both sources together, with unequal and unknown totals', async () => {
  // Cards run to page 2, products to page 3.
  await all({ 'GET /api/cards': cardList(0, { total: 30, page: 3 }), 'GET /api/sealed': productList(2, { total: 50, page: 3 }) }, '/dashboard/cards?q=te&page=3');
  assert.equal(sent('GET', '/api/cards')[0].url, '/api/cards?q=te&page=3');
  assert.equal(sent('GET', '/api/sealed')[0].url, '/api/sealed?q=te&page=3');
  assert.equal(status(), 'Page 3 of 3 · 30 cards and 50 sealed products');
  assert.equal(button('Next').disabled, true); assert.equal(button('Previous').disabled, false);
  await all({ 'GET /api/cards': cardList(2, { total: 26, has_more: false }), 'GET /api/sealed': productList(0, { total: 50 }) }, '/dashboard/cards?q=te&page=2');
  assert.equal(status(), 'Page 2 of 3 · 26 cards and 50 sealed products'); assert.equal(button('Next').disabled, false);
  await all({ 'GET /api/cards': cardList(1, { total: null, has_more: true }), 'GET /api/sealed': productList(1) });
  assert.equal(status(), 'Page 1 · 1 sealed product'); assert.equal(button('Next').disabled, false);
  await all({ 'GET /api/cards': cardList(0, { total: 30 }), 'GET /api/sealed': productList(0, { total: 5 }) }, '/dashboard/cards?q=te&page=9');
  assert.equal(status(), 'There are no results on page 9.'); assert.ok(button('Go to page 1'));
  assert.equal(container.querySelector('nav[aria-label="Pagination"]'), null);
});

test('All shows one source when the other fails, and retries only that one', async () => {
  let broken = true;
  await all({ 'GET /api/cards': cardList(1), 'GET /api/sealed': () => broken ? failure(500) : productList(1) });
  assert.equal(status(), 'Page 1 of 1 · 1 card'); assert.deepEqual(names(), ['Card 0']);
  broken = false;
  const before = sent('GET', '/api/cards').length;
  await press('Try again for sealed products');
  assert.deepEqual(names(), ['Card 0', 'SealedProduct 0']);
  assert.equal(sent('GET', '/api/cards').length, before);
  broken = true;
  await all({ 'GET /api/cards': () => broken ? failure(503) : cardList(1), 'GET /api/sealed': productList(1) });
  assert.deepEqual(names(), ['SealedProduct 0']); assert.equal(status(), 'Page 1 of 1 · 1 sealed product');
  const asked = sent('GET', '/api/sealed').length;
  broken = false;
  await press('Try again');
  assert.deepEqual(names(), ['Card 0', 'SealedProduct 0']); assert.equal(sent('GET', '/api/sealed').length, asked);
});

test('All waits for both answers, and never mixes two searches', async () => {
  const held = [];
  await all({ 'GET /api/cards': cardList(1), 'GET /api/sealed': url => new Promise(release => held.push(() => release(Response.json(productList(url.includes('q=te') ? 2 : 1))))) });
  assert.deepEqual(names(), []); assert.equal(status(), 'Searching sealed products…');
  await set('Card name', 'other'); await submit('form[role="search"]');
  assert.deepEqual(names(), []);
  await act(async () => held.at(-1)()); 
  assert.deepEqual(names(), ['Card 0', 'SealedProduct 0']);
  await act(async () => held[0]());
  assert.deepEqual(names(), ['Card 0', 'SealedProduct 0'], 'the older answer is ignored');
});

test('All asks for cards only with card filters, both with a set, and nothing without enough to search', async () => {
  await all({ 'GET /api/cards': cardList(1) }, '/dashboard/cards?q=te&rarity=Rare');
  assert.equal(sent('GET', '/api/sealed').length, 0); assert.match(text(), /sealed products aren’t shown/);
  assert.equal(status(), 'Page 1 of 1 · 1 card');
  await all({ 'GET /api/cards': cardList(1), 'GET /api/sealed': productList(1) }, '/dashboard/cards?set=setb');
  assert.equal(sent('GET', '/api/sealed')[0].url, '/api/sealed?set=setb'); assert.equal(sent('GET', '/api/cards')[0].url, '/api/cards?set=setb');
  await all({}, '/dashboard/cards?q=t');
  assert.equal(sent('GET', '/api/cards').length + sent('GET', '/api/sealed').length, 0);
  assert.equal(status(), 'Enter at least 2 characters or choose a filter to search.');
});

test('All keeps card warnings and the first-download notice', async () => {
  await all({ 'GET /api/cards': cardList(0, { total: null, stale: true, incomplete: true }), 'GET /api/sealed': productList(0, { first_download_complete: false }) });
  assert.equal(status(), 'No saved cards match your search.');
  assert.match(text(), /may be out of date/); assert.match(text(), /some matches may be missing/); assert.match(text(), /first download/);
});

const shownAgain = async (path, component) => {
  dom.window.history.replaceState(null, '', path);
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  return mode => act(async () => root.render(React.createElement(AuthProvider, { initialState: { status: 'authenticated', user, error: null } },
    React.createElement(React.Activity, { mode }, React.createElement(component)))));
};

test('a page shown again keeps its list while products are asked for again, in All and Sealed', async () => {
  for (const path of ['/dashboard/cards?q=te', '/dashboard/cards?kind=sealed&q=te']) {
    await reset(); let held = false;
    serve({ ...lookups, 'GET /api/sealed/filters': lists, 'GET /api/cards': cardList(1), 'GET /api/sealed': () => held ? new Promise(() => {}) : productList(2) });
    const show = await shownAgain(path, Catalog);
    await show('visible');
    const before = container.querySelectorAll('ul li a').length;
    assert.ok(before >= 2);
    held = true;
    await show('hidden'); await show('visible');
    assert.equal(container.querySelectorAll('ul li a').length, before, path);
  }
});

test('one failed source on a page past the other’s end never counts too few pages, and offers both ways out', async () => {
  const cases = [
    [{ 'GET /api/cards': failure(503), 'GET /api/sealed': productList(0, { total: 5, page: 3 }) }, 'No sealed products on page 3.', 'Try again'],
    [{ 'GET /api/cards': failure(503), 'GET /api/sealed': productList(0, { page: 3 }) }, 'No sealed products on page 3.', 'Try again'],
    [{ 'GET /api/cards': cardList(0, { total: 30, page: 3 }), 'GET /api/sealed': failure(500) }, 'No cards on page 3.', 'Try again for sealed products'],
    [{ 'GET /api/cards': failure(503), 'GET /api/sealed': failure(500) }, '', 'Try again'],
  ];
  for (const [answers, words, again] of cases) {
    await all(answers, '/dashboard/cards?q=te&page=3');
    assert.equal(status(), words); assert.ok(button(again), again);
    assert.equal(container.querySelector('nav[aria-label="Pagination"]'), null);
    await press('Go to page 1');
    assert.equal(window.location.search, '?q=te');
  }
  // Items on the page, but a total that says there are fewer pages.
  await all({ 'GET /api/cards': failure(503), 'GET /api/sealed': productList(1, { total: 5, page: 3 }) }, '/dashboard/cards?q=te&page=3');
  assert.equal(status(), 'Page 3 · 5 sealed products'); assert.equal(text().includes('of 1'), false);
});

test('asking one source again keeps what is on screen, and another search never shows it', async () => {
  const hold = () => new Promise(() => {});
  let sealedAnswer = () => failure(500);
  await all({ 'GET /api/cards': cardList(2), 'GET /api/sealed': () => sealedAnswer() });
  sealedAnswer = hold;
  await press('Try again for sealed products');
  assert.deepEqual(names(), ['Card 0', 'Card 1']); assert.equal(status(), 'Searching sealed products…');
  let cardAnswer = () => failure(503);
  await all({ 'GET /api/cards': () => cardAnswer(), 'GET /api/sealed': productList(2) });
  cardAnswer = hold;
  await press('Try again');
  assert.deepEqual(names(), ['SealedProduct 0', 'SealedProduct 1']); assert.equal(status(), 'Searching cards…');
  await set('Card name', 'other'); await submit('form[role="search"]');
  assert.deepEqual(names(), []);
  cardAnswer = () => cardList(1, { stale: true });
  await all({ 'GET /api/cards': () => cardAnswer(), 'GET /api/sealed': productList(1) });
  cardAnswer = hold;
  await press('Search again');
  assert.deepEqual(names(), ['Card 0', 'SealedProduct 0']);
});

test('Sealed has its list again at once after another page’s address, and only for the same search', async () => {
  let held = false;
  serve({ 'GET /api/sealed/filters': lists, 'GET /api/sealed': () => held ? new Promise(() => {}) : productList(2) });
  const show = await shownAgain('/dashboard/cards?kind=sealed&q=te', Catalog);
  await show('visible');
  const items = () => container.querySelectorAll('section[aria-label="Sealed results"] li').length;
  assert.equal(items(), 2);
  held = true;
  // As in the browser: hidden while the address is a product's, which names no view.
  const leave = async () => { await show('hidden'); await act(async () => window.history.pushState(null, '', '/dashboard/sealed/box?q=te')); };
  const back = async path => { await act(async () => window.history.pushState(null, '', path)); await show('visible'); };
  await leave(); await back('/dashboard/cards?kind=sealed&q=te');
  assert.equal(items(), 2);
  await leave(); await back('/dashboard/cards?kind=sealed&q=other');
  assert.equal(items(), 0, 'another search never shows it');
});

test('set names: the hint, the more-sets note in All, Cards and pulls, and the Sealed failure wording', async () => {
  const many = { ...cards, more_sets: true };
  for (const path of ['/dashboard/cards?q=te', '/dashboard/cards?kind=card&q=te']) {
    await all({ 'GET /api/cards': many, 'GET /api/sealed': found([]) }, path);
    assert.match(text(), /Card or set name, at least 2 characters/);
    assert.match(text(), /More sets match your words than are shown/, path);
  }
  await all({ 'GET /api/cards': cards, 'GET /api/sealed': found([]) });
  assert.equal(text().includes('More sets match'), false);
  await reset(); serve({ ...lookups, [`GET ${api}/portfolio/sealed/box`]: holding(), 'GET /api/cards': many });
  await holdingPage(); await press('Add pulled cards');
  await set('Pulled card name', 'Beta'); await submit('form[role="search"]');
  assert.match(text(), /More sets match your words than are shown/);
  await all({ 'GET /api/sealed': failure(500), 'GET /api/sealed/filters': lists }, '/dashboard/cards?kind=sealed&q=te');
  assert.match(text(), /We couldn’t load sealed products/);
  assert.equal(text().includes('portfolio data'), false);
});

test('a product that fails to load is not called portfolio data; a holding still is', async () => {
  await reset(); serve({ ...lookups, [`GET /api/sealed/box`]: failure(500) });
  await productPage();
  assert.match(text(), /We couldn’t load sealed products/);
  assert.equal(text().includes('portfolio data'), false);
  await reset(); serve({ ...lookups, [`GET ${api}/portfolio/sealed/box`]: failure(500) });
  await holdingPage();
  assert.match(text(), /We couldn’t load your portfolio data/);
});
