// React DOM/jsdom tests of the sorted search and the list prices on card tiles.
// Next navigation, Link, cookies and the server-only marker are mocked.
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

const directory = await realpath(await mkdtemp(join(tmpdir(), 'pokefolio-search-sort-')));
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
const sealedSearch = await load('lib/sealed/search.js');
const cardSearch = await load('lib/cards/search.js');
const { safeReturnPath } = await load('lib/auth/redirect.js');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/dashboard' });
const originalFetch = globalThis.fetch;
globalThis.window = dom.window; globalThis.document = dom.window.document;
globalThis.FormData = dom.window.FormData; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const pushState = dom.window.history.pushState.bind(dom.window.history);
dom.window.history.pushState = (state, title, url) => { pushState(state, title, url); listeners.forEach(listener => listener()); };
const { createRoot } = await import('react-dom/client');
const { AuthProvider } = await load('components/auth/auth-provider.js');
const { Catalog } = await load('components/sealed/catalog.js');

const user = { id: '12345678-1234-1234-1234-123456789abc', email: 'sealed@example.com', created_at: '2026-12-23T12:00:00Z' };
const product = (more = {}) => ({ id: 'box', name: 'Test Booster Box', type: 'Booster Box', set_id: null, set_name: 'Test Set', image_url: null,
  market_price: '120.00', price_updated_at: '2026-12-20T20:00:00Z', ...more });
const found = (products = [product()], more = {}) => ({ products, page: 1, page_size: 24, total: products.length, first_download_complete: true, ...more });
const lists = { sets: [{ id: 'name:Test Set', name: 'Test Set' }], types: ['Booster Box', 'Tin'], first_download_complete: true };
const cards = { cards: [{ id: 'card1', name: 'Testmon', number: '4', set_id: 'setb', set_name: 'Beta Set', image_url: null }], page: 1, page_size: 24, total: 1, has_more: false, stale: false, incomplete: false };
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
async function at(path, component, props) {
  dom.window.history.replaceState(null, '', path);
  if (!root) { container = document.createElement('div'); document.body.append(container); root = createRoot(container); }
  await act(async () => root.render(React.createElement(React.StrictMode, null,
    React.createElement(AuthProvider, { initialState: { status: 'authenticated', user, error: null } }, React.createElement(component, props)))));
}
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
const reset = async () => { if (root) await act(async () => root.unmount()); root = undefined; container?.remove(); calls = []; };

afterEach(async () => { await reset(); globalThis.fetch = originalFetch; replacements.length = 0; });
after(async () => { hooks.deregister(); dom.window.close(); await rm(directory, { recursive: true, force: true }); });

const lookups = { 'GET /api/cards/sets': { sets: [], stale: false, incomplete: false }, 'GET /api/cards/filters': { rarities: [], categories: [], types: [], stale: false, incomplete: false }, 'GET /api/sealed/filters': lists };

const priced = (id, name, more = {}) => ({ id, name, number: '4', set_id: 'setb', set_name: 'Beta Set', image_url: null, ...more });
const answer = (items, more = {}) => ({ items, page: 1, page_size: 24, total: items.length,
  card_total: items.filter(item => item.card).length, sealed_total: items.filter(item => item.product).length,
  stale: false, incomplete: false, more_sets: false, first_download_complete: true, cards_failed: false,
  sealed_failed: false, data_source: 'Synthetic Cards', ...more });
const mixed = answer([{ product: product() }, { card: priced('c1', 'Dear', { price: '20.00', price_from: true }) },
  { card: priced('c2', 'Cheap', { price: '1.00' }) }, { card: priced('c3', 'Unlisted') }]);

const tiles = () => [...container.querySelectorAll('section[aria-label="Search results"] li a, section[aria-label="Sealed results"] li a')];
const status = (id = 'search-status') => container.querySelector(`[data-testid="${id}"]`).textContent;
const open = async (answers, path) => { await reset(); serve({ ...lookups, ...answers }); await at(path, Catalog); };
const asked = path => sent('GET', path).map(call => call.url);

