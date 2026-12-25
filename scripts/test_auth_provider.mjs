// Real React DOM lifecycle tests; TypeScript is compiled into a temporary directory.
import ts from 'typescript';
import { registerHooks } from 'node:module';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { test, after, afterEach } from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { JSDOM } from 'jsdom';

const directory = await realpath(await mkdtemp(join(tmpdir(), 'pokefolio-auth-')));
const prefix = pathToFileURL(`${directory}/`).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(prefix) && specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
    return nextResolve(`${specifier}.js`, context);
  }
  return nextResolve(specifier, context);
} });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
await symlink(resolve('node_modules'), join(directory, 'node_modules'));
for (const file of ['lib/auth/events.ts', 'lib/api/client.ts', 'lib/api/errors.ts', 'lib/api/auth.ts', 'lib/auth/types.ts', 'components/auth/auth-provider.tsx']) {
  const source = await readFile(`src/${file}`, 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const destination = join(directory, file.replace(/\.tsx?$/, '.js'));
  await mkdir(join(destination, '..'), { recursive: true });
  await writeFile(destination, output);
}
const { AuthProvider, useAuth } = await import(pathToFileURL(join(directory, 'components/auth/auth-provider.js')));
const { ApiError } = await import(pathToFileURL(join(directory, 'lib/api/errors.js')));
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const originalFetch = globalThis.fetch;
const user = { id: '12345678-1234-1234-1234-123456789abc', email: 'trainer@example.com', created_at: '2026-12-23T12:00:00Z' };
const other = { ...user, email: 'other@example.com' };
const authenticated = { status: 'authenticated', user, error: null };
const unauthenticated = { status: 'unauthenticated', user: null, error: null };
const credentials = { email: user.email, password: 'example-password' };
let root;
let container;
let auth;
let frames;
function Probe() { auth = useAuth(); frames.push(auth.status); return React.createElement('span', null, auth.status); }
async function mount(initialState, strict = false) {
  frames = [];
  container = document.createElement('div'); document.body.append(container);
  root = createRoot(container);
  const tree = React.createElement(AuthProvider, { initialState }, React.createElement(Probe));
  await act(async () => root.render(strict ? React.createElement(React.StrictMode, null, tree) : tree));
}
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const rejected = (operation, status) => assert.rejects(operation, error => error instanceof ApiError && error.status === status);
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  root = undefined; container?.remove(); globalThis.fetch = originalFetch;
});
after(async () => { hooks.deregister(); dom.window.close(); await rm(directory, { recursive: true, force: true }); });

test('initial loading then validated session', async () => {
  const request = deferred(); let count = 0;
  globalThis.fetch = async path => { assert.equal(path, '/api/auth/me'); count++; return request.promise; };
  await mount(); assert.equal(auth.status, 'loading'); assert.equal(auth.user, null);
  await act(async () => request.resolve(Response.json(user)));
  assert.equal(auth.status, 'authenticated'); assert.deepEqual(auth.user, user);
  assert.deepEqual(frames, ['loading', 'authenticated']); assert.equal(count, 1);
});

test('server-validated authenticated and anonymous initial states skip initialization even in Strict Mode', async () => {
  let count = 0; globalThis.fetch = async () => { count++; throw Error('Unexpected request'); };
  await mount(authenticated, true); assert.equal(auth.status, 'authenticated'); assert.deepEqual(auth.user, user);
  await act(async () => root.unmount()); root = undefined; container.remove();
  await mount(unauthenticated, true); assert.equal(auth.status, 'unauthenticated'); assert.equal(count, 0);
});

test('401 initializes as unauthenticated', async () => {
  globalThis.fetch = async () => Response.json({ detail: 'Not authenticated' }, { status: 401 });
  await mount(); assert.equal(auth.status, 'unauthenticated'); assert.equal(auth.error, null);
});

