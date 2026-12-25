// Real adapter/provider code with next/headers and server-only mocked only in
// the temporary unit-test module graph. Next.js owns those APIs in production.
import ts from 'typescript';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { test, after, afterEach } from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';

const directory = await realpath(await mkdtemp(join(tmpdir(), 'pokefolio-session-')));
const prefix = pathToFileURL(`${directory}/`).href;
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
await symlink(resolve('node_modules'), join(directory, 'node_modules'));
const files = ['lib/auth/events.ts', 'lib/api/backend-origin.ts', 'lib/api/client.ts', 'lib/api/errors.ts', 'lib/api/auth.ts',
  'lib/auth/types.ts', 'lib/auth/server.ts', 'lib/auth/redirect.ts', 'components/auth/auth-provider.tsx'];
for (const file of files) {
  const source = await readFile(`src/${file}`, 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const destination = join(directory, file.replace(/\.tsx?$/, '.js'));
  await mkdir(join(destination, '..'), { recursive: true });
  await writeFile(destination, output);
}
await writeFile(join(directory, 'headers.js'), `
let store;
export function setStore(value) { store = value; }
export async function cookies() { return typeof store === 'function' ? store() : store; }
`);
await writeFile(join(directory, 'server-only.js'), 'export {};');
await writeFile(join(directory, "connection.js"), "export let calls = 0; export async function connection() { calls++; };");
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(prefix) && specifier === "next/server") return { url: new URL("connection.js", prefix).href, shortCircuit: true };
  if (context.parentURL?.startsWith(prefix) && ['next/headers', 'server-only'].includes(specifier)) {
    return { url: new URL(specifier === 'next/headers' ? 'headers.js' : 'server-only.js', prefix).href, shortCircuit: true };
  }
  if (context.parentURL?.startsWith(prefix) && specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
    return nextResolve(`${specifier}.js`, context);
  }
  return nextResolve(specifier, context);
} });
const connectionModule = await import(new URL("connection.js", prefix));
const { setStore } = await import(new URL('headers.js', prefix));
const { getServerSession } = await import(new URL('lib/auth/server.js', prefix));
const { safeReturnPath } = await import(new URL('lib/auth/redirect.js', prefix));
const { backendOrigin } = await import(new URL('lib/api/backend-origin.js', prefix));
const { ApiError } = await import(new URL('lib/api/errors.js', prefix));
const { AuthProvider, useAuth } = await import(new URL('components/auth/auth-provider.js', prefix));
const user = { id: '12345678-1234-1234-1234-123456789abc', email: 'trainer@example.com', created_at: '2026-12-23T12:00:00Z' };
const originalFetch = globalThis.fetch;
const originalOrigin = process.env.POKEFOLIO_BACKEND_ORIGIN;
const token = 'opaque_test_token-123';
function cookie(value = token) {
  setStore({ get(name) { assert.equal(name, 'pokefolio_session'); return value === undefined ? undefined : { value }; } });
}
const verifyError = (result, kind, status) => {
  assert.equal(result.status, 'error'); assert.equal(result.user, null);
  assert.ok(result.error instanceof ApiError); assert.equal(result.error.kind, kind); assert.equal(result.error.status, status);
  assert.equal(JSON.stringify(result).includes(token), false);
};
afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalOrigin === undefined) delete process.env.POKEFOLIO_BACKEND_ORIGIN;
  else process.env.POKEFOLIO_BACKEND_ORIGIN = originalOrigin;
});
after(async () => { hooks.deregister(); await rm(directory, { recursive: true, force: true }); });

test('server-only markers remain on both production server modules', async () => {
  for (const file of ['src/lib/auth/server.ts', 'src/lib/api/backend-origin.ts']) {
    assert.match(await readFile(file, 'utf8'), /^import "server-only";/);
  }
});

test('missing and empty cookies return unauthenticated without contacting backend', async () => {
  globalThis.fetch = async () => assert.fail('No backend request expected');
  for (const store of [{ get: () => undefined }, { get: () => ({ value: '' }) }]) {
    setStore(store);
    assert.deepEqual(await getServerSession(), { status: 'unauthenticated', user: null, error: null });
  }
});