test('the sort is part of addresses, never of the unsorted queries, and left out for Best match', () => {
  assert.equal('sort' in cardSearch.parseSearch({ q: 'ab' }), false);
  assert.equal('sort' in cardSearch.parseSearch({ q: 'ab', sort: 'toString' }), false);
  const state = cardSearch.parseSearch({ q: 'ab', sort: 'number', kind: 'card', page: '2' });
  assert.equal(cardSearch.searchPath(state), '/dashboard/cards?kind=card&q=ab&page=2&sort=number');
  assert.equal(cardSearch.cardPath('c1', state), '/dashboard/cards/c1?kind=card&q=ab&page=2&sort=number');
  assert.equal(cardSearch.searchQuery(state), 'q=ab&page=2');
  assert.equal(sealedSearch.listProductPath('box', state), '/dashboard/sealed/box?from=all&q=ab&page=2&sort=number');
  const sealed = sealedSearch.parseSealedSearch({ sort: 'price_asc' });
  assert.equal(sealedSearch.sealedSearchPath(sealed), '/dashboard/cards?kind=sealed&sort=price_asc');
  assert.equal(sealedSearch.sealedProductPath('box', sealed), '/dashboard/sealed/box?sort=price_asc');
  assert.equal(sealedSearch.sealedQuery(sealed), '');
  assert.equal('sort' in sealedSearch.parseSealedSearch({ sort: 'number' }), false);
  for (const path of [cardSearch.searchPath(state), sealedSearch.sealedSearchPath(sealed)]) assert.equal(safeReturnPath(path), path);
});

test('without a sort the requests are the usual ones and tiles show a price or that there is none', async () => {
  const listed = { ...cards, total: 2, cards: [priced('c1', 'Dear', { price: '1234.50', price_from: true }), priced('c2', 'Unlisted')] };
  await open({ 'GET /api/cards': listed, 'GET /api/sealed': found([]) }, '/dashboard/cards?q=te');
  assert.deepEqual(asked('/api/cards'), ['/api/cards?q=te', '/api/cards?q=te']);
  assert.deepEqual(asked('/api/search'), []);
  assert.match(tiles()[0].textContent, /From \$1,234\.50$/);
  assert.match(tiles()[1].textContent, /Price unavailable$/);
  assert.equal(byLabel('Sort by').value, '');
});

test('All shows one sorted list in the server order, asked for once per search', async () => {
  await open({ 'GET /api/search': mixed }, '/dashboard/cards?q=te&sort=price_desc');
  assert.deepEqual(asked('/api/search'), ['/api/search?q=te&sort=price_desc']);
  assert.deepEqual([...asked('/api/cards'), ...asked('/api/sealed')], []);
  assert.deepEqual(tiles().map(node => node.getAttribute('href')), [
    '/dashboard/sealed/box?from=all&q=te&sort=price_desc', '/dashboard/cards/c1?q=te&sort=price_desc',
    '/dashboard/cards/c2?q=te&sort=price_desc', '/dashboard/cards/c3?q=te&sort=price_desc']);
  assert.match(tiles()[0].textContent, /Sealed/);
  assert.match(tiles()[1].textContent, /From \$20\.00/);
  assert.match(tiles()[3].textContent, /Price unavailable/);
  assert.equal(status(), 'Page 1 of 1 · 3 cards and 1 sealed product');
  assert.match(text(), /come from Synthetic Cards/);
});

test('choosing a sort returns to page 1, keeps the filters and Best match removes it', async () => {
  await open({ 'GET /api/cards': cards, 'GET /api/search': mixed }, '/dashboard/cards?kind=card&q=te&page=3');
  await set('Sort by', 'name');
  assert.equal(window.location.search, '?kind=card&q=te&sort=name');
  assert.equal(asked('/api/search').at(-1), '/api/search?q=te&kind=card&sort=name');
  await set('Sort by', '');
  assert.equal(window.location.search, '?kind=card&q=te');
  assert.equal(asked('/api/cards').at(-1), '/api/cards?q=te');
  await set('Sort by', 'number');
  await choose('Sealed');
  assert.equal(window.location.search, '?kind=sealed&q=te', 'products have no number');
});

