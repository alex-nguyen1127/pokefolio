// React DOM/jsdom tests exercise the real form, API operations, and error mapping.
// Only Next navigation and Link are replaced in the temporary test module graph.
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

const directory = await realpath(await mkdtemp(join(tmpdir(), 'pokefolio-register-')));
const prefix = pathToFileURL(`${directory}/`).href;
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
await symlink(resolve('node_modules'), join(directory, 'node_modules'));
for (const file of ['components/auth/logout-button.tsx', 'components/navigation/brand.tsx', 'components/navigation/public-navigation.tsx', 'components/navigation/authenticated-navigation.tsx', 'components/navigation/landing-session.tsx', 'components/navigation/session-notice.tsx', 'app/page.tsx', 'lib/api/client.ts', 'lib/api/errors.ts', 'lib/api/auth.ts', 'lib/auth/types.ts',
  'components/auth/register-form.tsx', 'app/(auth)/layout.tsx', 'app/(auth)/register/page.tsx']) {
  const source = await readFile(`src/${file}`, 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const destination = join(directory, file.replace(/\.tsx?$/, '.js'));
  await mkdir(join(destination, '..'), { recursive: true });
  await writeFile(destination, output);
}
await writeFile(join(directory, 'navigation.js'), `
export const replacements = [];
export function useRouter() { return { replace: path => replacements.push(path) }; }
`);
await writeFile(join(directory, 'link.js'), `
import { createElement } from 'react';
export default function Link(props) {
  const attributes = { ...props }; delete attributes.prefetch;
  return createElement('a', attributes);
}
`);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(prefix)) {
    if (specifier === 'next/navigation' || specifier === 'next/link') {
      return { url: new URL(specifier === 'next/navigation' ? 'navigation.js' : 'link.js', prefix).href, shortCircuit: true };
    }
    if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return nextResolve(`${specifier}.js`, context);
  }
  return nextResolve(specifier, context);
} });
const { replacements } = await import(new URL('navigation.js', prefix));
const { RegisterForm } = await import(new URL('components/auth/register-form.js', prefix));
const { default: RegisterPage, metadata } = await import(new URL('app/(auth)/register/page.js', prefix));
const { default: AuthLayout } = await import(new URL('app/(auth)/layout.js', prefix));
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/register' });
const originalFetch = globalThis.fetch;
const originalFormData = globalThis.FormData;
globalThis.window = dom.window; globalThis.document = dom.window.document;
globalThis.FormData = dom.window.FormData; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// Initialize React DOM after the DOM exists so it detects modern input events.
const { createRoot } = await import("react-dom/client");
const user = { id: '12345678-1234-1234-1234-123456789abc', email: 'trainer@example.com', created_at: '2026-12-23T12:00:00Z' };
let root; let container; let calls;
async function mount(page = false, strict = false) {
  calls = []; replacements.length = 0;
  globalThis.fetch = async (path, options) => { calls.push({ path, options }); return Response.json(user, { status: 201 }); };
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  let tree = page ? React.createElement(AuthLayout, null, React.createElement(RegisterPage)) : React.createElement(RegisterForm);
  if (strict) tree = React.createElement(React.StrictMode, null, tree);
  await act(async () => root.render(tree));
}
const input = name => container.querySelector(`input[name="${name}"]`);
const submitButton = () => container.querySelector('button[type="submit"]');
function fill(email = user.email, password = 'valid-password-123', confirmation = password) {
  input('email').value = email; input('password').value = password; input('confirmPassword').value = confirmation;
}
function dispatchSubmit() { container.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); }
async function submit() { await act(async () => dispatchSubmit()); }
function assertFieldError(name, pattern) {
  const field = input(name); assert.equal(field.getAttribute('aria-invalid'), 'true');
  const ids = field.getAttribute('aria-describedby').split(' ');
  assert.ok(ids.some(id => pattern.test(document.getElementById(id)?.textContent ?? '')));
}
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  root = undefined; container?.remove(); globalThis.fetch = originalFetch;
});
after(async () => { hooks.deregister(); dom.window.close(); globalThis.FormData = originalFormData; await rm(directory, { recursive: true, force: true }); });

