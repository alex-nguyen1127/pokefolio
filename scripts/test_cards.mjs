// React DOM/jsdom tests exercise the card pages, URL state and response checks.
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

const directory = await realpath(await mkdtemp(join(tmpdir(), 'pokefolio-cards-')));
const prefix = pathToFileURL(`${directory}/`).href;
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
await symlink(resolve('node_modules'), join(directory, 'node_modules'));
for (const file of ['lib/auth/events.ts', 'lib/auth/types.ts', 'lib/auth/server.ts', 'lib/auth/redirect.ts', 'lib/auth/protected.ts',
  'lib/api/client.ts', 'lib/api/errors.ts', 'lib/api/auth.ts', 'lib/api/cards.ts', 'lib/api/backend-origin.ts', 'lib/cards/search.ts', 'lib/cards/image.ts',
  'components/auth/auth-provider.tsx', 'components/auth/logout-button.tsx', 'components/navigation/brand.tsx', 'components/navigation/authenticated-navigation.tsx',
  'components/dashboard/use-protected-session.ts', 'components/dashboard/dashboard-shell.tsx', 'components/dashboard/dashboard-loading.tsx', 'components/dashboard/session-error.tsx',
  'components/cards/authenticated-cards.tsx', 'components/cards/card-search.tsx', 'components/cards/card-detail.tsx', 'components/cards/card-image.tsx',
  'components/cards/use-card-request.ts', 'components/cards/styles.ts', 'app/(cards)/error.tsx', 'app/(protected)/error.tsx',
  'components/sealed/catalog.tsx', 'components/portfolio/shared.tsx', 'components/portfolio/use-portfolio-request.ts',
  'lib/api/sealed.ts', 'lib/sealed/search.ts', 'lib/portfolio/format.ts',
  'app/(cards)/dashboard/cards/page.tsx', 'app/(cards)/dashboard/cards/[id]/page.tsx']) {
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
export const replacements = []; export const refreshes = []; export const listeners = new Set();
const router = { replace: path => replacements.push(path), refresh: () => refreshes.push(true) };
// Real Next renders a pushState later than the address changes; a test can hold that render back.
let held = null;
export function holdAddress() {
  held = window.location.search;
  return () => { held = null; listeners.forEach(listener => listener()); };
}
export function useRouter() { return router; }
const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
export function useSearchParams() {
  return new URLSearchParams(useSyncExternalStore(subscribe, () => held ?? window.location.search));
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
let value;
export function setCookie(next) { value = next; }
export async function cookies() { return { get: name => name === 'pokefolio_session' && value ? { value } : undefined }; }
`);
await writeFile(join(directory, 'server-only.js'), 'export {};');
await writeFile(join(directory, 'connection.js'), 'export async function connection() {};');
const mocks = { 'server-only': 'server-only.js', 'next/headers': 'headers.js', 'next/server': 'connection.js', 'next/navigation': 'navigation.js', 'next/link': 'link.js' };
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(prefix)) {
    if (mocks[specifier]) return { url: new URL(mocks[specifier], prefix).href, shortCircuit: true };
    if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return nextResolve(`${specifier}.js`, context);
  }
  return nextResolve(specifier, context);
} });
const load = path => import(new URL(path, prefix));
const { replacements, refreshes, listeners, holdAddress } = await load('navigation.js');
const { setCookie } = await load('headers.js');
const search = await load('lib/cards/search.js');
const { allowedImage } = await load('lib/cards/image.js');
const cardsApi = await load('lib/api/cards.js');
const { safeReturnPath } = await load('lib/auth/redirect.js');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/dashboard/cards' });
const originalFetch = globalThis.fetch;
const originalFormData = globalThis.FormData;
const originalHost = process.env.NEXT_PUBLIC_CARD_IMAGE_HOST;
process.env.NEXT_PUBLIC_CARD_IMAGE_HOST = 'images.example.test';
globalThis.window = dom.window; globalThis.document = dom.window.document;
globalThis.FormData = dom.window.FormData; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const pushState = dom.window.history.pushState.bind(dom.window.history);
let pushes = [];
dom.window.history.pushState = (state, title, url) => { pushes.push(url); pushState(state, title, url); listeners.forEach(listener => listener()); };
// Initialize React DOM after the DOM exists so it detects modern input events.
const { createRoot } = await import('react-dom/client');
const { AuthProvider } = await load('components/auth/auth-provider.js');
const { AuthenticatedCards } = await load('components/cards/authenticated-cards.js');
const { CardSearch } = await load('components/cards/card-search.js');
const { CardDetailView } = await load('components/cards/card-detail.js');
const { default: CardsPage, CardsSession } = await load('app/(cards)/dashboard/cards/page.js');
const { default: CardPage, CardSession } = await load('app/(cards)/dashboard/cards/[id]/page.js');
const { default: CardsError } = await load('app/(cards)/error.js');
const { DashboardShell } = await load('components/dashboard/dashboard-shell.js');

const user = { id: '12345678-1234-1234-1234-123456789abc', email: 'cards@example.com', created_at: '2026-12-23T12:00:00Z' };
const card = (n, more = {}) => ({ id: `card${n}`, name: `Testmon ${n}`, number: String(n), set_id: 'setb', set_name: 'Beta Set', image_url: `https://images.example.test/${n}.png`, ...more });
const page = (more = {}) => ({ cards: [card(1), card(2)], page: 1, page_size: 2, total: 5, has_more: true, stale: false, incomplete: false, ...more });
const setList = { sets: [{ id: 'setb', name: 'Beta Set', series: 'Second Series' }, { id: 'seta', name: 'Alpha Set', series: 'First Series' }, { id: 'setx', name: 'Loose Set', series: null }], stale: false, incomplete: false };
const filterList = { rarities: ['Common', 'Sparkly Rare'], categories: ['Pokemon', 'Trainer'], types: ['Fire', 'Water'], stale: false, incomplete: false };
const price = (more = {}) => ({ source: 'synthmarket', currency: 'USD', printing: 'reverse-holofoil', low: '1.50', mid: null, high: '990.00', market: '1019.67', updated_at: '2026-12-20T14:34:05.932000Z', ...more });
const detail = (more = {}) => ({ ...card(1), image_large_url: 'https://images.example.test/large.png', card_type: 'Pokemon', types: ['Fire'], rarity: 'Sparkly Rare', hp: 120, artist: 'Test Artist', prices: [price()], last_checked_at: '2026-12-21T00:00:00+00:00', data_source: 'Synthetic Cards', stale: false, ...more });

let root; let container; let calls = []; let routes = {};
/** Routes are keyed by API path; a value is data, a Response, or a function. */
function api(overrides = {}) {
  routes = { '/api/cards/sets': setList, '/api/cards/filters': filterList, '/api/cards': page(), ...overrides };
  globalThis.fetch = async (url, options) => {
    calls.push(url);
    const value = routes[url] ?? routes[url.split('?')[0]];
    assert.ok(value !== undefined, `Unexpected request ${url}`);
    const answer = typeof value === 'function' ? await value(url, options) : value;
    return answer instanceof Response ? answer.clone() : Response.json(answer);
  };
}
const searches = () => calls.filter(url => url.startsWith('/api/cards?'));
const failure = (status, body = { detail: 'secret-backend-message' }) => Response.json(body, { status });
async function render(tree) {
  if (!root) { container = document.createElement('div'); document.body.append(container); root = createRoot(container); }
  await act(async () => root.render(React.createElement(React.StrictMode, null, tree)));
}
const signedIn = child => React.createElement(AuthProvider, { initialState: { status: 'authenticated', user, error: null } }, child);
async function searchAt(query = '') {
  dom.window.history.replaceState(null, '', `/dashboard/cards${query}`);
  await render(signedIn(React.createElement(CardSearch)));
}
async function detailView(props = {}) {
  await render(signedIn(React.createElement(CardDetailView, { id: 'card1', backPath: '/dashboard/cards?q=test&page=2', selfPath: '/dashboard/cards/card1?q=test&page=2', ...props })));
}
const byLabel = label => [...container.querySelectorAll('label')].find(node => node.textContent === label).control;
const button = name => [...container.querySelectorAll('button')].find(node => node.textContent === name);
const status = () => container.querySelector('[data-testid="search-status"]').textContent;
const press = async name => act(async () => button(name).click());
async function fill(label, value) {
  const input = byLabel(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
}
async function select(label, value) {
  const input = byLabel(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
}
const submit = async () => act(async () => container.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));
/** Stands in for Back and Forward: the address changes without a page action. */
const visit = async query => act(async () => { dom.window.history.replaceState(null, '', `/dashboard/cards${query}`); listeners.forEach(listener => listener()); });

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  root = undefined; container?.remove(); globalThis.fetch = originalFetch; setCookie(undefined);
  calls = []; pushes = []; replacements.length = 0; refreshes.length = 0;
  delete document.visibilityState;
});
after(async () => {
  hooks.deregister(); dom.window.close(); globalThis.FormData = originalFormData;
  if (originalHost === undefined) delete process.env.NEXT_PUBLIC_CARD_IMAGE_HOST; else process.env.NEXT_PUBLIC_CARD_IMAGE_HOST = originalHost;
  await rm(directory, { recursive: true, force: true });
});

test('address state keeps only known fields within their limits', () => {
  const state = search.parseSearch(new URLSearchParams('q=%20Fire%09%20bird%20&set=abc&type=Fire&page=3&next=https://evil.example'));
  assert.deepEqual(state, { q: 'Fire bird', set: 'abc', rarity: '', category: '', type: 'Fire', page: 3 });
  assert.equal(search.searchQuery(state), 'q=Fire+bird&set=abc&type=Fire&page=3');
  for (const value of ['0', '-2', 'abc', '1.5', '']) assert.equal(search.parseSearch({ page: value }).page, 1);
  assert.equal(search.parseSearch({ page: '999999' }).page, 10000);
  assert.equal(search.parseSearch({ q: 'x'.repeat(300) }).q.length, 100);
  assert.equal(search.parseSearch({ q: ['first', 'second'] }).q, 'first');
  assert.equal(search.searchPath(search.EMPTY_SEARCH), '/dashboard/cards');
});

test('every search and card address survives the sign-in return check', () => {
  for (const q of ['charizard', 'Poké Ball', "Farfetch’d & co?", '100% #1 \\ ../..', '//evil.example', 'a+b=c', '🔥 fire', 'line\nbreak']) {
    const state = search.parseSearch({ q, rarity: 'Rare Holo', page: '2' });
    for (const path of [search.searchPath(state), search.cardPath('abc123', state)]) {
      assert.equal(safeReturnPath(path), path, q);
      const login = new URLSearchParams(`next=${encodeURIComponent(path)}`);
      const url = new URL(safeReturnPath(login.get('next')), 'http://localhost');
      assert.deepEqual(search.parseSearch(url.searchParams), state, q);
    }
  }
});

test('a search needs two characters or a filter, and only real card IDs are accepted', () => {
  for (const [input, expected] of [[{}, false], [{ q: 'a' }, false], [{ q: '🔥' }, false], [{ q: 'ab' }, true], [{ set: 's' }, true], [{ type: 'Fire' }, true], [{ page: '2' }, false]]) {
    assert.equal(search.canSearch(search.parseSearch(input)), expected, JSON.stringify(input));
  }
  for (const id of ['abc123', 'brs-154', 'proxy-test-card']) assert.equal(search.isCardId(id), true);
  for (const id of ['sets', 'filters', '..', '.', '', 'a/b', 'a%2Fb', 'a?b', 'x'.repeat(51)]) assert.equal(search.isCardId(id), false, id);
});

test('images load only from the configured secure host', () => {
  assert.equal(allowedImage('https://images.example.test/a.png'), 'https://images.example.test/a.png');
  for (const url of [null, '', 'nonsense', '/local.png', 'http://images.example.test/a.png', 'https://images.example.test.evil.test/a.png',
    'https://user@images.example.test/a.png', 'https://images.example.test:8443/a.png', 'data:image/png;base64,AA', 'javascript:alert(1)']) {
    assert.equal(allowedImage(url), null, String(url));
  }
});

test('card responses are validated before use', async () => {
  api({ '/api/cards': page({ total: null }), '/api/cards/card1': detail() });
  assert.equal((await cardsApi.searchCards('q=test')).total, null);
  assert.equal((await cardsApi.getCard('card1')).prices[0].mid, null);
  assert.equal((await cardsApi.getCardSets()).sets.length, 3);
  assert.equal((await cardsApi.getCardFilters()).types[0], 'Fire');
  for (const [path, body, call] of [
    ['/api/cards', page({ cards: [{ id: 'x' }] }), () => cardsApi.searchCards('q=test')],
    ['/api/cards', page({ page_size: 0 }), () => cardsApi.searchCards('q=test')],
    ['/api/cards/card1', detail({ prices: [price({ low: 'free' })] }), () => cardsApi.getCard('card1')],
    ['/api/cards/card1', detail({ prices: [price({ low: 0 })] }), () => cardsApi.getCard('card1')],
    ['/api/cards/sets', { sets: null }, () => cardsApi.getCardSets()],
    ['/api/cards/filters', [], () => cardsApi.getCardFilters()],
  ]) {
    api({ [path]: body });
    await assert.rejects(call(), error => error.kind === 'invalid-response', path);
  }
});

test('signed-out visitors are sent to login with the same search or card', async () => {
  globalThis.fetch = async () => assert.fail('Missing cookie should not fetch');
  const searchParams = Promise.resolve({ q: 'fire bird', page: '2', junk: 'x' });
  const expected = path => `/login?${new URLSearchParams({ next: path })}`;
  await assert.rejects(CardsSession({ searchParams }).then(element => AuthenticatedCards(element.props)),
    error => error.destination === expected('/dashboard/cards?q=fire+bird&page=2'));
  await assert.rejects(CardSession({ params: Promise.resolve({ id: 'card1' }), searchParams }).then(element => AuthenticatedCards(element.props)),
    error => error.destination === expected('/dashboard/cards/card1?q=fire+bird&page=2'));
  setCookie('revoked'); globalThis.fetch = async () => new Response(null, { status: 401 });
  await assert.rejects(AuthenticatedCards({ returnTo: '/dashboard/cards?type=Fire', children: 'private' }),
    error => error.destination === expected('/dashboard/cards?type=Fire'));
});

test('an unverified session shows no card page and a valid one marks Browse cards current', async () => {
  setCookie('valid'); globalThis.fetch = async () => new Response(null, { status: 503 });
  await render(await AuthenticatedCards({ returnTo: '/dashboard/cards', children: 'private-marker' }));
  assert.equal(container.textContent.includes('private-marker'), false);
  assert.ok(button('Try again'));
  globalThis.fetch = async () => Response.json(user);
  await render(await AuthenticatedCards({ returnTo: '/dashboard/cards', children: 'private-marker' }));
  assert.match(container.textContent, /private-marker/);
  const current = [...container.querySelectorAll('[aria-current="page"]')].map(node => [node.textContent, node.getAttribute('href')]);
  assert.deepEqual(current, [['Browse cards', '/dashboard/cards']]);
});

test('typing does not search; submit does, and only with enough input', async () => {
  api(); await searchAt();
  assert.equal(searches().length, 0); assert.match(status(), /at least 2 characters/);
  await fill('Card name', 'testmon'); assert.equal(searches().length, 0); assert.equal(pushes.length, 0);
  await submit();
  assert.deepEqual(pushes, ['/dashboard/cards?q=testmon']);
  assert.deepEqual([...new Set(searches())], ['/api/cards?q=testmon']);
  assert.equal(status(), 'Page 1 of 3 · 5 cards');
  calls = []; await fill('Card name', 'a'); await submit();
  assert.equal(searches().length, 0); assert.match(status(), /at least 2 characters/);
});

test('results link to each card with the search attached', async () => {
  api(); await searchAt('?q=testmon&page=2');
  const links = [...container.querySelectorAll('ul a')];
  assert.deepEqual(links.map(link => link.getAttribute('href')), ['/dashboard/cards/card1?q=testmon&page=2', '/dashboard/cards/card2?q=testmon&page=2']);
  assert.match(links[0].textContent, /Testmon 1Beta Set · #1/);
  assert.equal(links[0].querySelector('img').getAttribute('src'), 'https://images.example.test/1.png');
  assert.equal(links[0].querySelector('img').getAttribute('alt'), '');
});

test('a filter change searches at once and returns to page 1', async () => {
  api(); await searchAt('?q=testmon&page=3');
  assert.deepEqual(searches().at(-1), '/api/cards?q=testmon&page=3');
  for (const [label, value, expected] of [['Set', 'seta', 'set=seta'], ['Rarity', 'Sparkly Rare', 'rarity=Sparkly+Rare'], ['Card type', 'Trainer', 'category=Trainer'], ['Pokémon type', 'Water', 'type=Water']]) {
    await select(label, value);
    assert.ok(pushes.at(-1).includes(expected), label);
    assert.equal(pushes.at(-1).includes('page='), false, label);
    assert.ok(searches().at(-1).includes(expected), label);
    assert.equal(byLabel(label).value, value, label);
  }
});

test('the address restores the form, and Back and Forward follow it', async () => {
  api(); await searchAt('?q=fire&set=seta&rarity=Common&category=Pokemon&type=Fire&page=2');
  assert.deepEqual(['Card name', 'Set', 'Rarity', 'Card type', 'Pokémon type'].map(label => byLabel(label).value),
    ['fire', 'seta', 'Common', 'Pokemon', 'Fire']);
  assert.equal(searches().at(-1), '/api/cards?q=fire&set=seta&rarity=Common&category=Pokemon&type=Fire&page=2');
  await fill('Card name', 'unsent draft');
  await visit('?q=water');
  assert.equal(byLabel('Card name').value, 'water'); assert.equal(byLabel('Set').value, '');
  assert.equal(searches().at(-1), '/api/cards?q=water');
  await press('Clear');
  assert.equal(pushes.at(-1), '/dashboard/cards'); assert.equal(byLabel('Card name').value, '');
  assert.equal(container.querySelector('ul'), null);
});

test('an older response never replaces a newer one', async () => {
  const waiting = {};
  api({ '/api/cards': (url, options) => new Promise(resolve => { waiting[url] = { resolve, signal: options.signal }; }) });
  await searchAt('?q=older');
  assert.equal(status(), 'Searching cards…');
  await visit('?q=newer');
  assert.equal(waiting['/api/cards?q=older'].signal.aborted, true);
  await act(async () => waiting['/api/cards?q=newer'].resolve(page({ cards: [card(9)], total: 1, has_more: false })));
  await act(async () => waiting['/api/cards?q=older'].resolve(page({ cards: [card(1)] })));
  assert.match(container.textContent, /Testmon 9/); assert.equal(container.textContent.includes('Testmon 1'), false);
});

test('pagination works with and without a total and moves focus to the results', async () => {
  api({ '/api/cards': page({ total: null }) }); await searchAt('?q=testmon');
  assert.equal(status(), 'Page 1');
  assert.equal(button('Previous').disabled, true); assert.equal(button('Next').disabled, false);
  await press('Next');
  assert.equal(pushes.at(-1), '/dashboard/cards?q=testmon&page=2');
  assert.equal(document.activeElement.textContent, 'Results');
  await press('Previous');
  assert.equal(pushes.at(-1), '/dashboard/cards?q=testmon');
  api({ '/api/cards': page({ cards: [card(5)], has_more: false }) }); await visit('?q=testmon&page=3');
  assert.equal(status(), 'Page 3 of 3 · 5 cards'); assert.equal(button('Next').disabled, true);
});

test('a page past the end and an empty result are explained', async () => {
  api({ '/api/cards': page({ cards: [], has_more: false }) }); await searchAt('?q=testmon&page=40');
  assert.equal(status(), 'There are no results on page 40.');
  await press('Go to page 1'); assert.equal(pushes.at(-1), '/dashboard/cards?q=testmon');
  api({ '/api/cards': page({ cards: [], total: 0, has_more: false }) }); await visit('?q=nothing');
  assert.equal(status(), 'No cards match your search.'); assert.equal(container.querySelector('nav[aria-label="Pagination"]'), null);
});

test('stale and incomplete results are marked and can be repeated', async () => {
  api({ '/api/cards': page({ stale: true, incomplete: true }) }); await searchAt('?q=testmon');
  assert.match(container.textContent, /may be out of date/); assert.match(container.textContent, /some matches may be missing/);
  assert.match(container.textContent, /Testmon 1/);
  api(); calls = []; await press('Search again');
  assert.equal(searches().length, 1); assert.equal(container.textContent.includes('may be out of date'), false);
});

test('search errors are generic, retryable and keep the form usable', async () => {
  for (const [response, message] of [
    [failure(503), /temporarily unavailable/], [failure(502), /temporarily unavailable/], [failure(422), /isn’t valid/],
    [() => { throw new TypeError('secret'); }, /couldn’t reach the service/], [{ wrong: true }, /couldn’t load card data/],
  ]) {
    api({ '/api/cards': response }); await searchAt('?q=testmon');
    const alert = container.querySelector('[role="alert"]');
    assert.match(alert.textContent, message); assert.equal(container.textContent.includes('secret'), false);
    assert.ok(byLabel('Card name')); assert.equal(replacements.length, 0);
    await visit('');
  }
  api({ '/api/cards': failure(503) }); await searchAt('?q=testmon');
  api(); await press('Try again'); assert.match(container.textContent, /Testmon 1/);
});

test('an ended session goes to login and returns to the same search', async () => {
  api({ '/api/cards': failure(401) }); await searchAt('?q=testmon&page=2');
  assert.equal(replacements.at(-1), `/login?${new URLSearchParams({ next: '/dashboard/cards?q=testmon&page=2' })}`);
});

test('the set list is grouped by series and can be searched without searching cards', async () => {
  api(); await searchAt();
  const groups = () => [...byLabel('Set').querySelectorAll('optgroup')].map(group => [group.label, [...group.children].map(option => option.textContent)]);
  assert.deepEqual(groups(), [['Second Series', ['Beta Set']], ['First Series', ['Alpha Set']], ['Other sets', ['Loose Set']]]);
  await fill('Find a set', 'first');
  assert.deepEqual(groups(), [['First Series', ['Alpha Set']]]); assert.match(container.textContent, /1 matching sets/);
  assert.equal(searches().length, 0); assert.equal(pushes.length, 0);
});

test('slow, failed or incomplete filter lists leave search usable', async () => {
  api({ '/api/cards/sets': () => new Promise(() => {}), '/api/cards/filters': failure(503) });
  await searchAt('?set=unknown-set&rarity=Gone');
  assert.match(container.textContent, /Loading sets…/); assert.match(container.textContent, /couldn’t load filters/);
  assert.equal(byLabel('Set').value, 'unknown-set'); assert.equal(byLabel('Rarity').value, 'Gone');
  assert.match(container.textContent, /Testmon 1/);
  api(); await press('Retry filters'); assert.equal(container.textContent.includes('couldn’t load filters'), false);
  await act(async () => root.unmount()); root = undefined; container.remove();
  api({ '/api/cards/sets': { ...setList, incomplete: true } }); await searchAt();
  assert.match(container.textContent, /Some sets information is unavailable/); assert.ok(button('Retry sets'));
});

test('card details show prices, source, date, notes and the way back', async () => {
  api({ '/api/cards/card1': detail() }); await detailView();
  assert.equal(container.querySelector('h1').textContent, 'Testmon 1');
  for (const value of ['Beta Set', 'Sparkly Rare', 'Fire', '120', 'Test Artist', 'Reverse holofoil', '$1,019.67', '$1.50', '$990.00',
    'Source: synthmarket · USD · Updated by Synthetic Cards: Dec 20, 2026', 'Prices may not cover 1st Edition or other special printings.',
    'Card data from Synthetic Cards.', 'not affiliated with']) assert.ok(container.textContent.includes(value), value);
  const mid = [...container.querySelectorAll('dt')].find(node => node.textContent === 'Mid').nextElementSibling;
  assert.equal(mid.textContent, 'Unavailable'); assert.equal(container.textContent.includes('$0'), false);
  assert.equal(container.querySelector('img').getAttribute('src'), 'https://images.example.test/large.png');
  assert.equal(container.querySelector('img').getAttribute('alt'), 'Card image: Testmon 1');
  assert.equal(container.querySelector('a').getAttribute('href'), '/dashboard/cards?q=test&page=2');
  assert.equal(container.querySelector('a').textContent, 'Back to search results');
});

test('missing prices, facts and images are unavailable, never zero', async () => {
  api({ '/api/cards/card1': detail({ prices: [], image_url: null, image_large_url: null, hp: null, rarity: null, types: [], stale: true, data_source: null, last_checked_at: null }) });
  await detailView({ backPath: '/dashboard/cards' });
  for (const value of ['Price unavailable.', 'Not available', 'Image unavailable', 'may be out of date', 'Card data source unavailable.', 'Last checked: date unavailable', 'Back to card search']) {
    assert.ok(container.textContent.includes(value), value);
  }
  assert.equal(container.querySelector('img'), null); assert.equal(container.textContent.includes('$'), false);
});

test('unexpected image hosts and failed images show a placeholder', async () => {
  api({ '/api/cards/card1': detail({ image_large_url: 'https://elsewhere.example.test/a.png' }) }); await detailView();
  assert.equal(container.querySelector('img'), null); assert.ok(container.querySelector('[role="img"]'));
  await act(async () => root.unmount()); root = undefined; container.remove();
  api({ '/api/cards/card1': detail() }); await detailView();
  await act(async () => container.querySelector('img').dispatchEvent(new dom.window.Event('error')));
  assert.equal(container.querySelector('img'), null); assert.match(container.textContent, /Image unavailable/);
});

test('unknown cards, outages and ended sessions are handled on the card page', async () => {
  api({ '/api/cards/card1': failure(404) }); await detailView();
  assert.equal(container.querySelector('h1').textContent, 'Card not found');
  await act(async () => root.unmount()); root = undefined; container.remove();
  api(); calls = []; await detailView({ id: 'sets' });
  assert.equal(calls.length, 0); assert.match(container.textContent, /Card not found/);
  await act(async () => root.unmount()); root = undefined; container.remove();
  api({ '/api/cards/card1': failure(503) }); await detailView();
  assert.match(container.querySelector('[role="alert"]').textContent, /temporarily unavailable/);
  api({ '/api/cards/card1': detail() }); await press('Try again'); assert.match(container.textContent, /Test Artist/);
  await act(async () => root.unmount()); root = undefined; container.remove();
  api({ '/api/cards/card1': failure(401) }); await detailView();
  assert.equal(replacements.at(-1), `/login?${new URLSearchParams({ next: '/dashboard/cards/card1?q=test&page=2' })}`);
});

test('a card address cannot choose where the way back goes', async () => {
  for (const [query, back] of [
    [{ next: 'https://evil.example', back: '//evil.example', returnTo: 'javascript:alert(1)' }, '/dashboard/cards'],
    [{ q: ['testmon', 'other'], page: ['2', '9'] }, '/dashboard/cards?q=testmon&page=2'],
    [{ q: '//evil.example', page: '-1' }, '/dashboard/cards?q=%2F%2Fevil.example'],
    [{ set: '..\\..\\x', type: '#Fire', page: 'abc' }, '/dashboard/cards?set=..+..+x&type=Fire'],
  ]) {
    const element = await CardSession({ params: Promise.resolve({ id: 'card1' }), searchParams: Promise.resolve(query) });
    const view = element.props.children.props;
    assert.equal(view.backPath, back);
    assert.equal(safeReturnPath(view.selfPath), view.selfPath);
  }
});

test('an action right after Clear or paging builds on the latest search, not the last render', async () => {
  api(); await searchAt('?q=testmon&type=Water&page=2');
  let release = holdAddress();
  await press('Clear'); await select('Set', 'seta');
  assert.equal(pushes.at(-1), '/dashboard/cards?set=seta');
  await act(async () => release());
  assert.equal(byLabel('Pok\u00e9mon type').value, ''); assert.equal(byLabel('Set').value, 'seta');

  await visit('?q=testmon');
  release = holdAddress();
  await press('Next'); await press('Next');
  assert.equal(pushes.at(-1), '/dashboard/cards?q=testmon&page=3');
  await select('Rarity', 'Common');
  assert.equal(pushes.at(-1), '/dashboard/cards?q=testmon&rarity=Common');
  await act(async () => release());

  release = holdAddress();
  await select('Card type', 'Trainer'); await select('Pok\u00e9mon type', 'Fire');
  assert.equal(pushes.at(-1), '/dashboard/cards?q=testmon&rarity=Common&category=Trainer&type=Fire');
  await act(async () => release());
});

test('text typed before the last search has rendered is kept, and history still replaces it', async () => {
  api(); await searchAt('?q=testmon');
  const release = holdAddress();
  await press('Clear'); await fill('Card name', 'fire');
  await act(async () => release());
  assert.equal(byLabel('Card name').value, 'fire');
  await submit(); await visit('?q=water');
  assert.equal(byLabel('Card name').value, 'water');
  await visit('?q=fire');
  assert.equal(byLabel('Card name').value, 'fire');
});

async function protectedSearch() {
  dom.window.history.replaceState(null, '', '/dashboard/cards?q=testmon');
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  await render(signedIn(React.createElement(DashboardShell, { current: 'cards' }, React.createElement(CardSearch))));
}
const refocus = () => act(async () => window.dispatchEvent(new dom.window.Event('focus')));
function heldMe() {
  let answer;
  routes['/api/auth/me'] = () => new Promise(resolve => { answer = resolve; });
  return response => act(async () => answer(response));
}

test('a same-user recheck hides the page and keeps it, without new requests or a server refresh', async () => {
  api(); await protectedSearch();
  await fill('Card name', 'unsent'); await fill('Find a set', 'alpha');
  const input = byLabel('Card name'); input.focus();
  const before = calls.length;
  const answer = heldMe();
  await refocus();
  const hidden = input.closest('[aria-hidden="true"]');
  assert.ok(hidden?.hasAttribute('inert')); assert.match(hidden.className, /\binvisible\b/);
  assert.equal(hidden.textContent.includes('Signed in as'), false);
  assert.equal(container.textContent.includes(user.email), false);
  assert.match(container.textContent, /Loading cards/);
  input.blur();
  await answer(Response.json(user));
  assert.equal(byLabel('Card name'), input); assert.equal(input.value, 'unsent');
  assert.equal(byLabel('Find a set').value, 'alpha'); assert.equal(input.closest('[aria-hidden], [inert]'), null);
  assert.equal(document.activeElement, input);
  assert.deepEqual(calls.slice(before), ['/api/auth/me']); assert.equal(refreshes.length, 0);
});

test('a recheck that fails or changes identity removes the page and the next one does not restore it', async () => {
  const other = { ...user, id: '22345678-1234-1234-1234-123456789abc', email: 'other@example.com' };
  for (const [name, response] of [['revoked', failure(401)], ['outage', failure(503)], ['identity', Response.json(other)],
    ['email', Response.json({ ...user, email: 'renamed@example.com' })]]) {
    api(); await protectedSearch();
    let answer = heldMe(); await refocus(); await answer(response);
    assert.equal(refreshes.length, name === 'outage' ? 0 : 1, name);
    // A changed email keeps the old page only until the server's new subtree arrives.
    if (name !== 'email') assert.equal(container.querySelector('form[role="search"]'), null, name);
    refreshes.length = 0;
    answer = heldMe(); await refocus();
    if (name !== 'email') assert.equal(container.querySelector('form[role="search"]'), null, name);
    await answer(Response.json(user));
    // Signed in again as the same user: ask the server for a new subtree.
    assert.equal(refreshes.length, 1, name);
    await act(async () => root.unmount()); root = undefined; container.remove(); refreshes.length = 0;
  }
});

test('the search page names the data source sent with the results', async () => {
  api(); await searchAt('?q=testmon');
  assert.match(container.textContent, /come from an external service/);
  api({ '/api/cards': page({ data_source: 'Synthetic Cards' }) }); await visit('?q=water');
  assert.match(container.textContent, /Card data and images come from Synthetic Cards\. Pok/);
  await visit('');
  assert.match(container.textContent, /come from Synthetic Cards/);
  api({ '/api/cards': page({ data_source: 5 }) });
  await assert.rejects(cardsApi.searchCards('q=test'), error => error.kind === 'invalid-response');
});

test('card pages use card wording for loading, unverified and signed-out states', async () => {
  const noDashboardWording = label => assert.equal(/your dashboard|Dashboard content/i.test(container.textContent), false, label);
  for (const element of [
    CardsPage({ searchParams: Promise.resolve({}) }),
    CardPage({ params: Promise.resolve({ id: 'card1' }), searchParams: Promise.resolve({}) }),
  ]) {
    await render(element.props.fallback);
    assert.match(container.querySelector('[role="status"]').textContent, /Loading cards?\u2026/); noDashboardWording('fallback');
  }
  setCookie('valid'); globalThis.fetch = async () => new Response(null, { status: 503 });
  await render(await AuthenticatedCards({ returnTo: '/dashboard/cards', children: 'private-marker' }));
  assert.equal(container.querySelector('h1').textContent, 'Card pages are temporarily unavailable'); noDashboardWording('gate');
  await render(React.createElement(CardsError, { retry: () => {} }));
  assert.equal(container.querySelector('h1').textContent, 'Card pages are temporarily unavailable'); noDashboardWording('boundary');
  for (const [response, message] of [[failure(401), /signed out\. Card content is hidden/], [failure(503), /unverified\. Card content is hidden/]]) {
    await act(async () => root.unmount()); root = undefined; container.remove();
    api(); await protectedSearch();
    const answer = heldMe(); await refocus(); await answer(response);
    assert.match(container.textContent, message); noDashboardWording('shell');
  }
});

test('the loaded card and a missing card are announced from a region that was already there', async () => {
  for (const [response, message] of [[detail(), 'Card loaded: Testmon 1'], [failure(404), 'Card not found']]) {
    let answer;
    api({ '/api/cards/card1': () => new Promise(resolve => { answer = resolve; }) }); await detailView();
    const region = container.querySelector('[data-testid="card-status"]');
    assert.equal(region.getAttribute('role'), 'status'); assert.equal(region.textContent, 'Loading card\u2026');
    await act(async () => answer(response instanceof Response ? response : Response.json(response)));
    assert.equal(container.querySelector('[data-testid="card-status"]'), region);
    assert.equal(region.textContent, message); assert.match(region.className, /sr-only/);
    await act(async () => root.unmount()); root = undefined; container.remove();
  }
});

test('focus stays on the page when a retry button disappears', async () => {
  api({ '/api/cards/card1': failure(503) }); await detailView();
  api({ '/api/cards/card1': detail() }); button('Try again').focus(); await press('Try again');
  assert.notEqual(document.activeElement, document.body);
  assert.ok(document.activeElement.contains(container.querySelector('h1')));
  await act(async () => root.unmount()); root = undefined; container.remove();

  for (const [path, name, label] of [['/api/cards/sets', 'Retry sets', 'Set'], ['/api/cards/filters', 'Retry filters', 'Rarity']]) {
    api({ [path]: failure(503) }); await searchAt();
    api(); button(name).focus(); await press(name);
    assert.equal(document.activeElement, byLabel(label), name);
    await act(async () => root.unmount()); root = undefined; container.remove();
  }
  for (const [first, name] of [[failure(503), 'Try again'], [page({ stale: true }), 'Search again']]) {
    api({ '/api/cards': first }); await searchAt('?q=testmon');
    api(); button(name).focus(); await press(name);
    assert.equal(document.activeElement.textContent, 'Results', name);
    await act(async () => root.unmount()); root = undefined; container.remove();
  }
});

test('a malformed image host setting is a configuration error, not silent placeholders', async () => {
  const output = ts.transpileModule(await readFile('next.config.ts', 'utf8'), { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
  } }).outputText;
  const before = process.env.NEXT_PUBLIC_CARD_IMAGE_HOST;
  let version = 0;
  const configure = async value => {
    process.env.NEXT_PUBLIC_CARD_IMAGE_HOST = value;
    const file = join(directory, `next-config-${version++}.js`);
    await writeFile(file, output);
    return (await import(pathToFileURL(file))).default.env.NEXT_PUBLIC_CARD_IMAGE_HOST;
  };
  try {
    assert.equal(await configure(''), 'assets.tcgdex.net');
    for (const host of ['images.example.test', 'images.example.test:8443']) assert.equal(await configure(host), host);
    for (const value of ['https://images.example.test', 'images.example.test/', 'images.example.test/cards', 'Images.Example.Test',
      ' images.example.test', 'images.example.test:443', 'user@images.example.test', 'images.example.test?x', 'bad host']) {
      await assert.rejects(configure(value), /NEXT_PUBLIC_CARD_IMAGE_HOST must be a host name/, value);
    }
  } finally {
    process.env.NEXT_PUBLIC_CARD_IMAGE_HOST = before;
  }
});

test('a sign-out announced while a recheck is in flight is checked again before anything shows', async () => {
  const nativeChannel = globalThis.BroadcastChannel;
  const listeners = new Set();
  globalThis.BroadcastChannel = class {
    addEventListener(_, listener) { listeners.add(listener); }
    removeEventListener(_, listener) { listeners.delete(listener); }
    postMessage() {}
    close() {}
  };
  try {
    api(); await protectedSearch();
    const answers = [];
    routes['/api/auth/me'] = () => new Promise(resolve => { answers.push(resolve); });
    await refocus();
    await act(async () => listeners.forEach(listener => listener({ data: 'session-changed' })));
    assert.equal(answers.length, 1);
    await act(async () => answers[0](Response.json(user)));
    assert.equal(answers.length, 2);
    assert.ok(container.querySelector('form[role="search"]').closest('[inert]'));
    await act(async () => answers[1](failure(401)));
    assert.equal(container.querySelector('form[role="search"]'), null);
    assert.equal(refreshes.length, 1);
    await act(async () => root.unmount()); root = undefined;
  } finally {
    globalThis.BroadcastChannel = nativeChannel;
  }
});
