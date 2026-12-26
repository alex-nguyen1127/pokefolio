// React DOM/jsdom tests exercise the analytics page, its charts and tables, its
// address and response checks. Next navigation, Link, cookies and the server-only
// marker are mocked in the temporary module graph.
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

const directory = await realpath(await mkdtemp(join(tmpdir(), 'pokefolio-analytics-')));
const prefix = pathToFileURL(`${directory}/`).href;
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
await symlink(resolve('node_modules'), join(directory, 'node_modules'));
for (const file of ['lib/auth/events.ts', 'lib/auth/types.ts', 'lib/auth/server.ts', 'lib/auth/redirect.ts', 'lib/auth/protected.ts', 'lib/api/client.ts', 'lib/api/errors.ts', 'lib/api/auth.ts', 'lib/api/cards.ts', 'lib/api/portfolio.ts', 'lib/api/backend-origin.ts', 'lib/cards/image.ts', 'lib/portfolio/view.ts', 'lib/portfolio/format.ts', 'lib/analytics/view.ts', 'components/auth/auth-provider.tsx', 'components/auth/logout-button.tsx', 'components/navigation/brand.tsx', 'components/navigation/authenticated-navigation.tsx', 'components/dashboard/use-protected-session.ts', 'components/dashboard/dashboard-shell.tsx', 'components/dashboard/dashboard-loading.tsx', 'components/dashboard/session-error.tsx', 'components/cards/card-image.tsx', 'components/cards/use-card-request.ts', 'components/cards/styles.ts', 'components/portfolio/use-portfolio-request.ts', 'components/portfolio/shared.tsx', 'components/portfolio/dashboard-portfolio.tsx', 'components/portfolio/analytics-view.tsx', 'components/portfolio/analytics-charts.tsx', 'components/portfolio/analytics-table.tsx', 'components/portfolio/authenticated-portfolio.tsx', 'app/(portfolio)/dashboard/analytics/page.tsx']) {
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
const { setCookie } = await load('headers.js');
const view = await load('lib/analytics/view.js');
const portfolioApi = await load('lib/api/portfolio.js');
const { safeReturnPath } = await load('lib/auth/redirect.js');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/dashboard/analytics' });
const originalFetch = globalThis.fetch;
globalThis.window = dom.window; globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no layout, so charts are given a size.
globalThis.ResizeObserver = dom.window.ResizeObserver = class {
  constructor(callback) { this.callback = callback; }
  observe(target) { this.callback([{ target, contentRect: { width: 600, height: 260 } }]); }
  unobserve() {}
  disconnect() {}
};
const pushState = dom.window.history.pushState.bind(dom.window.history);
dom.window.history.pushState = (state, title, url) => { pushState(state, title, url); listeners.forEach(listener => listener()); };
const { createRoot } = await import('react-dom/client');
const { AuthProvider } = await load('components/auth/auth-provider.js');
const { AnalyticsView } = await load('components/portfolio/analytics-view.js');
const { AnalyticsSession } = await load('app/(portfolio)/dashboard/analytics/page.js');
await load('components/portfolio/analytics-charts.js');

const user = { id: '12345678-1234-1234-1234-123456789abc', email: 'analytics@example.com', created_at: '2026-12-23T12:00:00Z' };
const api = `/api/users/${user.id}`;
const performancePath = `${api}/analytics/performance`;
const breakdownPath = `${api}/analytics/breakdown`;
const point = (date, more = {}) => ({ date, total_cost: '156.67', priced_cost: '156.67', realized_profit: '21.67', value: '180.00',
  total_profit: '45.00', unpriced_count: 0, estimated: false, ...more });
const unpriced = date => point(date, { priced_cost: '0.00', value: null, total_profit: null, unpriced_count: 1 });
const example = [unpriced('2026-06-01'), unpriced('2026-06-02'), point('2026-06-03'), point('2026-06-04', { estimated: true }),
  point('2026-06-05', { value: '160.00', total_profit: '25.00' }), point('2026-06-06', { value: '150.00', total_profit: '-3.00' })];
const performance = (points = example, first = '2026-06-03') => ({ first_price_date: first, points });
const card = { card_id: 'card1', card_name: 'Testmon', card_number: '4', set_name: 'Beta Set', image_url: null, printing: 'holofoil' };
const ranked = (more = {}) => ({ ...card, quantity: 2, cost: '156.67', value: '200.00', unrealized_profit: '43.33', return_percentage: '27.7', ...more });
const loser = ranked({ card_id: 'card2', card_name: 'Downmon', value: '100.00', unrealized_profit: '-56.67', return_percentage: '-36.2' });
const group = (name, percentage, value, more = {}) => ({ id: name, name, set_name: null, card_number: null, value, percentage, ...more });
const breakdown = (more = {}) => ({
  owned_count: 2,
  totals: { value: '300.00', priced_cost: '313.34', unrealized_profit: '-13.34', realized_profit: '21.67', unpriced_count: 0,
    unpriced_cost: '0.00', total_cost: '313.34', total_profit: '8.33' },
  allocation: { set: [group('Beta Set', '100.0', '300.00')],
    card: [group('Testmon', '66.7', '200.00', { set_name: 'Beta Set', card_number: '4' }), group('Downmon', '33.3', '100.00', { set_name: 'Beta Set', card_number: '5' })],
    rarity: [group('Unknown', '100.0', '300.00')] },
  best: { by_percentage: [ranked()], by_amount: [ranked()] }, worst: { by_percentage: [loser], by_amount: [] },
  sales: [{ ...card, quantity_sold: 1, quantity_owned: 2, realized_profit: '21.67' }], ...more,
});
const emptyRanking = { by_percentage: [], by_amount: [] };
const nothing = breakdown({ owned_count: 0, sales: [], allocation: { set: [], card: [], rarity: [] }, best: emptyRanking, worst: emptyRanking });

let root; let container; let calls = []; let routes = {};
const portfolioPath = `${api}/portfolio`;
/** The dashboard's list, asked only to learn whether any holding has a printing. */
const holdings = (printings, more = {}) => ({
  totals: { value: null, priced_cost: '0.00', unrealized_profit: null, realized_profit: '0.00', unpriced_count: 1, unpriced_cost: '2.00' },
  holdings: printings.map(printing => ({ ...card, printing, quantity: 1, average_cost: '2.00', cost: '2.00', realized_profit: '0.00',
    market_price: null, value: null, unrealized_profit: null, price_updated_at: null })),
  page: 1, page_size: 24, total: printings.length, owned_count: printings.length, sets: [], ...more,
});
/** Routes are keyed by "METHOD path"; a value is data, a Response, or a function. */
function serve(overrides = {}) {
  routes = { [`GET ${performancePath}`]: performance(), [`GET ${breakdownPath}`]: breakdown(),
    [`GET ${portfolioPath}`]: holdings(['holofoil']), ...overrides };
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method ?? 'GET';
    calls.push({ method, url, signal: options.signal });
    const value = routes[`${method} ${url}`] ?? routes[`${method} ${url.split('?')[0]}`];
    assert.ok(value !== undefined, `Unexpected request ${method} ${url}`);
    const answer = typeof value === 'function' ? await value(url) : value;
    return answer instanceof Response ? answer.clone() : Response.json(answer);
  };
}
const sent = path => calls.filter(call => call.url.split('?')[0] === path);
const failure = status => Response.json({ detail: 'secret-backend-message' }, { status });
const signedIn = child => React.createElement(AuthProvider, { initialState: { status: 'authenticated', user, error: null } }, child);
/** Lets requests and the lazily loaded charts finish. */
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
async function analytics(query = '') {
  dom.window.history.replaceState(null, '', `/dashboard/analytics${query}`);
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(React.createElement(React.StrictMode, null, signedIn(React.createElement(AnalyticsView)))));
  await settle();
}
const text = () => container.textContent;
const region = name => container.querySelector(`section[aria-label="${name}"]`);
const button = (name, within = container) => [...within.querySelectorAll('button')].find(node => node.textContent === name);
async function press(name, within) { await act(async () => button(name, within).click()); await settle(); }
const tableRows = caption => [...container.querySelectorAll('table')].find(node => node.caption.textContent === caption)
  .querySelectorAll('tbody tr');
