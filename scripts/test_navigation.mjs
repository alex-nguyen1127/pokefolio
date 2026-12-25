// React DOM/jsdom tests exercise navigation, Context, logout and error mapping.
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

const directory = await realpath(await mkdtemp(join(tmpdir(), 'pokefolio-navigation-')));
const prefix = pathToFileURL(`${directory}/`).href;
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
await symlink(resolve('node_modules'), join(directory, 'node_modules'));
for (const file of ['lib/auth/events.ts', 'components/auth/logout-button.tsx', 'components/navigation/brand.tsx', 'components/navigation/public-navigation.tsx', 'components/navigation/authenticated-navigation.tsx', 'components/navigation/landing-session.tsx', 'components/navigation/session-notice.tsx', 'app/page.tsx', 'lib/api/client.ts', 'lib/api/errors.ts', 'lib/api/auth.ts', 'lib/auth/types.ts',
  'lib/api/backend-origin.ts', 'lib/auth/server.ts', 'lib/auth/redirect.ts', 'components/auth/auth-provider.tsx',
  'components/auth/login-form.tsx', 'components/auth/login-session.tsx', 'components/auth/login-service-error.tsx', 'app/(auth)/login/page.tsx', 'lib/auth/protected.ts',
  'components/dashboard/use-protected-session.ts', 'components/dashboard/dashboard-shell.tsx', 'components/dashboard/dashboard-loading.tsx', 'components/dashboard/session-error.tsx',
  'components/dashboard/authenticated-dashboard.tsx', 'components/dashboard/protected-layout-session.tsx',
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
const router = { replace: path => replacements.push(path), refresh: () => refreshes.push(true) };
export function useRouter() { return router; }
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
const { DashboardShell } = await import(new URL('components/dashboard/dashboard-shell.js', prefix));
const { LandingSession } = await import(new URL('components/navigation/landing-session.js', prefix));
const { PublicNavigation } = await import(new URL('components/navigation/public-navigation.js', prefix));
const { default: Home } = await import(new URL('app/page.js', prefix));
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/login' });
const originalFetch = globalThis.fetch;
const originalFormData = globalThis.FormData;
globalThis.window = dom.window; globalThis.document = dom.window.document;
globalThis.FormData = dom.window.FormData; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// Initialize React DOM after the DOM exists so it detects modern input events.
const { createRoot } = await import("react-dom/client");
const user = { id: '12345678-1234-1234-1234-123456789abc', email: 'first@example.com', created_at: '2026-12-23T12:00:00Z' };
const nativeBroadcast = globalThis.BroadcastChannel;
const originalURL = dom.window.location.href;
let root; let container; let auth;
function Probe() { auth = useAuth(); return null; }
async function render(tree) {
  replacements.length = 0; refreshes.length = 0;
  if (!root) { container = document.createElement('div'); document.body.append(container); root = createRoot(container); }
  await act(async () => root.render(React.createElement(React.StrictMode, null, tree)));
}
async function mount() {
  globalThis.fetch = async () => assert.fail('No duplicate initialization');
  await render(React.createElement(AuthProvider, { initialState: { status: 'authenticated', user, error: null } },
    React.createElement(Probe), React.createElement(DashboardShell, null, 'private-marker')));
}
const button = () => container.querySelector('button');
const click = async () => { await act(async () => button().click()); };
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  root = undefined; container?.remove(); globalThis.fetch = originalFetch; setCookie(undefined);
  globalThis.BroadcastChannel = nativeBroadcast;
  delete document.visibilityState;
  dom.reconfigure({ url: originalURL });
});
after(async () => { hooks.deregister(); dom.window.close(); globalThis.FormData = originalFormData; await rm(directory, { recursive: true, force: true }); });

test('landing page has public purpose text and Suspense-wrapped session access', () => {
  const tree = Home(); assert.equal(tree.props.children[0].type, React.Suspense);
  assert.equal(tree.props.children[0].props.children.type, LandingSession);
});

test('confirmed anonymous landing offers working auth links without fetching', async () => {
  globalThis.fetch = async () => assert.fail('No cookie should not fetch');
  await render(await LandingSession());
  for (const path of ['/', '/login', '/register']) assert.ok(container.querySelector(`a[href="${path}"]`));
  assert.equal(container.querySelector('a[href="/dashboard"]'), null);
});

test('confirmed authenticated landing links to dashboard without exposing identity', async () => {
  setCookie('valid'); globalThis.fetch = async () => Response.json(user);
  await render(await LandingSession()); assert.ok(container.querySelector('a[href="/dashboard"]'));
  assert.equal(container.querySelector('a[href="/login"]'), null); assert.equal(container.textContent.includes(user.email), false);
});

