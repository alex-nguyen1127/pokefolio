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

const directory = await realpath(await mkdtemp(join(tmpdir(), 'pokefolio-login-')));
const prefix = pathToFileURL(`${directory}/`).href;
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
await symlink(resolve('node_modules'), join(directory, 'node_modules'));
for (const file of ['lib/auth/events.ts', 'lib/api/client.ts', 'lib/api/errors.ts', 'lib/api/auth.ts', 'lib/auth/types.ts',
  'lib/api/backend-origin.ts', 'lib/auth/server.ts', 'lib/auth/redirect.ts', 'components/auth/auth-provider.tsx',
  'components/auth/login-form.tsx', 'components/auth/login-session.tsx', 'components/auth/login-service-error.tsx', 'app/(auth)/login/page.tsx']) {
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
const { LoginForm } = await import(new URL('components/auth/login-form.js', prefix));
const { AuthProvider, useAuth } = await import(new URL('components/auth/auth-provider.js', prefix));
const { LoginSession } = await import(new URL('components/auth/login-session.js', prefix));
const { default: LoginPage } = await import(new URL('app/(auth)/login/page.js', prefix));
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/login' });
const originalFetch = globalThis.fetch;
const originalFormData = globalThis.FormData;
globalThis.window = dom.window; globalThis.document = dom.window.document;
globalThis.FormData = dom.window.FormData; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// Initialize React DOM after the DOM exists so it detects modern input events.
const { createRoot } = await import("react-dom/client");
const user = { id: '12345678-1234-1234-1234-123456789abc', email: 'trainer@example.com', created_at: '2026-12-23T12:00:00Z' };
const signedOut = { status: 'unauthenticated', user: null, error: null };
let root; let container; let calls; let auth;
function Probe() { auth = useAuth(); return null; }
async function mount(props = {}, initialState = signedOut, tree) {
  calls = []; replacements.length = 0; refreshes.length = 0;
  if (!tree) globalThis.fetch = async (path, options) => { calls.push({ path, options }); return Response.json(user); };
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  const children = React.createElement(React.Fragment, null, React.createElement(Probe), React.createElement(LoginForm, props));
  await act(async () => root.render(React.createElement(React.StrictMode, null,
    tree ?? React.createElement(AuthProvider, { initialState }, children))));
}
const input = name => container.querySelector(`input[name="${name}"]`);
const button = () => container.querySelector('button[type="submit"]');
function fill(email = user.email, password = 'valid-password-123') { input('email').value = email; input('password').value = password; }
function dispatchSubmit() { container.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); }
async function submit() { await act(async () => dispatchSubmit()); }
function fieldError(name, pattern) {
  assert.equal(input(name).getAttribute('aria-invalid'), 'true');
  assert.ok(input(name).getAttribute('aria-describedby').split(' ').some(id => pattern.test(document.getElementById(id)?.textContent ?? '')));
}
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  root = undefined; container?.remove(); globalThis.fetch = originalFetch; setCookie(undefined);
});
after(async () => { hooks.deregister(); dom.window.close(); globalThis.FormData = originalFormData; await rm(directory, { recursive: true, force: true }); });

test('labels, current-password autocomplete, registration link, POST fallback, and seeded provider', async () => {
  await mount(); assert.equal(auth.status, 'unauthenticated'); assert.equal(calls.length, 0);
  assert.equal(input('password').autocomplete, 'current-password'); assert.equal(input('email').autocomplete, 'email');
  assert.ok(container.querySelector('label[for="login-password"]')); assert.ok(container.querySelector('a[href="/register"]'));
  assert.equal(container.querySelector('form').method, 'post');
});

test('required fields, email format/length, and password length', async () => {
  await mount(); await submit(); fieldError('email', /Enter/); fieldError('password', /Enter/);
  assert.equal(document.activeElement, input('email'));
  for (const email of ['invalid', 'a@localhost', `${'a'.repeat(244)}@example.com`]) {
    fill(email); await submit(); fieldError('email', /valid|255/);
  }
  for (const password of ['x'.repeat(11), 'x'.repeat(129)]) { fill(user.email, password); await submit(); fieldError('password', /12 and 128/); }
  assert.equal(calls.length, 0);
});

