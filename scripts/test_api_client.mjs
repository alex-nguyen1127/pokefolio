// Compile with the existing TypeScript dependency, then use Node's test runner.
import ts from 'typescript';
import { registerHooks } from 'node:module';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { test, after } from 'node:test';

const directory = await realpath(await mkdtemp(join(tmpdir(), 'pokefolio-api-')));
const prefix = pathToFileURL(`${directory}/`).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(prefix) && specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
    return nextResolve(`${specifier}.js`, context);
  }
  return nextResolve(specifier, context);
} });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
for (const file of ['api/client', 'api/errors', 'api/auth', 'auth/types']) {
  const source = await readFile(`src/lib/${file}.ts`, 'utf8');
  const result = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  await mkdir(join(directory, file.split('/')[0]), { recursive: true });
  await writeFile(join(directory, `${file}.js`), result.outputText);
}
const { apiRequest } = await import(pathToFileURL(join(directory, 'api/client.js')));
const auth = await import(pathToFileURL(join(directory, 'api/auth.js')));
const { isUser } = await import(pathToFileURL(join(directory, 'auth/types.js')));
const originalFetch = globalThis.fetch;
after(async () => { hooks.deregister(); globalThis.fetch = originalFetch; await rm(directory, { recursive: true, force: true }); });
const user = { id: '12345678-1234-1234-1234-123456789abc', email: 'trainer@example.com', created_at: '2026-12-23T12:00:00Z' };
const credentials = { email: user.email, password: 'example-password' };
const json = (value, status = 200, headers = {}) => Response.json(value, { status, headers });
const fails = (operation, kind, status) => assert.rejects(operation, error => {
  assert.equal(error.name, 'ApiError'); assert.equal(error.kind, kind); assert.equal(error.status, status); return true;
});

test('JSON success preserves status and enforces browser fetch settings', async () => {
  globalThis.fetch = async (path, options) => {
    assert.equal(path, '/api/auth/me?x=1');
    assert.equal(options.credentials, 'same-origin'); assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error'); assert.deepEqual(options.headers, { Accept: 'application/json' });
    assert.equal(options.body, undefined);
    return json(user);
  };
  assert.deepEqual(await apiRequest('/api/auth/me?x=1'), { data: user, status: 200 });
});

test('auth operations use exact endpoints, methods and credential fields', async () => {
  const calls = [];
  globalThis.fetch = async (path, options) => {
    calls.push([path, options]);
    return path.endsWith('/logout') ? new Response(null, { status: 204 }) : json(user, path.endsWith('/register') ? 201 : 200);
  };
  assert.deepEqual(await auth.register({ ...credentials, ignored: 'extra' }), user);
  assert.deepEqual(await auth.login(credentials), user);
  assert.deepEqual(await auth.getCurrentUser(), user);
  assert.equal(await auth.logout(), undefined);
  assert.deepEqual(calls.map(([path, options]) => [path, options.method]), [
    ['/api/auth/register', 'POST'], ['/api/auth/login', 'POST'], ['/api/auth/me', 'GET'], ['/api/auth/logout', 'POST'],
  ]);
  for (const [, options] of calls.slice(0, 2)) {
    assert.equal(options.headers['Content-Type'], 'application/json'); assert.deepEqual(JSON.parse(options.body), credentials);
  }
  assert.equal(calls[3][1].body, undefined);
});

test('204 never consumes body', async () => {
  globalThis.fetch = async () => ({ status: 204, text() { throw Error('Must not read'); } });
  assert.deepEqual(await apiRequest('/api/test'), { data: undefined, status: 204 });
});

test('HTTP failures preserve status, sanitize messages and do not retry', async () => {
  for (const [status, detail] of [[401, 'Invalid email or password'], [409, 'Email already registered'], [403, 'Forbidden'], [503, 'Authentication unavailable']]) {
    let count = 0;
    globalThis.fetch = async () => { count++; return json({ detail }, status); };
    await assert.rejects(auth.login(credentials), error => error.status === status && error.message === detail && error.kind === 'http');
    assert.equal(count, 1);
  }
  globalThis.fetch = async () => json({ detail: 'secret-password' }, 500);
  await assert.rejects(auth.getCurrentUser(), error => error.status === 500 && !JSON.stringify(error).includes('secret-password'));
});