test('public layout and page provide branding, labels, autocomplete, metadata and sign-in link', async () => {
  await mount(true, true);
  assert.match(metadata.title, /PokéFolio/); assert.match(container.querySelector('h1').textContent, /Create your account/);
  assert.equal(container.querySelector('main').contains(container.querySelector('form')), true);
  assert.equal(container.querySelector('a[href="/login"]').textContent, 'Sign in');
  assert.match(container.querySelector('header').textContent, /PokéFolio/);
  for (const field of container.querySelectorAll('input')) assert.ok(container.querySelector(`label[for="${field.id}"]`));
  assert.equal(input('email').autocomplete, 'email'); assert.equal(input('password').autocomplete, 'new-password');
  assert.equal(input('confirmPassword').autocomplete, 'new-password');
  assert.equal(container.querySelector('form').method, 'post'); assert.equal(calls.length, 0);
});

test('required fields are associated with accessible errors and first invalid field receives focus', async () => {
  await mount(); await submit();
  for (const name of ['email', 'password', 'confirmPassword']) assertFieldError(name, /Enter|Confirm/);
  assert.equal(document.activeElement, input('email')); assert.equal(calls.length, 0);
});

test('email format and backend length limit are checked before requests', async () => {
  await mount();
  for (const email of ['invalid', 'a@localhost', '@example.com', 'a@@example.com', `${'a'.repeat(244)}@example.com`]) {
    fill(email); await submit(); assertFieldError('email', /valid email|255/);
  }
  assert.equal(calls.length, 0);
});

test('password length limits and confirmation mismatch prevent requests', async () => {
  await mount();
  for (const password of ['x'.repeat(11), 'x'.repeat(129)]) {
    fill(user.email, password); await submit(); assertFieldError('password', /12 and 128/);
  }
  fill(user.email, 'valid-password-123', 'different-password'); await submit(); assertFieldError('confirmPassword', /must match/);
  assert.equal(calls.length, 0);
});

test('backend password boundaries count Unicode characters without trimming', async () => {
  await mount();
  let count = 0;
  globalThis.fetch = async (path, options) => {
    count++; assert.equal([...JSON.parse(options.body).password].length, count === 1 ? 12 : 128);
    return Response.json({ detail: 'Email already registered' }, { status: 409 });
  };
  fill(user.email, '😀'.repeat(12)); await submit();
  fill(user.email, 'x'.repeat(128)); await submit(); assert.equal(count, 2);
});

test('exact registration payload and safe success replace; no login, storage or auth initialization', async () => {
  await mount(); const password = '  unchanged password  ';
  fill('Trainer@example.com', password); await submit();
  assert.equal(calls.length, 1); assert.equal(calls[0].path, '/api/auth/register'); assert.equal(calls[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].options.body), { email: 'Trainer@example.com', password });
  assert.equal(calls[0].options.credentials, 'same-origin'); assert.equal(calls[0].options.cache, 'no-store');
  assert.deepEqual(replacements, ['/login?registered=1']);
  assert.equal(input('password').value, ''); assert.equal(input('confirmPassword').value, '');
  assert.equal(dom.window.localStorage.length, 0); assert.equal(dom.window.sessionStorage.length, 0);
});

test('synchronous duplicate submits are blocked, with accessible pending state', async () => {
  await mount(); fill(); let resolve; let count = 0;
  globalThis.fetch = () => { count++; return new Promise(done => { resolve = done; }); };
  await act(async () => { dispatchSubmit(); dispatchSubmit(); });
  assert.equal(count, 1); assert.equal(submitButton().disabled, true); assert.equal(input('email').disabled, true);
  assert.equal(container.querySelector('form').getAttribute('aria-busy'), 'true');
  assert.match(container.querySelector('[role="status"]').textContent, /Please wait/);
  await act(async () => resolve(Response.json(user, { status: 201 })));
  await submit(); assert.equal(count, 1); assert.equal(submitButton().disabled, true);
});

test('409 shows duplicate email field error, submission alert, and allows manual retry', async () => {
  await mount(); fill();
  globalThis.fetch = async () => Response.json({ detail: 'Email already registered' }, { status: 409 });
  await submit(); assertFieldError('email', /already registered/);
  const alert = container.querySelector('[role="alert"]'); assert.match(alert.textContent, /already exists/);
  assert.equal(document.activeElement, alert); assert.equal(submitButton().disabled, false); assert.equal(replacements.length, 0);
  globalThis.fetch = async () => Response.json(user, { status: 201 });
  await submit(); assert.deepEqual(replacements, ['/login?registered=1']);
});