const cells = row => [...row.children].map(cell => cell.textContent);

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  root = undefined; container?.remove(); globalThis.fetch = originalFetch; setCookie(undefined);
  calls = []; replacements.length = 0;
});
after(async () => {
  hooks.deregister(); dom.window.close();
  await rm(directory, { recursive: true, force: true });
});

test('the address keeps only known choices and survives sign-in', () => {
  const state = view.parseAnalytics(new URLSearchParams('range=3m&split=card&rank=amount&next=https://evil.example'));
  assert.deepEqual(state, { range: '3m', split: 'card', rank: 'amount' });
  assert.equal(view.analyticsPath(state), '/dashboard/analytics?range=3m&split=card&rank=amount');
  assert.deepEqual(view.parseAnalytics({ range: '2y', split: ['rarity', 'x'], rank: '' }), { range: '1y', split: 'rarity', rank: 'percent' });
  assert.equal(view.analyticsPath(view.parseAnalytics({})), '/dashboard/analytics');
  assert.equal(safeReturnPath(view.analyticsPath(state)), view.analyticsPath(state));
});

test('the browser time zone is sent, and UTC when there is none', () => {
  assert.equal(view.performanceQuery(view.parseAnalytics({}), 'America/New_York'), 'range=1y&tz=America%2FNew_York');
  const original = Intl.DateTimeFormat.prototype.resolvedOptions;
  try {
    for (const timeZone of [undefined, '', 'Etc/Unknown']) {
      Intl.DateTimeFormat.prototype.resolvedOptions = () => ({ timeZone });
      assert.equal(view.timeZone(), 'UTC');
    }
  } finally { Intl.DateTimeFormat.prototype.resolvedOptions = original; }
});

