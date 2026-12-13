import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();

async function loadWsTicketStore() {
  const src = fs.readFileSync(path.join(ROOT, 'backend/src/securityHelpers.ts'), 'utf8');
  const start = src.indexOf('export class WsTicketStore');
  const end = src.indexOf('\nexport ', start + 10);
  const block = end > start ? src.slice(start, end) : src.slice(start);
  const js =
    "import crypto from 'node:crypto';\n" +
    block
      .replace(/private readonly /g, '').replace(/defaultTtlMs: number;/g, 'defaultTtlMs;').replace(/maxTickets: number;/g, 'maxTickets;')
      .replace(/private readonly (\w+):\s*[^;]+;/g, '$1;')
      .replace(/constructor\(opts\?:\s*\{[^}]+\}\)/g, 'constructor(opts)')
      .replace(/issue\([^{]+\{/g, 'issue(payload, ttlMs = this.defaultTtlMs, now = Date.now()) {')
      .replace(/size\(\):\s*number\s*\{/g, 'size() {')
      .replace(/consume\(ticket:\s*string,\s*now\s*=\s*Date\.now\(\)\):\s*[^{]+\{/g, 'consume(ticket, now = Date.now()) {')
      .replace(/pruneExpired\(now\s*=\s*Date\.now\(\)\):\s*number/g, 'pruneExpired(now = Date.now())')
      .replace(/new Map<[^>]+>\(\)/g, 'new Map()');
  const tmpPath = path.join(ROOT, 'tests/.tmp_p22_ws_store.mjs');
  fs.writeFileSync(tmpPath, js, 'utf8');
  try {
    return await import(`${pathToFileURL(tmpPath).href}?t=${Date.now()}`);
  } finally {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  }
}

test('P2.2.1: subscribePosRealtime deduce eventos duplicados, pausa offline, reconecta y dispara catch-up', async () => {
  const clientSrc = fs.readFileSync(path.join(ROOT, 'src/services/posBackendClient.ts'), 'utf8');
  const appCtxSrc = fs.readFileSync(path.join(ROOT, 'src/context/AppContext.tsx'), 'utf8');

  assert.match(clientSrc, /export function subscribePosRealtime\(/);
  assert.match(clientSrc, /onReconnect\?: \(\) => void/);
  assert.match(clientSrc, /dedupWindowMs\?: number/);
  assert.match(clientSrc, /isDuplicateEvent/);
  assert.match(clientSrc, /navigator\.onLine === false/);
  assert.match(clientSrc, /window\.addEventListener\('online', handleOnline\)/);
  assert.match(clientSrc, /window\.removeEventListener\('online', handleOnline\)/);
  assert.match(clientSrc, /evt\?\.code === 4001 \|\| evt\?\.code === 4003/);

  assert.match(appCtxSrc, /runCoalescedCatalogPull/);
  assert.match(appCtxSrc, /catalogDebounceTimer/);
  assert.match(appCtxSrc, /onReconnect:/);
  assert.match(appCtxSrc, /\[currentUser\?\.id, refreshData, triggerSync\]/);

  const wsInstances = [];
  const listeners = new Map();
  let ticketCalls = 0;

  class MockWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = MockWebSocket.CONNECTING;
      wsInstances.push(this);
    }
    emitOpen() {
      this.readyState = MockWebSocket.OPEN;
      this.onopen?.();
    }
    emitMessage(obj) {
      this.onmessage?.({ data: JSON.stringify(obj) });
    }
    emitClose(code = 1006) {
      this.readyState = MockWebSocket.CLOSED;
      this.onclose?.({ code });
    }
    close() {
      this.readyState = MockWebSocket.CLOSED;
    }
  }

  const prevWindow = globalThis.window;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const setOnlineState = (val) => Object.defineProperty(globalThis, 'navigator', { value: { onLine: val }, configurable: true, writable: true });
  const prevWs = globalThis.WebSocket;
  const prevFetch = globalThis.fetch;
  const prevLS = globalThis.localStorage;

  const store = new Map([['mi_almacen_backend_token', 'jwt-test-token']]);
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  globalThis.WebSocket = MockWebSocket;
  setOnlineState(true);
  globalThis.window = {
    setTimeout,
    clearTimeout,
    addEventListener: (ev, fn) => listeners.set(ev, fn),
    removeEventListener: (ev) => listeners.delete(ev),
  };
  globalThis.fetch = async () => {
    ticketCalls += 1;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ticket: `tkt-${ticketCalls}`, expires_in_ms: 30000 }),
    };
  };

  const modTmp = path.join(ROOT, 'tests/.tmp_p22_ws_client.mjs');
  const startIdx = clientSrc.indexOf('export function subscribePosRealtime(');
  const endIdx = clientSrc.indexOf('export async function backendUpsertSupplier(');
  const wsFnBlock = clientSrc
    .slice(startIdx, endIdx)
    .replace(/export function subscribePosRealtime\([\s\S]*?\): \(\) => void \{/, 'export function subscribePosRealtime(onEvent, onStatusChange, options) {')
    .replace(/let ws: WebSocket \| null = null;/, 'let ws = null;')
    .replace(/let retryTimer: number \| null = null;/, 'let retryTimer = null;')
    .replace(/const seenEvents = new Map<string, number>\(\);/, 'const seenEvents = new Map();')
    .replace(/const isDuplicateEvent = \(parsed: unknown\): boolean => \{/, 'const isDuplicateEvent = (parsed) => {')
    .replace(/const obj = parsed && typeof parsed === 'object' \? \(parsed as Record<string, unknown>\) : null;/, 'const obj = parsed && typeof parsed === "object" ? parsed : null;')
    .replace(/const scheduleReconnect = \(customDelayMs\?: number\) => \{/, 'const scheduleReconnect = (customDelayMs) => {');

  const slice = `
const BACKEND_URL = 'http://127.0.0.1:4000';
function getBackendToken() { return localStorage.getItem('mi_almacen_backend_token'); }
async function backendRequestWsTicket() {
  const res = await fetch(BACKEND_URL + '/api/auth/ws-ticket', { method: 'POST' });
  return JSON.parse(await res.text()).ticket;
}
${wsFnBlock}
`;

  fs.writeFileSync(modTmp, slice, 'utf8');

  try {
    const mod = await import(`${pathToFileURL(modTmp).href}?t=${Date.now()}`);
    const received = [];
    const statuses = [];
    let reconnects = 0;

    const unsub = mod.subscribePosRealtime(
      (ev) => received.push(ev),
      (st) => statuses.push(st),
      { onReconnect: () => { reconnects += 1; }, dedupWindowMs: 2000 }
    );

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(wsInstances.length, 1);
    assert.match(wsInstances[0].url, /\/realtime\?ticket=tkt-1$/);

    wsInstances[0].emitOpen();
    assert.deepEqual(statuses, [true]);
    assert.equal(reconnects, 0);

    wsInstances[0].emitMessage({ evento: 'producto_actualizado', id: 'p-1', updated_at: '2026-12-13T00:00:00Z' });
    wsInstances[0].emitMessage({ evento: 'producto_actualizado', id: 'p-1', updated_at: '2026-12-13T00:00:00Z' });
    wsInstances[0].emitMessage({ evento: 'producto_actualizado', id: 'p-2', updated_at: '2026-12-13T00:00:01Z' });
    assert.equal(received.length, 2);

    setOnlineState(false);
    wsInstances[0].emitClose(1006);
    assert.equal(wsInstances.length, 1);

    setOnlineState(true);
    listeners.get('online')?.();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(wsInstances.length, 2);
    wsInstances[1].emitOpen();
    assert.equal(reconnects, 1);

    unsub();
    assert.equal(listeners.has('online'), false);
  } finally {
    globalThis.window = prevWindow;
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc); else delete globalThis.navigator;
    globalThis.WebSocket = prevWs;
    globalThis.fetch = prevFetch;
    globalThis.localStorage = prevLS;
    if (fs.existsSync(modTmp)) fs.unlinkSync(modTmp);
  }
});

test('P2.2.2: WsTicketStore backend es de un solo uso y respeta límite de capacidad', async () => {
  const routesSrc = fs.readFileSync(path.join(ROOT, 'backend/src/routes.ts'), 'utf8');
  const indexSrc = fs.readFileSync(path.join(ROOT, 'backend/src/index.ts'), 'utf8');

  assert.match(routesSrc, /wsTicketStore = new WsTicketStore\(\{ defaultTtlMs: 30_000, maxTickets: 2000 \}\)/);
  assert.match(indexSrc, /wsTicketStore\.consume\(ticket\)/);
  assert.match(indexSrc, /verifyWsSessionActive/);

  const helpers = await loadWsTicketStore();
  const store = new helpers.WsTicketStore({ defaultTtlMs: 5000, maxTickets: 2 });
  const t1 = store.issue({ userId: 'u1', jti: 'j1', tokenVersion: 1 });
  const t2 = store.issue({ userId: 'u2', jti: 'j2', tokenVersion: 1 });
  const t3 = store.issue({ userId: 'u3', jti: 'j3', tokenVersion: 1 });
  store.pruneExpired();

  assert.equal(store.consume(t1), null);
  assert.equal(store.consume(t2).userId, 'u2');
  assert.equal(store.consume(t2), null);
  assert.equal(store.consume(t3).userId, 'u3');
  assert.equal(store.consume(t3), null);
});