test('validated user, direct trusted destination, only session cookie, uncached request', async () => {
  process.env.POKEFOLIO_BACKEND_ORIGIN = 'https://backend.example:8443';
  setStore({ get(name) { assert.equal(name, 'pokefolio_session'); return { value: token }; }, getAll() { assert.fail('Unrelated cookies must not be read'); } });
  globalThis.fetch = async (target, options) => {
    assert.equal(String(target), 'https://backend.example:8443/auth/me');
    assert.equal(options.method, 'GET'); assert.equal(options.cache, 'no-store'); assert.equal(options.redirect, 'manual');
    assert.deepEqual(options.headers, { Accept: 'application/json', Cookie: `pokefolio_session=${token}` });
    assert.equal(options.body, undefined); assert.equal(options.signal.aborted, false);
    return Response.json(user);
  };
  assert.deepEqual(await getServerSession(), { status: 'authenticated', user, error: null });
});

test('401 represents an invalid/expired session without consuming body', async () => {
  cookie(); globalThis.fetch = async () => ({ status: 401, text() { assert.fail('401 body unnecessary'); } });
  assert.deepEqual(await getServerSession(), { status: 'unauthenticated', user: null, error: null });
});

test('network and HTTP outages are verification errors with sanitized details', async () => {
  cookie(); globalThis.fetch = async () => { throw new Error(`private ${token}`); };
  verifyError(await getServerSession(), 'network', undefined);
  for (const status of [403, 429, 500, 502, 503, 201, 204]) {
    globalThis.fetch = async () => new Response(status === 204 ? null : `private ${token}`, { status, headers: { 'Retry-After': '20' } });
    const result = await getServerSession(); verifyError(result, 'http', status);
    assert.equal(result.error.retryAfterSeconds, 20);
  }
});

test('deadline covers headers and body consumption, aborts pending transport', async () => {
  cookie(); let signal;
  globalThis.fetch = (target, options) => { signal = options.signal; return new Promise(() => {}); };
  verifyError(await getServerSession({ timeoutMs: 10 }), 'timeout', undefined); assert.equal(signal.aborted, true);
  globalThis.fetch = async (target, options) => {
    signal = options.signal;
    return { status: 200, headers: new Headers({ 'Content-Type': 'application/json' }), text: () => new Promise(() => {}) };
  };
  verifyError(await getServerSession({ timeoutMs: 10 }), 'timeout', 200); assert.equal(signal.aborted, true);
});

test('non-JSON, malformed JSON, invalid users, and sensitive extras are rejected', async () => {
  cookie();
  for (const response of [new Response(`private ${token}`), new Response('{', { headers: { 'Content-Type': 'application/json' } }),
    Response.json(null), Response.json({ ...user, id: 'invalid' }), Response.json({ ...user, session_token: token })]) {
    globalThis.fetch = async () => response;
    verifyError(await getServerSession(), 'invalid-response', 200);
  }
});

test('redirects are returned as verification errors and never followed', async () => {
  cookie();
  for (const status of [301, 302, 303, 307, 308]) {
    let count = 0;
    globalThis.fetch = async (target, options) => {
      count++; assert.equal(options.redirect, 'manual');
      return new Response(null, { status, headers: { Location: 'https://untrusted.example/collect' } });
    };
    verifyError(await getServerSession(), 'http', status); assert.equal(count, 1);
  }
});

test('origin validation is shared, defaults locally, and rejects unsafe configuration', async () => {
  cookie(); delete process.env.POKEFOLIO_BACKEND_ORIGIN;
  assert.equal(backendOrigin().href, 'http://127.0.0.1:8000/');
  globalThis.fetch = async () => assert.fail('Bad origin must not be fetched');
  for (const value of ['invalid', 'ftp://backend.example', 'https://user:secret@backend.example', 'https://backend.example/path',
    'https://backend.example/?query=x', 'https://backend.example/#fragment', '//backend.example']) {
    process.env.POKEFOLIO_BACKEND_ORIGIN = value;
    assert.throws(() => backendOrigin(), { message: 'Invalid backend origin configuration' });
    verifyError(await getServerSession(), 'invalid-request', undefined);
  }
});