test('validation maps only known fields without reflecting input or messages', async () => {
  globalThis.fetch = async () => json({ detail: [
    { loc: ['body', 'email'], msg: 'secret', input: 'secret' },
    { loc: ['body', 'password'], msg: 'secret' }, { loc: ['body', '__proto__'], msg: 'secret' },
  ] }, 422);
  await assert.rejects(auth.register(credentials), error => {
    assert.equal(error.status, 422); assert.deepEqual(Object.keys(error.fieldErrors), ['email', 'password']);
    assert.equal(JSON.stringify(error).includes('secret'), false); return true;
  });
});

test('rate limit supports seconds and date Retry-After', async () => {
  for (const value of ['20', new Date(Date.now() + 60000).toUTCString(), 'invalid']) {
    globalThis.fetch = async () => json({ detail: 'Too many requests' }, 429, { 'Retry-After': value });
    await assert.rejects(auth.login(credentials), error => {
      assert.equal(error.status, 429);
      if (value === 'invalid') assert.equal(error.retryAfterSeconds, undefined);
      else assert.ok(error.retryAfterSeconds > 0);
      return true;
    });
  }
});

test('non-JSON and malformed success/error responses are safe', async () => {
  for (const response of [new Response('secret'), new Response('{', { headers: { 'Content-Type': 'application/json' } })]) {
    globalThis.fetch = async () => response;
    await fails(apiRequest('/api/test'), 'invalid-response', 200);
  }
  for (const response of [new Response('secret', { status: 502 }), new Response('{', { status: 401, headers: { 'Content-Type': 'application/json' } })]) {
    globalThis.fetch = async () => response;
    await fails(apiRequest('/api/test'), 'http', response.status);
  }
});

test('User runtime validation rejects invalid shapes and sensitive extras', async () => {
  assert.equal(isUser(user), true);
  for (const value of [null, [], {}, { ...user, id: 'bad' }, { ...user, email: '' }, { ...user, created_at: 'bad' }, { ...user, password: 'secret' }]) {
    assert.equal(isUser(value), false);
    globalThis.fetch = async () => json(value);
    await fails(auth.getCurrentUser(), 'invalid-response', 200);
  }
  globalThis.fetch = async () => json(user, 201);
  await fails(auth.getCurrentUser(), 'invalid-response', 201);
  globalThis.fetch = async () => json(user);
  await fails(auth.logout(), 'invalid-response', 200);
});

test('network failures, bounded timeouts (headers and body), and cancellation', async () => {
  globalThis.fetch = async () => { throw Error('sensitive network details'); };
  await fails(apiRequest('/api/test'), 'network', undefined);
  globalThis.fetch = () => new Promise(() => {});
  await fails(apiRequest('/api/test', { timeoutMs: 10 }), 'timeout', undefined);
  globalThis.fetch = async () => ({ status: 200, text: () => new Promise(() => {}) });
  await fails(apiRequest('/api/test', { timeoutMs: 10 }), 'timeout', 200);
  globalThis.fetch = () => new Promise(() => {});
  const headerController = new AbortController();
  const headerPending = apiRequest('/api/test', { signal: headerController.signal });
  headerController.abort();
  await fails(headerPending, 'cancelled', undefined);
  globalThis.fetch = async () => ({ status: 200, text: () => new Promise(() => {}) });
  const controller = new AbortController();
  const pending = apiRequest('/api/test', { signal: controller.signal });
  controller.abort('sensitive cancellation reason');
  await fails(pending, 'cancelled', 200);
  let called = false;
  globalThis.fetch = async () => { called = true; return json(user); };
  await fails(apiRequest('/api/test', { signal: controller.signal }), 'cancelled', undefined);
  assert.equal(called, false);
});

test('unsafe paths and invalid request options are rejected before fetch', async () => {
  globalThis.fetch = async () => { assert.fail('Unsafe request reached fetch'); };
  for (const path of ['https://example.com/api/x', '//example.com/api/x', '/auth/me', '/api', '/api/../secret', '/api/./x', '/api/%2e%2e/x', '/api/%252e%252e/x', '/api/a%2fb', '/api/\\evil', '/api/x#fragment', '/api/x\n', '/api/x\0']) {
    await fails(apiRequest(path), 'invalid-request', undefined);
  }
  for (const options of [{ timeoutMs: 0 }, { timeoutMs: 30001 }, { timeoutMs: NaN }, { json: {} }]) {
    await fails(apiRequest('/api/test', options), 'invalid-request', undefined);
  }
});