test('correct unchanged payload, Context update, safe replacement and server refresh', async () => {
  await mount({ returnTo: '/dashboard/holdings?page=2' }); fill('Trainer@example.com', '  unchanged password  '); await submit();
  assert.equal(calls.length, 1); assert.equal(calls[0].path, '/api/auth/login'); assert.equal(calls[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].options.body), { email: 'Trainer@example.com', password: '  unchanged password  ' });
  assert.equal(auth.status, 'authenticated'); assert.deepEqual(auth.user, user);
  assert.deepEqual(replacements, ['/dashboard/holdings?page=2']); assert.equal(refreshes.length, 1);
  assert.equal(input('password').value, ''); assert.equal(dom.window.localStorage.length, 0); assert.equal(dom.window.sessionStorage.length, 0);
  assert.equal('password' in auth, false);
});

test('unsafe return destination falls back after successful login', async () => {
  await mount({ returnTo: 'https://evil.example' }); fill(); await submit(); assert.deepEqual(replacements, ['/dashboard']);
});

test('account-created message is optional and contains no submitted information', async () => {
  await mount({ accountCreated: true }); assert.match(container.textContent, /Account created. Sign in to continue/);
});

test('duplicate submissions are synchronously locked with pending feedback', async () => {
  await mount(); fill(); let resolve; let count = 0;
  globalThis.fetch = () => { count++; return new Promise(done => { resolve = done; }); };
  await act(async () => { dispatchSubmit(); dispatchSubmit(); });
  assert.equal(count, 1); assert.equal(button().disabled, true); assert.match(button().textContent, /Signing in/);
  assert.equal(container.querySelector('form').getAttribute('aria-busy'), 'true');
  await act(async () => resolve(Response.json(user))); await submit(); assert.equal(count, 1);
});

test('401 shows generic invalid credentials and permits manual retry', async () => {
  await mount(); fill(); globalThis.fetch = async () => Response.json({ detail: 'Invalid email or password' }, { status: 401 });
  await submit(); assert.match(container.querySelector('[role="alert"]').textContent, /Invalid email or password/);
  assert.equal(auth.status, 'unauthenticated'); assert.equal(button().disabled, false); assert.equal(replacements.length, 0);
  globalThis.fetch = async () => Response.json(user); await submit(); assert.equal(auth.status, 'authenticated');
});

test('422 errors are associated with fields without reflecting raw input', async () => {
  await mount(); fill(); globalThis.fetch = async () => Response.json({ detail: [
    { loc: ['body', 'email'], msg: 'secret-input' }, { loc: ['body', 'password'], input: 'secret-input' },
  ] }, { status: 422 });
  await submit(); fieldError('email', /valid email/); fieldError('password', /12 and 128/);
  assert.equal(container.textContent.includes('secret-input'), false);
});

test('403 requests a refresh and does not clear an existing Context identity', async () => {
  await mount({}, { status: 'authenticated', user, error: null }); fill();
  globalThis.fetch = async () => Response.json({ detail: 'Forbidden' }, { status: 403 }); await submit();
  assert.match(container.querySelector('[role="alert"]').textContent, /Refresh the page/); assert.deepEqual(auth.user, user);
  assert.equal(auth.status, 'authenticated'); assert.equal(replacements.length, 0);
});

test('rate-limit cooldown honors Retry-After, blocks resubmission and never retries automatically', async context => {
  await mount(); fill(); let count = 0;
  context.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  globalThis.fetch = async () => { count++; return Response.json({ detail: 'Too many requests' }, { status: 429, headers: { 'Retry-After': '2' } }); };
  await submit(); assert.equal(button().disabled, true); assert.match(button().textContent, /2s/);
  await submit(); assert.equal(count, 1);
  await act(async () => context.mock.timers.tick(2000)); assert.equal(button().disabled, false); assert.equal(count, 1);
});

test('cooldown caps excessive headers', async () => {
  await mount(); fill(); globalThis.fetch = async () => Response.json({}, { status: 429, headers: { 'Retry-After': '99999' } });
  await submit(); assert.match(button().textContent, /300s/);
});

test('cooldown uses registration-consistent fallback when header absent', async () => {
  await mount(); fill(); globalThis.fetch = async () => Response.json({}, { status: 429 }); await submit(); assert.match(button().textContent, /60s/);
});

