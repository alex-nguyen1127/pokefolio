// React DOM/jsdom tests exercise the real form, API operations, and error mapping.
// Next navigation, Link, cookies and the server-only marker are mocked in the
// temporary module graph; the live Python test exercises actual Next routing.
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

const directory = await realpath(await mkdtemp(join(tmpdir(), 'pokefolio-dashboard-')));
const prefix = pathToFileURL(`${directory}/`).href;
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
await symlink(resolve('node_modules'), join(directory, 'node_modules'));
for (const file of ['lib/auth/events.ts', 'components/auth/logout-button.tsx', 'components/navigation/brand.tsx', 'components/navigation/public-navigation.tsx', 'components/navigation/authenticated-navigation.tsx', 'components/navigation/landing-session.tsx', 'components/navigation/session-notice.tsx', 'app/page.tsx', 'lib/api/client.ts', 'lib/api/errors.ts', 'lib/api/auth.ts', 'lib/auth/types.ts',
  'lib/api/backend-origin.ts', 'lib/auth/server.ts', 'lib/auth/redirect.ts', 'components/auth/auth-provider.tsx',
  'components/auth/login-form.tsx', 'components/auth/login-session.tsx', 'components/auth/login-service-error.tsx', 'app/(auth)/login/page.tsx', 'lib/auth/protected.ts',
  'components/dashboard/use-protected-session.ts', 'components/dashboard/dashboard-shell.tsx', 'components/dashboard/dashboard-loading.tsx', 'components/dashboard/session-error.tsx',
  'components/dashboard/authenticated-dashboard.tsx', 'components/dashboard/protected-layout-session.tsx',
  'components/portfolio/dashboard-portfolio.tsx', 'components/portfolio/shared.tsx', 'components/portfolio/use-portfolio-request.ts',
  'components/cards/card-image.tsx', 'components/cards/use-card-request.ts', 'components/cards/styles.ts', 'lib/api/portfolio.ts',
  'lib/portfolio/view.ts', 'lib/portfolio/format.ts', 'lib/cards/image.ts',
  'app/(protected)/layout.tsx', 'app/(protected)/error.tsx', 'app/(protected)/dashboard/page.tsx', 'app/(protected)/dashboard/loading.tsx']) {
  const source = await readFile(`src/${file}`, 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const destination = join(directory, file.replace(/\.tsx?$/, '.js'));
  await mkdir(join(destination, '..'), { recursive: true });
  await writeFile(destination, output);
}
await writeFile(join(directory, 'navigation.js'), `
export const replacements = []; export const refreshes = [];
export function useSearchParams() { return new URLSearchParams(); }
export function useRouter() { return { replace: path => replacements.push(path), refresh: () => refreshes.push(true) }; }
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
await writeFile(join(directory, "connection.js"), "export async function connection() {};");
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(prefix) && specifier === "next/server") return { url: new URL("connection.js", prefix).href, shortCircuit: true };
  if (context.parentURL?.startsWith(prefix)) {
    if (specifier === 'server-only' || specifier === 'next/headers') return { url: new URL(specifier === 'server-only' ? 'server-only.js' : 'headers.js', prefix).href, shortCircuit: true };
    if (specifier === 'next/navigation' || specifier === 'next/link') {
      return { url: new URL(specifier === 'next/navigation' ? 'navigation.js' : 'link.js', prefix).href, shortCircuit: true };
    }
    if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return nextResolve(`${specifier}.js`, context);
  }
  return nextResolve(specifier, context);
} });
const { replacements, refreshes } = await import(new URL('navigation.js', prefix));
const { setCookie } = await import(new URL('headers.js', prefix));
const { AuthProvider, useAuth } = await import(new URL('components/auth/auth-provider.js', prefix));
const { AuthenticatedDashboard } = await import(new URL('components/dashboard/authenticated-dashboard.js', prefix));
const { ProtectedLayoutSession } = await import(new URL('components/dashboard/protected-layout-session.js', prefix));
const { default: ProtectedLayout } = await import(new URL('app/(protected)/layout.js', prefix));
const { default: ProtectedError } = await import(new URL('app/(protected)/error.js', prefix));
const { default: DashboardPage } = await import(new URL('app/(protected)/dashboard/page.js', prefix));
const { default: Loading } = await import(new URL('app/(protected)/dashboard/loading.js', prefix));
const { requireProtectedSession } = await import(new URL('lib/auth/protected.js', prefix));
const { DashboardShell } = await import(new URL('components/dashboard/dashboard-shell.js', prefix));
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/login' });
const originalFetch = globalThis.fetch;
const originalFormData = globalThis.FormData;
globalThis.window = dom.window; globalThis.document = dom.window.document;
globalThis.FormData = dom.window.FormData; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// Initialize React DOM after the DOM exists so it detects modern input events.
const { createRoot } = await import("react-dom/client");
const user = { id: '12345678-1234-1234-1234-123456789abc', email: 'first@example.com', created_at: '2026-12-23T12:00:00Z' };
let root; let container; let auth;
function Probe() { auth = useAuth(); return null; }
async function render(tree) {
  replacements.length = 0; refreshes.length = 0;
  if (!root) { container = document.createElement('div'); document.body.append(container); root = createRoot(container); }
  await act(async () => root.render(React.createElement(React.StrictMode, null, tree)));
}
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  root = undefined; container?.remove(); globalThis.fetch = originalFetch; setCookie(undefined);
});
after(async () => { hooks.deregister(); dom.window.close(); globalThis.FormData = originalFormData; await rm(directory, { recursive: true, force: true }); });

test('layout and page explicitly cover request-time work with Suspense', () => {
  const layout = ProtectedLayout({ children: 'child' });
  assert.equal(layout.props.children.type, React.Suspense);
  assert.equal(layout.props.children.props.children.type, ProtectedLayoutSession);
  assert.equal(DashboardPage().type, React.Suspense);
});

test('both page and layout independently reject missing sessions', async () => {
  globalThis.fetch = async () => assert.fail('Missing cookie should not fetch');
  for (const operation of [() => AuthenticatedDashboard(), () => ProtectedLayoutSession({ children: 'private-marker' })]) {
    await assert.rejects(operation(), error => error.destination === '/login?next=%2Fdashboard');
  }
});

test('invalid, expired or revoked sessions receiving 401 redirect rather than render', async () => {
  for (const token of ['invalid', 'expired', 'revoked']) {
    setCookie(token); globalThis.fetch = async () => new Response(null, { status: 401 });
    await assert.rejects(AuthenticatedDashboard(), error => error.destination === '/login?next=%2Fdashboard');
  }
});

test('return destinations are validated before building login URL', async () => {
  for (const [path, expected] of [['https://evil.example', '/dashboard'], ['/dashboard/holdings?page=2', '/dashboard/holdings?page=2']]) {
    await assert.rejects(requireProtectedSession(path), error => error.destination === `/login?${new URLSearchParams({ next: expected })}`);
  }
});

test('validated User seeds page-scoped provider, with no browser initialization', async () => {
  setCookie('valid'); globalThis.fetch = async () => Response.json(user);
  const tree = await AuthenticatedDashboard();
  assert.equal(tree.type, AuthProvider); assert.deepEqual(tree.props.initialState.user, user);
  assert.ok(tree.key.startsWith(`${user.id}:${user.email}:`));
  // The portfolio request is the only one the browser may make here.
  const requested = [];
  globalThis.fetch = async path => {
    requested.push(path);
    if (path !== `/api/users/${user.id}/portfolio`) return assert.fail('Unexpected browser /me initialization');
    return Response.json({ totals: { value: '0.00', priced_cost: '0.00', unrealized_profit: '0.00', realized_profit: '0.00',
      unpriced_count: 0, unpriced_cost: '0.00' }, holdings: [], page: 1, page_size: 24, total: 0, owned_count: 0, sets: [] });
  };
  await render(React.cloneElement(tree, {}, React.createElement(React.Fragment, null, React.createElement(Probe), tree.props.children)));
  assert.equal(auth.status, 'authenticated'); assert.deepEqual(auth.user, user);
  assert.match(container.textContent, /first@example.com/); assert.match(container.textContent, /Welcome/);
  assert.match(container.textContent, /Your portfolio starts here/); assert.match(container.querySelector('button').textContent, /Sign out/);
  assert.ok(container.querySelector('nav[aria-label="Account"]'));
  assert.ok(requested.length); assert.deepEqual([...new Set(requested)], [`/api/users/${user.id}/portfolio`]);
});

test('identity changes remount provider rather than keeping earlier user state', async () => {
  setCookie('first'); globalThis.fetch = async () => Response.json(user);
  await render(await AuthenticatedDashboard()); assert.match(container.textContent, /first@example.com/);
  const other = { ...user, id: '22345678-1234-1234-1234-123456789abc', email: 'second@example.com' };
  setCookie('second'); globalThis.fetch = async () => Response.json(other);
  const tree = await AuthenticatedDashboard();
  globalThis.fetch = async () => assert.fail('No initialization after remount');
  await render(tree); assert.match(container.textContent, /second@example.com/); assert.equal(container.textContent.includes(user.email), false);
});

test('verification failures hide children and offer refresh retry without a login redirect', async () => {
  setCookie('valid');
  for (const response of [undefined, new Response('secret-backend-message', { status: 503 }), Response.json({ invalid: true })]) {
    globalThis.fetch = async () => { if (!response) throw Error('secret'); return response.clone(); };
    const layout = await ProtectedLayoutSession({ children: React.createElement('p', null, 'private-marker') });
    await render(layout); assert.equal(container.textContent.includes('private-marker'), false);
    assert.equal(container.textContent.includes('secret'), false);
    await render(await AuthenticatedDashboard()); assert.equal(container.textContent.includes(user.email), false);
    await act(async () => container.querySelector('button').click()); assert.equal(refreshes.length, 1);
    assert.equal(replacements.length, 0);
  }
});

test('error boundary ignores raw exceptions and shows no protected children', async () => {
  let retried = 0;
  await render(React.createElement(ProtectedError, { error: Error('secret-token private-marker'), retry: () => { retried++; } }));
  assert.equal(container.textContent.includes('secret-token'), false); assert.match(container.textContent, /Try again/);
  await act(async () => container.querySelector('button').click()); assert.equal(retried, 1);
});

test('loading fallbacks carry accessible feedback without identity or portfolio details', async () => {
  await render(React.createElement(Loading)); assert.ok(container.querySelector('[role="status"]'));
  assert.match(container.textContent, /Loading your dashboard/); assert.equal(container.textContent.includes(user.email), false);
  const fallback = ProtectedLayout({ children: 'private-marker' }).props.children.props.fallback;
  await render(fallback); assert.equal(container.textContent.includes('private-marker'), false);
});

test('client shell hides its children when Context session verification fails', async () => {
  let resolve;
  globalThis.fetch = () => new Promise(done => { resolve = done; });
  await render(React.createElement(AuthProvider, null,
    React.createElement(DashboardShell, null, 'private-marker')));
  assert.equal(container.textContent.includes('private-marker'), false);
  await act(async () => resolve(new Response(null, { status: 401 })));
  assert.equal(container.textContent.includes('private-marker'), false);
});

test('email text is escaped rather than interpreted as markup', async () => {
  setCookie('valid'); const email = '<img src=x onerror=alert(1)>@example.com';
  globalThis.fetch = async () => Response.json({ ...user, email });
  await render(await AuthenticatedDashboard());
  assert.ok(container.textContent.includes(email)); assert.equal(container.querySelector('img'), null);
});


test('fresh same-user validation replaces a cached signed-out provider', async () => {
  setCookie('valid'); globalThis.fetch = async () => Response.json(user);
  const first = await AuthenticatedDashboard(); await render(first);
  globalThis.fetch = async () => new Response(null, { status: 204 });
  await act(async () => container.querySelector('button').click());
  assert.equal(container.textContent.includes('Welcome to your dashboard'), false);
  globalThis.fetch = async () => Response.json(user);
  const second = await AuthenticatedDashboard(); assert.notEqual(first.key, second.key);
  await render(second); assert.ok(container.textContent.includes('Welcome to your dashboard'));
});