test('landing verification errors preserve unknown status and retry server validation', async () => {
  setCookie('valid'); globalThis.fetch = async () => new Response('secret', { status: 503 });
  await render(await LandingSession());
  assert.match(container.textContent, /does not mean you have been signed out/);
  assert.equal(container.querySelector('a[href="/login"]'), null); assert.equal(container.textContent.includes('secret'), false);
  await click(); assert.equal(refreshes.length, 1);
});

test('public loading navigation does not infer signed-out state', async () => {
  await render(React.createElement(PublicNavigation, { status: 'loading' }));
  assert.ok(container.querySelector('[role="status"]')); assert.equal(container.querySelector('a[href="/login"]'), null);
});

test('authenticated navigation includes escaped account email and a direct keyboard-accessible sign-out button', async () => {
  await mount(); assert.ok(container.querySelector('nav[aria-label="Account"]'));
  assert.ok(container.querySelector('a[href="/dashboard"]')); assert.match(container.textContent, /Signed in as first@example.com/);
  assert.equal(button().type, 'button'); assert.match(button().textContent, /Sign out/);
});

test('confirmed 204 logout clears Context, hides private content, replaces route and refreshes', async () => {
  await mount(); let count = 0;
  globalThis.fetch = async (path, options) => {
    count++; assert.equal(path, '/api/auth/logout'); assert.equal(options.method, 'POST'); assert.equal(options.body, undefined);
    return new Response(null, { status: 204 });
  };
  await click(); assert.equal(count, 1); assert.equal(auth.status, 'unauthenticated');
  assert.equal(container.textContent.includes('private-marker'), false); assert.equal(container.textContent.includes(user.email), false);
  assert.deepEqual(replacements, ['/login']); assert.equal(refreshes.length, 1);
});

test('401 logout is already signed out and navigates normally', async () => {
  await mount(); globalThis.fetch = async () => Response.json({ detail: 'Not authenticated' }, { status: 401 });
  await click(); assert.equal(auth.status, 'unauthenticated'); assert.deepEqual(replacements, ['/login']);
});

test('duplicate logout attempts are blocked, with pending feedback', async () => {
  await mount(); let resolve; let count = 0;
  globalThis.fetch = () => { count++; return new Promise(done => { resolve = done; }); };
  await act(async () => { button().click(); button().click(); });
  assert.equal(count, 1); assert.equal(button().disabled, true); assert.match(container.textContent, /Signing out. Please wait/);
  await act(async () => resolve(new Response(null, { status: 204 })));
  assert.deepEqual(replacements, ['/login']);
});

test('failed logout retains retry control and labels last-known identity without exposing private children', async () => {
  await mount(); globalThis.fetch = async () => { throw Error('secret-network-message'); };
  await click(); assert.equal(auth.status, 'error'); assert.match(container.textContent, /Last verified account/);
  assert.equal(container.textContent.includes('Signed in as'), false); assert.equal(container.textContent.includes('private-marker'), false);
  assert.equal(container.textContent.includes('secret-network-message'), false); assert.equal(replacements.length, 0);
  assert.match(container.querySelector('[role="alert"]').textContent, /couldn’t confirm/); assert.equal(button().disabled, false);
  globalThis.fetch = async () => new Response(null, { status: 204 }); await click();
  assert.deepEqual(replacements, ['/login']); assert.equal(auth.status, 'unauthenticated');
});

test('403 and unexpected responses remain errors without automatic retries or navigation', async () => {
  await mount(); let count = 0;
  for (const response of [Response.json({ detail: 'Forbidden' }, { status: 403 }), new Response('secret-body', { status: 500 }), Response.json({}, { status: 200 })]) {
    globalThis.fetch = async () => { count++; return response; }; await click();
    assert.equal(auth.status, 'error'); assert.equal(replacements.length, 0); assert.equal(button().disabled, false);
    assert.equal(container.textContent.includes('secret-body'), false);
  }
  assert.equal(count, 3);
});

test('429 cooldown is bounded, blocks retry and never schedules a mutation', async context => {
  await mount(); context.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() }); let count = 0;
  globalThis.fetch = async () => { count++; return Response.json({}, { status: 429, headers: { 'Retry-After': '99999' } }); };
  await click(); assert.match(button().textContent, /300s/); assert.equal(button().disabled, true);
  await act(async () => context.mock.timers.tick(300000)); assert.equal(button().disabled, false); assert.equal(count, 1);
});