test('signing in returns to the chosen view', async () => {
  const props = { searchParams: Promise.resolve({ range: 'all', rank: 'amount' }) };
  const gate = await AnalyticsSession(props);
  await assert.rejects(gate.type(gate.props), error =>
    error.destination === `/login?${new URLSearchParams({ next: '/dashboard/analytics?range=all&rank=amount' })}`);
});

test('analytics responses are validated before use', async () => {
  for (const bad of [{}, performance([point('2026-06-01', { value: 5 })]), performance([point('June 1')])]) {
    serve({ [`GET ${performancePath}`]: bad });
    await assert.rejects(portfolioApi.getPerformance(user.id, 'range=1y&tz=UTC'), error => error.kind === 'invalid-response');
  }
  serve({ [`GET ${breakdownPath}`]: breakdown({ allocation: { set: [] } }) });
  await assert.rejects(portfolioApi.getBreakdown(user.id), error => error.kind === 'invalid-response');
});

test('the summary shows the server amounts with words for profit and loss', async () => {
  serve(); await analytics();
  const summary = region('Summary').textContent;
  for (const expected of ['Portfolio value$300.00', 'Total cost$313.34', 'Unrealized profit-$13.34 loss', 'Realized profit+$21.67 profit', 'Total profit+$8.33 profit']) {
    assert.ok(summary.includes(expected), expected);
  }
  assert.match(sent(performancePath)[0].url, /\?range=1y&tz=/);
});

test('each chart table has the same days, with unavailable amounts never shown as zero', async () => {
  serve(); await analytics();
  assert.equal(container.querySelectorAll('table').length, 0);
  for (const name of ['Value against cost', 'Profit']) {
    await act(async () => container.querySelector(`button[aria-label="Show as table: ${name}"]`).click());
  }
  const value = tableRows('Value against cost');
  assert.equal(value.length, example.length);
  assert.deepEqual(cells(value[0]), ['Jun 1, 2026', 'Unavailable', '$156.67', 'None priced', 'No', '1']);
  assert.deepEqual(cells(value[3]), ['Jun 4, 2026', '$180.00', '$156.67', '$156.67', 'Yes', '0']);
  assert.deepEqual(cells(tableRows('Profit')[5]), ['Jun 6, 2026', '-$3.00 loss', '+$21.67 profit', 'No', '0']);
});

