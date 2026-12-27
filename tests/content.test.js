import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { initialState } from '../src/model.js';

const source = await readFile(new URL('../src/content.js', import.meta.url), 'utf8');

function setup() {
  const connections = [];
  const requests = [];
  const timers = [];
  const listeners = {};
  let getState;
  runInNewContext(source, {
    chrome: { runtime: {
      id: 'test-extension',
      connect() {
        const connection = {
          onMessage: { addListener(fn) { connection.message = fn; } },
          onDisconnect: { addListener(fn) { connection.disconnect = fn; } }
        };
        connections.push(connection);
        return connection;
      },
      sendMessage() { return new Promise(resolve => requests.push(data => resolve({ ok: true, data }))); }
    } },
    GitHubTaskTrackerFilter: { isList: () => false, taskKey: () => null, create(options) { getState = options.getState; return { sync() {} }; } },
    GitHubTaskTrackerLabelOrder: { styles: '' },
    GitHubTaskTrackerLabelPicker: { styles: '' },
    location: { pathname: '/' },
    document: { documentElement: {}, addEventListener() {} },
    window: { addEventListener(name, fn) { listeners[name] = fn; } },
    MutationObserver: class { observe() {} },
    setTimeout(fn) { timers.push(fn); },
    console
  });
  return { connections, requests, timers, listeners, getState: () => getState() };
}

test('back/forward cache restoration resubscribes once and refreshes missed changes', async () => {
  const client = setup();
  const old = client.connections[0];
  let closed = false;
  const lateDisconnect = old.disconnect;
  old.disconnect = () => { closed = true; };
  client.listeners.pagehide({ persisted: true });
  assert.ok(closed);
  client.listeners.pageshow({ persisted: true });
  lateDisconnect();
  client.requests[1](initialState());
  const updated = { ...initialState(), pullRequests: { 'a/b#issue-3': ['wait-review'] } };
  client.connections[1].message(updated);
  client.requests[0](initialState());
  await new Promise(resolve => setImmediate(resolve));
  old.message(initialState());
  for (const timer of client.timers) timer();
  assert.equal(client.connections.length, 2);
  assert.deepEqual(client.getState(), updated);
});

test('a pending reconnect cannot open a port while cached or duplicate the restored port', () => {
  const client = setup();
  client.connections[0].disconnect();
  const retry = client.timers.shift();
  client.listeners.pagehide({ persisted: true });
  retry();
  assert.equal(client.connections.length, 1);
  client.listeners.pageshow({ persisted: true });
  retry();
  assert.equal(client.connections.length, 2);
});

test('content initialization accepts a snapshot but never overwrites a newer broadcast', async () => {
  const client = setup();
  const older = initialState();
  const newer = { ...older, notes: { 'a/b#1': 'Latest note' } };
  client.connections[0].message(newer);
  client.requests[0](older);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(client.getState(), newer);

  const fresh = setup();
  fresh.requests[0](older);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fresh.getState(), older);
  fresh.connections[0].message(newer);
  assert.deepEqual(fresh.getState(), newer);
});

test('disconnected content connections cannot overwrite state during reconnection', async () => {
  const client = setup();
  const older = initialState();
  client.connections[0].disconnect();
  client.requests[0](older);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(client.getState(), undefined);
  client.timers.shift()();
  const newer = { ...older, notes: { 'a/b#1': 'Reconnected' } };
  client.requests[1](newer);
  await new Promise(resolve => setImmediate(resolve));
  client.connections[0].message(older);
  assert.deepEqual(client.getState(), newer);
});