test('logout timeout does not claim success', async context => {
  await mount(); context.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.fetch = () => new Promise(() => {});
  await click(); await act(async () => context.mock.timers.tick(15000));
  assert.match(container.querySelector('[role="alert"]').textContent, /timed out/);
  assert.equal(auth.status, 'error'); assert.equal(replacements.length, 0); assert.equal(button().disabled, false);
});

test('unmount does not cancel backend mutation or navigate from stale control', async () => {
  await mount(); let resolve; let signal;
  globalThis.fetch = (path, options) => { signal = options.signal; return new Promise(done => { resolve = done; }); };
  await click(); await act(async () => root.unmount()); root = undefined;
  assert.equal(signal.aborted, false);
  await act(async () => resolve(new Response(null, { status: 204 }))); assert.equal(replacements.length, 0);
});


class TestChannel {
  static channels = new Set();
  static payloads = [];
  listeners = new Set();
  constructor(name) { this.name = name; TestChannel.channels.add(this); }
  addEventListener(_name, listener) { this.listeners.add(listener); }
  removeEventListener(_name, listener) { this.listeners.delete(listener); }
  postMessage(data) {
    TestChannel.payloads.push(data);
    for (const other of TestChannel.channels) {
      if (other !== this && other.name === this.name) {
        for (const listener of other.listeners) queueMicrotask(() => listener({ data }));
      }
    }
  }
  close() { TestChannel.channels.delete(this); }
}
function protectedLocation(visibility = 'visible') {
  dom.reconfigure({ url: 'http://localhost/dashboard' });
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: visibility });
}

test('protected focus revalidation clears revoked state without a duplicate initial read', async () => {
  protectedLocation(); globalThis.BroadcastChannel = undefined;
  await mount(); let reads = 0;
  globalThis.fetch = async () => { reads++; return new Response(null, { status: 401 }); };
  await act(async () => window.dispatchEvent(new dom.window.Event('focus')));
  assert.equal(reads, 1); assert.equal(auth.status, 'unauthenticated');
  assert.equal(container.textContent.includes('private-marker'), false); assert.equal(refreshes.length, 1);
});

test('identity changes hide old page children until a keyed server subtree arrives', async () => {
  protectedLocation(); globalThis.BroadcastChannel = undefined;
  await mount(); const other = { ...user, id: '22345678-1234-1234-1234-123456789abc', email: 'second@example.com' };
  globalThis.fetch = async () => Response.json(other);
  await act(async () => window.dispatchEvent(new dom.window.Event('focus')));
  assert.deepEqual(auth.user, other); assert.equal(container.textContent.includes('private-marker'), false);
  assert.equal(container.textContent.includes(user.email), false); assert.equal(refreshes.length, 1);
});

test('background auth invalidation uses no identities or tokens and ignores unrelated messages', async () => {
  protectedLocation('hidden'); globalThis.BroadcastChannel = TestChannel; TestChannel.payloads = [];
  await mount(); let reads = 0;
  globalThis.fetch = async () => { reads++; return new Response(null, { status: 401 }); };
  const external = new TestChannel('pokefolio-session-change');
  await act(async () => external.postMessage('unrelated')); assert.equal(reads, 0);
  await act(async () => external.postMessage('session-changed'));
  assert.equal(reads, 1); assert.equal(auth.status, 'unauthenticated');
  assert.equal(container.textContent.includes('private-marker'), false); external.close();
});

test('auth invalidation excludes its sender and closes subscriptions on unmount', async () => {
  protectedLocation(); globalThis.BroadcastChannel = TestChannel; TestChannel.payloads = [];
  await mount(); let requests = 0;
  globalThis.fetch = async path => { requests++; assert.equal(path, '/api/auth/logout'); return new Response(null, { status: 204 }); };
  await click(); assert.equal(requests, 1); assert.deepEqual(TestChannel.payloads, ['session-changed']);
  await act(async () => root.unmount()); root = undefined; assert.equal(TestChannel.channels.size, 0);
});


test('persisted page restoration revalidates while normal pageshow avoids redundant reads', async () => {
  protectedLocation(); globalThis.BroadcastChannel = undefined;
  await mount(); let reads = 0;
  globalThis.fetch = async () => { reads++; return new Response(null, { status: 401 }); };
  await act(async () => window.dispatchEvent(new dom.window.PageTransitionEvent('pageshow', { persisted: false })));
  assert.equal(reads, 0);
  await act(async () => window.dispatchEvent(new dom.window.PageTransitionEvent('pageshow', { persisted: true })));
  assert.equal(reads, 1); assert.equal(auth.status, 'unauthenticated');
  assert.equal(container.textContent.includes('private-marker'), false);
});