test('estimated stretches are dashed, series differ by dash, and gaps have no line', async () => {
  serve(); await analytics();
  const path = (series, stretch) => container.querySelector(`path[data-series="${series}"][data-stretch="${stretch}"]`);
  assert.equal(path('value', 'estimated').getAttribute('stroke-dasharray'), '7 5');
  // Days 3 to 5 around the carried day are one dashed run; day 5 to 6 is measured.
  assert.equal(path('value', 'estimated').getAttribute('d').match(/L/g).length, 2);
  assert.equal(path('value', 'measured').getAttribute('d').match(/L/g).length, 1);
  assert.equal(path('value', 'measured').getAttribute('stroke-dasharray'), null);
  assert.equal(path('total_cost', 'estimated'), null);
  assert.equal(path('total_cost', 'measured').getAttribute('d').match(/L/g).length, 5);
  const dashes = ['value', 'total_cost', 'priced_cost'].map(series => path(series, 'measured').getAttribute('stroke-dasharray'));
  assert.equal(new Set(dashes).size, 3);
});

test('one day is drawn as a point and explained', async () => {
  serve({ [`GET ${performancePath}`]: performance([point('2026-06-05')], '2026-06-05') }); await analytics();
  assert.ok(container.querySelector('circle[data-dot="value"]'));
  assert.ok(container.querySelector('circle[data-dot="total_profit"]'));
  assert.match(text(), /Only one day of prices so far/);
});