test('paging, the card-only note, partial results and searching again', async () => {
  const page = answer(mixed.items, { page: 2, total: 60, incomplete: true, card_total: null, sealed_total: 0, stale: true });
  await open({ 'GET /api/search': page }, '/dashboard/cards?rarity=Rare&page=2&sort=name');
  assert.equal(status(), 'Page 2 of 3');
  assert.match(text(), /sealed products aren’t shown/);
  assert.match(text(), /may be out of date/); assert.match(text(), /some matches may be missing/);
  const before = asked('/api/search').length;
  await press('Search again');
  assert.equal(asked('/api/search').length, before + 1);
  await press('Next');
  assert.equal(window.location.search, '?rarity=Rare&page=3&sort=name');
  await submit('form[role="search"]');
  assert.equal(window.location.search, '?rarity=Rare&sort=name');
});

test('one failed source leaves the other shown, with a retry', async () => {
  await open({ 'GET /api/search': answer([{ product: product() }], { cards_failed: true, card_total: null }) }, '/dashboard/cards?q=te&sort=name');
  assert.match(text(), /Card data is temporarily unavailable/);
  assert.equal(tiles().length, 1);
  assert.equal(status(), 'Page 1 of 1 · 1 sealed product');
  const before = asked('/api/search').length;
  await press('Try again');
  assert.equal(asked('/api/search').length, before + 1);
  await open({ 'GET /api/search': answer([{ card: priced('c1', 'Dear') }], { sealed_failed: true }) }, '/dashboard/cards?q=te&sort=name');
  assert.match(text(), /We couldn’t load sealed products/);
  assert.equal(tiles().length, 1);
  await open({ 'GET /api/search': failure(503) }, '/dashboard/cards?q=te&sort=name');
  assert.match(text(), /Card data is temporarily unavailable/);
  assert.equal(text().includes('secret-backend-message'), false);
});

test('the Sealed view sorts its own list, without a card number choice', async () => {
  const list = answer([{ product: product() }], { total: 30, data_source: null });
  await open({ 'GET /api/search': list }, '/dashboard/cards?kind=sealed&sort=price_asc');
  assert.deepEqual(asked('/api/search'), ['/api/search?kind=sealed&sort=price_asc']);
  assert.deepEqual(asked('/api/sealed'), []);
  assert.equal(status('sealed-status'), 'Page 1 of 2 · 30 products');
  assert.equal(tiles()[0].getAttribute('href'), '/dashboard/sealed/box?sort=price_asc');
  assert.deepEqual([...byLabel('Sort by').options].map(option => option.value), ['', 'price_desc', 'price_asc', 'name']);
  await press('Next');
  assert.equal(window.location.search, '?kind=sealed&page=2&sort=price_asc');
  await set('Sort by', 'name');
  assert.equal(window.location.search, '?kind=sealed&sort=name');
  await open({ 'GET /api/search': failure(500) }, '/dashboard/cards?kind=sealed&sort=name');
  assert.match(text(), /We couldn’t load sealed products/);
});

test('nothing is asked without a search, and an ended session returns to the sorted list', async () => {
  await open({}, '/dashboard/cards?sort=name');
  assert.deepEqual(asked('/api/search'), []);
  assert.match(status(), /Enter at least 2 characters/);
  await open({ 'GET /api/search': failure(401) }, '/dashboard/cards?q=te&sort=name');
  assert.equal(replacements.at(-1), `/login?${new URLSearchParams({ next: '/dashboard/cards?q=te&sort=name' })}`);
  assert.equal(tiles().length, 0);
});

test('an answer that is not a sorted search is refused', async () => {
  for (const bad of [{ ...mixed, items: [{}] }, { ...mixed, items: [{ card: priced('c', 'C', { price: 5 }) }] }, { ...mixed, total: -1 }]) {
    await open({ 'GET /api/search': bad }, '/dashboard/cards?q=te&sort=name');
    assert.equal(tiles().length, 0);
    assert.match(text(), /We couldn’t load card data/);
  }
});