test('network, server, non-JSON and malformed User responses are retryable without navigation', async () => {
  await mount(); fill();
  for (const response of [undefined, new Response('private-data', { status: 503 }), new Response('not-json'), Response.json({ id: 'invalid' })]) {
    globalThis.fetch = async () => { if (!response) throw Error('private-data'); return response; };
    await submit(); assert.match(container.querySelector('[role="alert"]').textContent, /couldn't confirm sign-in/);
    assert.equal(button().disabled, false); assert.equal(replacements.length, 0); assert.equal(container.textContent.includes('private-data'), false);
    assert.equal(auth.status, 'unauthenticated');
  }
});

test('timeout releases pending state without auto-retry', async context => {
  await mount(); fill(); context.mock.timers.enable({ apis: ['setTimeout'] }); let count = 0;
  globalThis.fetch = () => { count++; return new Promise(() => {}); };
  await act(async () => dispatchSubmit()); await act(async () => context.mock.timers.tick(15000));
  assert.match(container.querySelector('[role="alert"]').textContent, /timed out/); assert.equal(count, 1); assert.equal(button().disabled, false);
});

test('visibility toggle is keyboard-focusable and never submits', async () => {
  await mount(); fill(); const toggle = container.querySelector('button[type="button"]');
  await act(async () => toggle.click()); assert.equal(input('password').type, 'text'); assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(calls.length, 0); await act(async () => toggle.click()); assert.equal(input('password').type, 'password');
});

test('unmount ignores late successful login navigation', async () => {
  await mount(); fill(); let resolve;
  globalThis.fetch = () => new Promise(done => { resolve = done; });
  await act(async () => dispatchSubmit()); await act(async () => root.unmount()); root = undefined;
  await act(async () => resolve(Response.json(user))); assert.equal(replacements.length, 0); assert.equal(refreshes.length, 0);
});

test('page places request-time server component below Suspense', () => {
  const params = Promise.resolve({}); const page = LoginPage({ searchParams: params });
  assert.equal(page.type, React.Suspense); assert.equal(page.props.children.type, LoginSession);
  assert.equal(page.props.children.props.searchParams, params);
});

test('already-authenticated server redirects validate next, including repeated query values', async () => {
  setCookie('test_token'); globalThis.fetch = async () => Response.json(user);
  for (const [next, destination] of [['/dashboard/holdings?page=2', '/dashboard/holdings?page=2'],
    ['https://evil.example', '/dashboard'], ['//evil.example', '/dashboard'], ['/dashboard/../login', '/dashboard'],
    [['/dashboard/holdings', 'https://evil.example'], '/dashboard'], [undefined, '/dashboard']]) {
    await assert.rejects(LoginSession({ searchParams: Promise.resolve({ next }) }), error => error.destination === destination);
  }
});

test('confirmed signed-out server result mounts provider without browser /me and recognizes exact registered=1', async () => {
  let requests = 0; setCookie('expired');
  globalThis.fetch = async () => { requests++; return new Response(null, { status: 401 }); };
  const tree = await LoginSession({ searchParams: Promise.resolve({ registered: '1' }) });
  globalThis.fetch = async () => assert.fail('Unexpected duplicate browser initialization');
  await mount({}, undefined, tree); assert.equal(requests, 1); assert.ok(container.querySelector('form'));
  assert.match(container.textContent, /Account created/);
});

test('missing cookie renders form without backend request and rejects forged registration hint values', async () => {
  globalThis.fetch = async () => assert.fail('No cookie requires no request');
  const tree = await LoginSession({ searchParams: Promise.resolve({ registered: ['1', '1'] }) });
  await mount({}, undefined, tree); assert.ok(container.querySelector('form')); assert.equal(container.textContent.includes('Account created'), false);
});

test('server verification failures show retry UI rather than mounting provider or form', async () => {
  setCookie('test_token'); globalThis.fetch = async () => new Response('private-data', { status: 503 });
  const tree = await LoginSession({ searchParams: Promise.resolve({}) });
  await mount({}, undefined, tree); assert.equal(container.querySelector('form'), null);
  assert.match(container.textContent, /couldn’t verify your session/); assert.equal(container.textContent.includes('private-data'), false);
  await act(async () => container.querySelector('button').click()); assert.equal(refreshes.length, 1);
});