test('422 maps sanitized backend field errors to associated inputs', async () => {
  await mount(); fill();
  globalThis.fetch = async () => Response.json({ detail: [
    { loc: ['body', 'email'], msg: 'secret-input', input: 'secret-input' },
    { loc: ['body', 'password'], msg: 'secret-input', input: 'secret-input' },
  ] }, { status: 422 });
  await submit(); assertFieldError('email', /valid email/); assertFieldError('password', /12 and 128/);
  assert.equal(container.textContent.includes('secret-input'), false); assert.match(container.querySelector('[role="alert"]').textContent, /Review/);
});

test('403 rejection offers a refresh and does not redirect', async () => {
  await mount(); fill();
  globalThis.fetch = async () => Response.json({ detail: 'Forbidden' }, { status: 403 });
  await submit(); assert.match(container.querySelector('[role="alert"]').textContent, /Refresh the page/);
  assert.equal(replacements.length, 0); assert.equal(submitButton().disabled, false);
});

test('429 Retry-After disables submissions during bounded cooldown without automatic retry', async context => {
  await mount(); fill(); let count = 0;
  context.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  globalThis.fetch = async () => { count++; return Response.json({ detail: 'Too many requests' }, { status: 429, headers: { 'Retry-After': '2' } }); };
  await submit(); assert.match(submitButton().textContent, /2s/); assert.equal(submitButton().disabled, true);
  await submit(); assert.equal(count, 1);
  await act(async () => context.mock.timers.tick(2000));
  assert.equal(submitButton().disabled, false); assert.equal(count, 1);
  await submit(); assert.equal(count, 2);
});

test('429 cooldown caps extreme Retry-After and uses a fallback when absent', async () => {
  await mount(); fill();
  globalThis.fetch = async () => Response.json({ detail: 'Too many requests' }, { status: 429, headers: { 'Retry-After': '999999999' } });
  await submit(); assert.match(submitButton().textContent, /300s/);
});

test('429 without Retry-After defaults to 60 seconds', async () => {
  await mount(); fill(); globalThis.fetch = async () => Response.json({ detail: 'Too many requests' }, { status: 429 });
  await submit(); assert.match(submitButton().textContent, /60s/);
});

test('network, HTTP and malformed response failures remain retryable without exposing raw data', async () => {
  await mount(); fill(); let count = 0;
  for (const response of [undefined, new Response('sensitive-server-body', { status: 500 }), Response.json({ unexpected: 'sensitive-server-body' }, { status: 201 })]) {
    globalThis.fetch = async () => { count++; if (!response) throw Error('sensitive-network-details'); return response; };
    await submit(); assert.match(container.querySelector('[role="alert"]').textContent, /couldn't confirm registration/);
    assert.equal(submitButton().disabled, false); assert.equal(replacements.length, 0); assert.equal(container.textContent.includes('sensitive-'), false);
  }
  assert.equal(count, 3);
});

test('timeout reports uncertain account creation without automatically retrying', async context => {
  await mount(); fill(); let count = 0;
  context.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.fetch = () => { count++; return new Promise(() => {}); };
  await act(async () => dispatchSubmit());
  await act(async () => context.mock.timers.tick(15000));
  assert.match(container.querySelector('[role="alert"]').textContent, /timed out/);
  assert.equal(count, 1); assert.equal(replacements.length, 0); assert.equal(submitButton().disabled, false);
});

test('password visibility toggles both fields without submitting or losing values', async () => {
  await mount(); fill(); const toggle = container.querySelector('button[type="button"]');
  assert.equal(input('password').type, 'password');
  await act(async () => toggle.click());
  assert.equal(toggle.getAttribute('aria-pressed'), 'true'); assert.equal(input('password').type, 'text'); assert.equal(input('confirmPassword').type, 'text');
  assert.equal(input('password').value, 'valid-password-123'); assert.equal(calls.length, 0);
  await act(async () => toggle.click()); assert.equal(input('password').type, 'password');
});

test('unmount ignores late success without pretending to reverse account creation', async () => {
  await mount(); fill(); let resolve; let signal;
  globalThis.fetch = (path, options) => { signal = options.signal; return new Promise(done => { resolve = done; }); };
  await act(async () => dispatchSubmit());
  await act(async () => root.unmount()); root = undefined;
  assert.equal(signal.aborted, false);
  await act(async () => resolve(Response.json(user, { status: 201 })));
  assert.equal(replacements.length, 0);
});