test('invalid cookie octets cannot inject unrelated cookies or headers', async () => {
  globalThis.fetch = async () => assert.fail('Bad cookie must not be fetched');
  for (const value of ['token; other=secret', 'token\r\nX-Header: injected', 'token with spaces', 'token\\value']) {
    cookie(value); verifyError(await getServerSession(), 'invalid-request', undefined);
  }
  cookie();
  for (const timeoutMs of [0, -1, 30001, NaN, Infinity]) verifyError(await getServerSession({ timeoutMs }), 'invalid-request', undefined);
});

test('Next request-time control signals propagate rather than becoming signed out/errors', async () => {
  const signal = new Error('framework request-time signal');
  setStore(() => { throw signal; });
  await assert.rejects(getServerSession(), error => error === signal);
});

test('separate invocations read their own cookies and do not retain user state', async () => {
  let count = 0;
  globalThis.fetch = async (target, options) => {
    count++; return options.headers.Cookie.endsWith('first') ? Response.json(user) : new Response(null, { status: 401 });
  };
  cookie('first'); assert.equal((await getServerSession()).status, 'authenticated');
  cookie('second'); assert.equal((await getServerSession()).status, 'unauthenticated');
  cookie('first'); assert.equal((await getServerSession()).status, 'authenticated'); assert.equal(count, 3);
});

test('safe dashboard destinations preserve legitimate paths and query parameters', () => {
  for (const value of ['/dashboard', '/dashboard/', '/dashboard/holdings', '/dashboard/transactions?page=2&filter=BUY',
    '/dashboard/cards/brs-154?label=My%20cards', '/dashboard?next=https%3A%2F%2Fexample.com', '/dashboard/cards/%E2%9C%93']) {
    assert.equal(safeReturnPath(value), value);
  }
});

test('unsafe, ambiguous, malformed, and out-of-scope destinations use fixed fallback', () => {
  for (const value of [undefined, null, [], {}, 42, '', '/login', '/dashboard-other', '/Dashboard', 'dashboard',
    'https://evil.example/dashboard', '//evil.example/dashboard', '///dashboard', '/\\evil.example',
    '/dashboard/../login', '/dashboard/./holdings', '/dashboard//evil', '/dashboard/%2e%2e/login',
    '/dashboard/%252e%252e/login', '/dashboard/%2F%2Fevil', '/dashboard/%5cevil', '/dashboard%3F/../login',
    '/dashboard/%', '/dashboard/%zz', '/dashboard/%C0%AF', '/dashboard/%E0%A4%A', '/dashboard/%00', '/dashboard/%0d%0a',
    '/dashboard\n', '/dashboard\0', '/dashboard\u007f', '/dashboard/%C2%85', '/dashboard/\\evil',
    '/dashboard#fragment', '/dashboard?x=%23fragment', '/dashboard?x=%250a', '/dashboard?x=%', ' /dashboard']) {
    assert.equal(safeReturnPath(value), '/dashboard', `Unsafe input: ${JSON.stringify(value)}`);
  }
});

test('confirmed server results seed real AuthProvider without duplicate browser initialization', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' });
  const previousWindow = globalThis.window; const previousDocument = globalThis.document;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    for (const response of [Response.json(user), new Response(null, { status: 401 })]) {
      cookie(); globalThis.fetch = async () => response;
      const result = await getServerSession(); assert.notEqual(result.status, 'error');
      globalThis.fetch = async () => assert.fail('Server result must skip browser initialization');
      let observed;
      function Probe() { observed = useAuth(); return null; }
      const container = document.createElement('div'); document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () => root.render(React.createElement(React.StrictMode, null,
          React.createElement(AuthProvider, { initialState: result }, React.createElement(Probe)))));
        assert.equal(observed.status, result.status); assert.deepEqual(observed.user, result.user);
      } finally { await act(async () => root.unmount()); container.remove(); }
    }
  } finally {
    dom.window.close(); globalThis.window = previousWindow; globalThis.document = previousDocument; globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});


test('session adapter enters request time before reading cookies or transport', async () => {
  const before = connectionModule.calls;
  setStore(() => {
    assert.equal(connectionModule.calls, before + 1);
    return { get: () => undefined };
  });
  globalThis.fetch = async () => assert.fail('No cookie requires no transport');
  assert.equal((await getServerSession()).status, 'unauthenticated');
});