test('allocation, ranking and sales follow the switches, which stay in the address', async () => {
  serve(); await analytics();
  assert.match(region('Allocation').textContent, /Beta Set100\.0% · \$300\.00/);
  assert.match(region('Best and worst').textContent, /\+\$43\.33 profit · \+27\.7%/);
  assert.match(region('Best and worst').textContent, /-\$56\.67 loss · -36\.2%/);
  assert.equal(region('Sales by realized profit').querySelector('a').getAttribute('href'), '/dashboard/holdings/card1');
  const before = calls.length;
  await press('Card', region('Allocation'));
  assert.match(region('Allocation').textContent, /TestmonBeta Set · #466\.7% · \$200\.00/);
  await press('Dollars', region('Best and worst'));
  assert.match(region('Best and worst').textContent, /No holding is at a loss/);
  assert.equal(window.location.search, '?split=card&rank=amount');
  assert.equal(calls.length, before, 'switching these asks for nothing');
  await press('1 month', region('Performance'));
  assert.equal(window.location.search, '?range=1m&split=card&rank=amount');
  assert.match(sent(performancePath).at(-1).url, /range=1m/);
});

test('a failed request offers a retry that loads the page', async () => {
  let fail = true;
  serve({ [`GET ${breakdownPath}`]: () => fail ? failure(503) : breakdown() }); await analytics();
  assert.match(container.querySelector('[role="alert"]').textContent, /couldn’t load/);
  assert.doesNotMatch(text(), /secret-backend|\$300/);
  fail = false;
  await press('Try again');
  assert.ok(region('Summary'));
});

test('an ended session goes to sign-in with the same view', async () => {
  serve({ [`GET ${performancePath}`]: failure(401) }); await analytics('?range=3m');
  assert.deepEqual(replacements.slice(-1), [`/login?${new URLSearchParams({ next: '/dashboard/analytics?range=3m' })}`]);
});

test('with no holdings and no history only the start message is shown', async () => {
  serve({ [`GET ${breakdownPath}`]: nothing }); await analytics();
  assert.match(text(), /Your portfolio starts here/);
  assert.equal(region('Performance'), null);
});

test('everything sold still shows the history and sales', async () => {
  serve({ [`GET ${breakdownPath}`]: { ...nothing, sales: breakdown().sales } }); await analytics();
  assert.match(text(), /Your portfolio starts here/);
  assert.ok(region('Performance')); assert.ok(region('Sales by realized profit'));
});

test('with no saved price, refreshing prices loads the analytics again', async () => {
  let priced = false;
  serve({
    [`GET ${performancePath}`]: () => priced ? performance() : performance([unpriced('2026-06-01')], null),
    [`POST ${api}/portfolio/refresh-prices`]: () => { priced = true; return { updated: 1, failed: 0, remaining: 0 }; },
  });
  await analytics();
  assert.match(text(), /No saved price yet/);
  await press('Refresh prices');
  assert.doesNotMatch(text(), /No saved price yet/);
  assert.match(text(), /Prices updated for 1 card\./);
  assert.equal(sent(performancePath).length >= 2 && sent(breakdownPath).length >= 2, true);
});

const noHistory = () => performance([unpriced('2026-06-01')], null);
function held() {
  let release; const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}

test('changing range, split or ranking does not stop a first price refresh', async () => {
  const refresh = held(); const later = held();
  serve({
    [`GET ${performancePath}`]: async url => { if (url.includes('range=3m')) await later.promise; return noHistory(); },
    [`POST ${api}/portfolio/refresh-prices`]: async () => { await refresh.promise; return { updated: 1, failed: 0, remaining: 0 }; },
  });
  await analytics();
  await press('Refresh prices');
  await press('3 months', region('Performance'));
  await press('Card', region('Allocation'));
  await press('Dollars', region('Best and worst'));
  assert.match(region('Prices').textContent, /Refreshing prices…/);
  assert.equal(sent(`${api}/portfolio/refresh-prices`)[0].signal.aborted, false);
  later.release(); await settle();
  refresh.release(); await settle();
  assert.match(region('Prices').textContent, /Prices updated for 1 card\./);
  assert.equal(sent(`${api}/portfolio/refresh-prices`).length, 1);
});

test('a range that fails to load is reported without stopping the refresh', async () => {
  const refresh = held(); let fail = true;
  serve({
    [`GET ${performancePath}`]: url => url.includes('range=3m') && fail ? failure(503) : noHistory(),
    [`POST ${api}/portfolio/refresh-prices`]: async () => { await refresh.promise; return { updated: 1, failed: 0, remaining: 0 }; },
  });
  await analytics();
  await press('Refresh prices');
  await press('3 months', region('Performance'));
  assert.match(region('Performance').querySelector('[role="alert"]').textContent, /couldn’t load/);
  assert.equal(sent(`${api}/portfolio/refresh-prices`)[0].signal.aborted, false);
  fail = false;
  await press('Try again', region('Performance'));
  assert.equal(region('Performance').querySelector('[role="alert"]'), null);
  refresh.release(); await settle();
  assert.match(region('Prices').textContent, /Prices updated for 1 card\./);
});

test('with nothing priced the summary says so instead of showing zero', async () => {
  const data = breakdown();
  serve({ [`GET ${breakdownPath}`]: { ...data, totals: { ...data.totals, value: null, priced_cost: '0.00',
    unrealized_profit: null, total_profit: null, unpriced_count: 2, unpriced_cost: '313.34' } } });
  await analytics();
  assert.match(region('Summary').textContent, /Cost of priced holdings: None priced\./);
  assert.doesNotMatch(region('Summary').textContent, /\$0\.00/);
});

test('holdings that all lack a printing are told so, with no refresh offered', async () => {
  serve({ [`GET ${performancePath}`]: noHistory(), [`GET ${portfolioPath}`]: holdings([null, null]) });
  await analytics();
  assert.match(region('Prices').textContent, /A price needs a printing, and none of your holdings has one/);
  assert.equal(button('Refresh prices'), undefined);
  assert.equal(region('Prices').querySelector('a').getAttribute('href'), '/dashboard/transactions');
});

test('a printing on a later page, or a failed check, keeps the refresh', async () => {
  serve({
    [`GET ${performancePath}`]: noHistory(),
    [`GET ${portfolioPath}`]: url => url.includes('page=2') ? holdings(['holofoil'], { page: 2, total: 25 }) : holdings([null], { total: 25 }),
  });
  await analytics();
  assert.ok(button('Refresh prices'));
  assert.ok(sent(portfolioPath).some(call => call.url.endsWith('?page=2')));
  await act(async () => root.unmount()); root = undefined; container.remove();
  serve({ [`GET ${performancePath}`]: noHistory(), [`GET ${portfolioPath}`]: failure(503) });
  await analytics();
  assert.ok(button('Refresh prices'));
});

test('with prices saved, the holdings list is never asked for', async () => {
  serve(); await analytics();
  assert.equal(sent(portfolioPath).length, 0);
});