test('outage is verification error and refresh can retry', async () => {
  globalThis.fetch = async () => Response.json({ detail: 'API unavailable' }, { status: 502 });
  await mount(); assert.equal(auth.status, 'error'); assert.equal(auth.error.status, 502);
  globalThis.fetch = async () => Response.json(user);
  await act(async () => auth.refreshSession()); assert.equal(auth.status, 'authenticated');
  globalThis.fetch = async () => { throw Error('offline'); };
  await act(async () => rejected(auth.refreshSession(), undefined));
  assert.equal(auth.status, 'error'); assert.equal(auth.error.kind, 'network'); assert.deepEqual(auth.user, user);
});

test('successful login and failed login retain typed form errors', async () => {
  await mount(unauthenticated);
  globalThis.fetch = async (path, options) => {
    assert.equal(path, '/api/auth/login'); assert.deepEqual(JSON.parse(options.body), credentials);
    return Response.json(user);
  };
  await act(async () => auth.login(credentials)); assert.equal(auth.status, 'authenticated');
  globalThis.fetch = async () => Response.json({ detail: 'Invalid email or password' }, { status: 401 });
  await act(async () => rejected(auth.login(credentials), 401));
  assert.equal(auth.status, 'authenticated'); assert.deepEqual(auth.user, user); assert.equal(auth.error, null);
});

test('logout clears user after 204 and treats 401 as already signed out', async () => {
  const request = deferred(); await mount(authenticated);
  globalThis.fetch = () => request.promise;
  let pending;
  await act(async () => { pending = auth.logout(); }); assert.equal(auth.status, 'authenticated');
  await act(async () => { request.resolve(new Response(null, { status: 204 })); await pending; });
  assert.equal(auth.status, 'unauthenticated'); assert.equal(auth.user, null);
  globalThis.fetch = async () => Response.json({ detail: 'Not authenticated' }, { status: 401 });
  await act(async () => auth.logout()); assert.equal(auth.status, 'unauthenticated');
});

test('failed logout preserves last known identity and error for retry, including 403', async () => {
  await mount(authenticated);
  for (const status of [503, 403]) {
    globalThis.fetch = async () => Response.json({ detail: 'Forbidden' }, { status });
    await act(async () => rejected(auth.logout(), status));
    assert.equal(auth.status, 'error'); assert.deepEqual(auth.user, user); assert.equal(auth.error.status, status);
  }
  globalThis.fetch = async () => { throw Error('offline'); };
  await act(async () => rejected(auth.logout(), undefined));
  assert.equal(auth.status, 'error'); assert.deepEqual(auth.user, user);
  globalThis.fetch = async () => new Response(null, { status: 204 });
  await act(async () => auth.logout()); assert.equal(auth.status, 'unauthenticated');
});

test('obsolete session responses cannot overwrite login or logout', async () => {
  for (const operation of ['login', 'logout']) {
    const request = deferred(); let readSignal;
    globalThis.fetch = (path, options) => {
      if (path.endsWith('/me')) { readSignal = options.signal; return request.promise; }
      return Promise.resolve(operation === 'login' ? Response.json(other) : new Response(null, { status: 204 }));
    };
    await mount();
    await act(async () => operation === 'login' ? auth.login(credentials) : auth.logout());
    assert.equal(readSignal.aborted, true);
    await act(async () => request.resolve(Response.json(user)));
    assert.equal(auth.status, operation === 'login' ? 'authenticated' : 'unauthenticated');
    assert.deepEqual(auth.user, operation === 'login' ? other : null);
    await act(async () => root.unmount()); root = undefined; container.remove();
  }
});

test('overlapping refreshes cancel old reads and only latest result wins', async () => {
  await mount(authenticated);
  const requests = []; const signals = [];
  globalThis.fetch = (path, options) => { const request = deferred(); requests.push(request); signals.push(options.signal); return request.promise; };
  let first; let second;
  await act(async () => { first = rejected(auth.refreshSession(), undefined); second = auth.refreshSession(); });
  assert.equal(signals[0].aborted, true);
  await act(async () => { requests[1].resolve(Response.json(other)); await second; await first; });
  await act(async () => requests[0].resolve(Response.json(user)));
  assert.deepEqual(auth.user, other);
});

