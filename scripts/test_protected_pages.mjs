// React DOM/jsdom tests for protected pages that are kept and shown again, and for
// the sign-in, registration and sign-out controls around them. React's Activity
// stands in for a route Next keeps; Next navigation, Link and server-only are mocked.
import ts from 'typescript';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { test, after, afterEach } from 'node:test';
import React, { act } from 'react';
import { renderToString } from 'react-dom/server';
import { JSDOM } from 'jsdom';

const directory = await realpath(await mkdtemp(join(tmpdir(), 'pokefolio-protected-')));
const prefix = pathToFileURL(`${directory}/`).href;
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
await symlink(resolve('node_modules'), join(directory, 'node_modules'));
for (const file of ['lib/auth/events.ts', 'lib/auth/types.ts', 'lib/auth/redirect.ts', 'lib/api/client.ts', 'lib/api/errors.ts', 'lib/api/auth.ts',
  'components/auth/auth-provider.tsx', 'components/auth/login-form.tsx', 'components/auth/register-form.tsx', 'components/auth/logout-button.tsx',
  'components/navigation/brand.tsx', 'components/navigation/authenticated-navigation.tsx',
  'components/dashboard/use-protected-session.ts', 'components/dashboard/dashboard-shell.tsx', 'components/dashboard/dashboard-loading.tsx']) {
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
`);
await writeFile(join(directory, 'link.js'), `
import { createElement } from 'react';
export default function Link(props) {
  const attributes = { ...props }; delete attributes.prefetch;
  return createElement('a', attributes);
}
`);
const mocks = { 'next/navigation': 'navigation.js', 'next/link': 'link.js' };
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(prefix)) {
    if (mocks[specifier]) return { url: new URL(mocks[specifier], prefix).href, shortCircuit: true };
    if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return nextResolve(`${specifier}.js`, context);
  }
  return nextResolve(specifier, context);
} });
const load = path => import(new URL(path, prefix));
const { replacements, refreshes } = await load('navigation.js');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/dashboard' });
const originalFetch = globalThis.fetch;
const originalFormData = globalThis.FormData;
globalThis.window = dom.window; globalThis.document = dom.window.document;
globalThis.FormData = dom.window.FormData; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = await import('react-dom/client');
const { AuthProvider } = await load('components/auth/auth-provider.js');
const { DashboardShell } = await load('components/dashboard/dashboard-shell.js');
const { LoginForm } = await load('components/auth/login-form.js');
const { RegisterForm } = await load('components/auth/register-form.js');
const { LogoutButton } = await load('components/auth/logout-button.js');

const user = { id: '12345678-1234-1234-1234-123456789abc', email: 'kept@example.com', created_at: '2026-12-23T12:00:00Z' };
const other = { ...user, id: '22345678-1234-1234-1234-123456789abc', email: 'other@example.com' };
const validated = () => ({ status: 'authenticated', user: { ...user }, error: null });
const signedOut = { status: 'unauthenticated', user: null, error: null };
let root; let container; let calls = []; let answer;

/** Every request waits until the test answers it. */
function heldFetch() {
  calls = [];
  globalThis.fetch = path => { calls.push(path); return new Promise(done => { answer = response => act(async () => done(response)); }); };
}
async function render(tree) {
  if (!root) { container = document.createElement('div'); document.body.append(container); root = createRoot(container); }
  await act(async () => root.render(React.createElement(React.StrictMode, null, tree)));
}
async function unmount() { if (root) await act(async () => root.unmount()); root = undefined; container?.remove(); }
/** A route that can be hidden and shown again without unmounting. */
const kept = (mode, child) => React.createElement(React.Activity, { mode }, child);
const provider = (state, child) => React.createElement(AuthProvider, { initialState: state }, child);
const shell = state => provider(state, React.createElement(DashboardShell, null,
  React.createElement('div', null, 'private-marker', React.createElement('input', { 'aria-label': 'Draft' }))));
const draft = () => container.querySelector('input[aria-label="Draft"]');
const hiddenFromUser = element => element === null || element.closest('[inert], [style*="visibility: hidden"], .invisible') !== null;
/** Private content and the account email are absent, or hidden and unreachable. */
function assertConcealed(label) {
  assert.ok(hiddenFromUser(draft()), label);
  assert.equal(container.textContent.includes(user.email), false, label);
}
function assertShown(label) {
  assert.equal(hiddenFromUser(draft()), false, label);
  assert.ok(container.textContent.includes(user.email), label);
}
function visibility(state) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  return act(async () => { document.dispatchEvent(new dom.window.Event('visibilitychange')); });
}

afterEach(async () => {
  await unmount(); globalThis.fetch = originalFetch; delete document.visibilityState;
  calls = []; replacements.length = 0; refreshes.length = 0;
});
after(async () => { hooks.deregister(); dom.window.close(); globalThis.FormData = originalFormData; await rm(directory, { recursive: true, force: true }); });

test('a kept page shown again stays hidden until a fresh check for the same user, then keeps what was typed', async () => {
  const state = validated(); heldFetch();
  await render(kept('visible', shell(state)));
  assert.equal(calls.length, 0); assertShown('first view');
  draft().value = 'unsent';
  await render(kept('hidden', shell(state)));
  await render(kept('visible', shell(state)));
  assertConcealed('shown again');
  assert.deepEqual(calls, ['/api/auth/me']);
  await answer(Response.json(user));
  assertShown('verified'); assert.equal(draft().value, 'unsent');
  assert.deepEqual(calls, ['/api/auth/me']); assert.equal(refreshes.length, 0);
});

test('a kept page shown again is removed if the check fails or finds another user', async () => {
  for (const [name, response] of [['revoked', () => new Response(null, { status: 401 })], ['outage', () => new Response(null, { status: 503 })],
    ['identity', () => Response.json(other)]]) {
    const state = validated(); heldFetch();
    await render(kept('visible', shell(state)));
    await render(kept('hidden', shell(state)));
    await render(kept('visible', shell(state)));
    assertConcealed(name);
    await answer(response());
    assert.equal(draft(), null, name); assert.equal(container.textContent.includes(user.email), false, name);
    assert.equal(refreshes.length, name === 'outage' ? 0 : 1, name);
    refreshes.length = 0; await unmount();
  }
});

test('a page rebuilt from an already used server answer is checked before it is shown', async () => {
  const state = validated(); heldFetch();
  await render(shell(state)); assertShown('first view');
  await unmount();
  await render(shell(state));
  assertConcealed('rebuilt');
  assert.deepEqual(calls, ['/api/auth/me']);
  await answer(new Response(null, { status: 401 }));
  assert.equal(draft(), null);
});

test('leaving the tab or the document hides the page until it is checked again', async () => {
  for (const [name, leave, come] of [
    ['tab', () => visibility('hidden'), () => visibility('visible')],
    ['document', () => act(async () => { window.dispatchEvent(new dom.window.PageTransitionEvent('pagehide', { persisted: true })); }),
      () => act(async () => { window.dispatchEvent(new dom.window.PageTransitionEvent('pageshow', { persisted: true })); })],
  ]) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    heldFetch(); await render(shell(validated()));
    draft().value = 'unsent';
    await leave();
    assertConcealed(`${name} left`); assert.equal(calls.length, 0, name);
    await come();
    assertConcealed(`${name} returned`); assert.deepEqual(calls, ['/api/auth/me'], name);
    await answer(Response.json(user));
    assertShown(`${name} verified`); assert.equal(draft().value, 'unsent', name);
    assert.equal(refreshes.length, 0, name);
    await unmount();
  }
});

test('leaving covers the page at once, before React renders, so a kept document holds nothing visible', async () => {
  for (const event of ['pagehide', 'visibilitychange']) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    heldFetch(); await render(shell(validated()));
    const page = draft().closest('.mx-auto');
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    let covered;
    await act(async () => {
      (event === 'pagehide' ? window : document).dispatchEvent(new dom.window.Event(event));
      // Still inside the event's turn: React has not rendered yet.
      covered = [page.style.visibility, page.hasAttribute('inert')];
    });
    assert.deepEqual(covered, ['hidden', true], event);
    await unmount();
  }
});

test('a check answered while the tab is in the background does not uncover the page', async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  heldFetch(); await render(shell(validated()));
  await act(async () => { window.dispatchEvent(new dom.window.Event('focus')); });
  const early = answer;
  await visibility('hidden');
  await early(Response.json(user));
  assertConcealed('late answer'); assert.equal(refreshes.length, 0);
  await visibility('visible');
  assertConcealed('returned'); assert.equal(calls.length, 2);
  await answer(Response.json(user));
  assertShown('verified');
});

test('a page hidden or left while a check is running is shown after the next successful check', async () => {
  const state = validated(); heldFetch();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  await render(kept('visible', shell(state)));
  await act(async () => { window.dispatchEvent(new dom.window.Event('focus')); });
  await render(kept('hidden', shell(state)));
  await render(kept('visible', shell(state)));
  assertConcealed('shown again');
  await answer(Response.json(user));
  assertShown('verified'); assert.equal(refreshes.length, 0);
});

const input = name => container.querySelector(`input[name="${name}"]`);
const submitButton = () => container.querySelector('button[type="submit"]');
const dispatchSubmit = () => act(async () => { container.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
const forms = [
  ['sign-in', () => provider(signedOut, React.createElement(LoginForm)), ['email', 'password'], 'Sign in', () => Response.json(user)],
  ['registration', () => React.createElement(RegisterForm), ['email', 'password', 'confirmPassword'], 'Create account', () => Response.json(user, { status: 201 })],
];
const fill = names => { for (const name of names) input(name).value = name === 'email' ? user.email : 'valid-password-123'; };

test('a form shown again after succeeding is usable, not stuck as pending', async () => {
  for (const [name, form, fields, label, success] of forms) {
    heldFetch(); const tree = form();
    await render(kept('visible', tree));
    fill(fields); await dispatchSubmit(); await answer(success());
    assert.equal(submitButton().disabled, true, name);
    await render(kept('hidden', tree));
    await render(kept('visible', tree));
    assert.equal(submitButton().disabled, false, name); assert.equal(submitButton().textContent, label, name);
    for (const field of fields) { assert.equal(input(field).disabled, false, name); assert.equal(input(field).value, '', name); }
    fill(fields); await dispatchSubmit(); assert.equal(calls.length, 2, name);
    await unmount();
  }
});

test('a form still waiting stays locked when shown again, and unlocks whatever the late answer', async () => {
  for (const [name, form, fields, label, success] of forms) {
    for (const response of [success, () => new Response(null, { status: 500 })]) {
      for (const answeredWhileHidden of [false, true]) {
        heldFetch(); replacements.length = 0; const tree = form();
        await render(kept('visible', tree));
        fill(fields); await dispatchSubmit();
        await render(kept('hidden', tree));
        if (answeredWhileHidden) await answer(response());
        await render(kept('visible', tree));
        if (!answeredWhileHidden) {
          assert.equal(submitButton().disabled, true, name);
          await dispatchSubmit(); assert.equal(calls.length, 1, name);
        } else {
          assert.equal(submitButton().disabled, false, name); assert.equal(submitButton().textContent, label, name);
          assert.equal(replacements.length, 0, name);
        }
        await unmount();
      }
    }
  }
});

test('the sign-out button is usable when a signed-out page is shown again', async () => {
  heldFetch(); const tree = provider(validated(), React.createElement(LogoutButton));
  await render(kept('visible', tree));
  const button = () => container.querySelector('button');
  await act(async () => button().click()); await answer(new Response(null, { status: 204 }));
  await render(kept('hidden', tree));
  await render(kept('visible', tree));
  assert.equal(button().disabled, false); assert.equal(button().textContent, 'Sign out');
});

test('server-rendered forms cannot submit before they are interactive', () => {
  for (const [name, form] of forms) {
    const page = new JSDOM(renderToString(form())).window.document;
    assert.equal(page.querySelector('form').getAttribute('method'), 'post', name);
    assert.equal(page.querySelector('button[type="submit"]').disabled, true, name);
    for (const field of page.querySelectorAll('input')) assert.equal(field.disabled, false, name);
  }
});

test('every page under the protected route groups renders through the checked shell', async () => {
  const gates = { '(protected)': 'AuthenticatedDashboard', '(cards)': 'AuthenticatedCards', '(portfolio)': 'AuthenticatedPortfolio' };
  for (const [group, gate] of Object.entries(gates)) {
    const pages = (await readdir(`src/app/${group}`, { recursive: true })).filter(file => /(^|\/)page\.tsx$/.test(file));
    assert.ok(pages.length, group);
    for (const file of pages) assert.match(await readFile(`src/app/${group}/${file}`, 'utf8'), new RegExp(`<${gate}\\b`), file);
  }
  for (const file of ['dashboard/authenticated-dashboard.tsx', 'cards/authenticated-cards.tsx', 'portfolio/authenticated-portfolio.tsx']) {
    assert.match(await readFile(`src/components/${file}`, 'utf8'), /<DashboardShell\b/, file);
  }
});