test('mutations reject overlap and refresh while mutation is in flight', async () => {
  await mount(unauthenticated); const request = deferred(); let count = 0;
  globalThis.fetch = () => { count++; return request.promise; };
  let login;
  await act(async () => { login = auth.login(credentials); });
  for (const operation of [() => auth.login(credentials), () => auth.logout(), () => auth.refreshSession()]) {
    await assert.rejects(operation(), error => error instanceof ApiError && error.kind === 'invalid-request');
  }
  assert.equal(count, 1);
  await act(async () => { request.resolve(Response.json(user)); await login; });
  assert.equal(auth.status, 'authenticated');
});

test('Strict Mode aborts obsolete initialization; unmount cancels reads', async () => {
  const requests = []; const signals = [];
  globalThis.fetch = (path, options) => { const request = deferred(); requests.push(request); signals.push(options.signal); return request.promise; };
  await mount(undefined, true);
  assert.equal(requests.length, 2); assert.equal(signals[0].aborted, true);
  await act(async () => requests[1].resolve(Response.json(other))); assert.deepEqual(auth.user, other);
  await act(async () => requests[0].resolve(Response.json(user))); assert.deepEqual(auth.user, other);
  let pending;
  await act(async () => { pending = rejected(auth.refreshSession(), undefined); });
  await act(async () => root.unmount()); root = undefined;
  assert.equal(signals[2].aborted, true); await pending;
});

test('unmount does not pretend to reverse in-flight mutations or publish their results', async () => {
  await mount(unauthenticated); const request = deferred(); let signal;
  globalThis.fetch = (path, options) => { signal = options.signal; return request.promise; };
  let pending;
  await act(async () => { pending = auth.login(credentials); });
  const oldAuth = auth;
  await act(async () => root.unmount()); root = undefined;
  assert.equal(signal.aborted, false);
  await act(async () => { request.resolve(Response.json(user)); await pending; });
  assert.equal(auth, oldAuth);
  await rejected(oldAuth.refreshSession(), undefined);
});

test('hook outside provider reports misuse clearly', () => {
  assert.throws(() => renderToString(React.createElement(Probe)), /useAuth must be used within an AuthProvider/);
});

test('malformed users, forbidden responses, and timeouts are verification errors', async context => {
  globalThis.fetch = async () => Response.json({ id: 'invalid' });
  await mount(); assert.equal(auth.status, 'error'); assert.equal(auth.error.kind, 'invalid-response');
  globalThis.fetch = async () => Response.json({ detail: 'Forbidden' }, { status: 403 });
  await act(async () => rejected(auth.refreshSession(), 403));
  assert.equal(auth.status, 'error');
  context.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.fetch = () => new Promise(() => {});
  let pending;
  await act(async () => { pending = rejected(auth.refreshSession(), undefined); });
  await act(async () => { context.mock.timers.tick(15000); await pending; });
  assert.equal(auth.status, 'error'); assert.equal(auth.error.kind, 'timeout');
});

test('failed login during initialization exits loading and permits verification retry', async () => {
  const request = deferred();
  globalThis.fetch = path => path.endsWith('/me') ? request.promise : Promise.resolve(Response.json({ detail: 'Invalid email or password' }, { status: 401 }));
  await mount();
  await act(async () => rejected(auth.login(credentials), 401));
  assert.equal(auth.status, 'error'); assert.equal(auth.error.status, 401);
  await act(async () => request.resolve(Response.json(user)));
  assert.equal(auth.status, 'error');
  globalThis.fetch = async () => Response.json(user);
  await act(async () => auth.refreshSession()); assert.equal(auth.status, 'authenticated');
});
