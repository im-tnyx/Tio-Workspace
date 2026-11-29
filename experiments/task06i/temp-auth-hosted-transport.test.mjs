import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, getEventListeners } from 'node:events';
import { Agent, request } from 'node:https';
import { Duplex, PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';
import {
  createTempAuthDispatchSequence, createTempAuthNativeSendPacer, dispatchTempAuthHostedRequest,
  prepareTempAuthHostedRequest, readTempAuthHostedResponse, sendTempAuthRequest
} from './temp-auth-hosted-transport.mjs';
import { useTempAuthOperatorKey, withTempAuthOperatorKeys } from './temp-auth-operator-credentials.mjs';
import { TEMP_AUTH_ORIGIN, TEMP_AUTH_REFRESH_PURPOSE, isCanonicalTempAuthRefreshCredential,
  parseCanonicalTempAuthRefreshCredential, tempAuthRequestPlan } from './temp-auth-pilot-contract.mjs';

const seed = Object.freeze({
  userId: 'bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb',
  email: 'synthetic@example.invalid',
  password: 'synthetic-offline-seed'
});
const plan = tempAuthRequestPlan(seed.userId);
const refreshPlan = tempAuthRequestPlan(seed.userId, TEMP_AUTH_REFRESH_PURPOSE);
const create = { id: seed.userId, email: seed.email, password: seed.password, email_confirm: true };
const grant = { email: seed.email, password: seed.password };
const prepare = (index, body) => prepareTempAuthHostedRequest(seed, plan[index].method, plan[index].url, body);
const legacyRefresh = 'abc123def456';
function modernRefresh(counter, sessionId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', signatureByte = 0x55) {
  let remaining = BigInt(counter);
  const counterBytes = [];
  do {
    let part = Number(remaining & 0x7fn);
    remaining >>= 7n;
    if (remaining) part |= 0x80;
    counterBytes.push(part);
  } while (remaining);
  const raw = Buffer.concat([Buffer.from([0]), Buffer.from(sessionId.replaceAll('-', ''), 'hex'),
    Buffer.from(counterBytes), Buffer.alloc(16, signatureByte)]);
  return Buffer.concat([raw, createHash('sha256').update(raw).digest().subarray(0, 4)]).toString('base64url');
}

test('refresh credentials admit canonical legacy and modern provider formats only', () => {
  for (const value of [legacyRefresh, modernRefresh(1), modernRefresh(2)]) {
    assert.equal(isCanonicalTempAuthRefreshCredential(value), true);
  }
  for (const value of [null, '', ' '.repeat(52), '\t' + legacyRefresh,
    legacyRefresh + ' ', '\n' + modernRefresh(1), modernRefresh(1) + '\r',
    legacyRefresh.toUpperCase(), 'malformed!credential', 'a'.repeat(2049),
    modernRefresh(1).slice(0, -1) + (modernRefresh(1).endsWith('A') ? 'B' : 'A')]) {
    assert.equal(isCanonicalTempAuthRefreshCredential(value), false);
  }
});

test('modern refresh metadata preserves exact session and BigInt counter without token material', () => {
  const largeCounter = 9007199254740993n;
  const parsed = parseCanonicalTempAuthRefreshCredential(modernRefresh(largeCounter));
  assert.deepEqual(parsed, Object.freeze({ format: 'modern',
    sessionId: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', counter: largeCounter }));
  assert.equal(typeof parsed.counter, 'bigint');
  assert.deepEqual(Object.keys(parsed), ['format', 'sessionId', 'counter']);
  assert.deepEqual(parseCanonicalTempAuthRefreshCredential(legacyRefresh), Object.freeze({ format: 'legacy' }));
});

test('C1 prepares only the eight exact HTTPS requests and pins the gateway credential class', () => {
  assert.equal(plan.length, 8);
  for (const [index, entry] of plan.entries()) {
    const prepared = prepare(index, index === 1 ? JSON.stringify(create) : index === 3 ? JSON.stringify(grant) : undefined);
    assert.deepEqual(prepared.options, {
      protocol: 'https:', hostname: new URL(TEMP_AUTH_ORIGIN).hostname,
      servername: new URL(TEMP_AUTH_ORIGIN).hostname, method: entry.method,
      path: entry.url.slice(TEMP_AUTH_ORIGIN.length), port: 443, agent: false,
      rejectUnauthorized: true, maxHeaderSize: 16384
    });
    assert.equal(prepared.keyKind, [3, 4, 5].includes(index) ? 'publishable' : 'secret');
    assert.equal(prepared.usesSession, [4, 5].includes(index));
    assert.ok(Object.isFrozen(prepared.options));
  }
});

test('HOOK-02 pins exactly one refresh route and canonical run-owned credential body', () => {
  assert.equal(refreshPlan.length, 9);
  assert.deepEqual(refreshPlan.map(({ method, url }) => [method, url.slice(TEMP_AUTH_ORIGIN.length)]), [
    ['GET', `/auth/v1/admin/users/${seed.userId}`], ['POST', '/auth/v1/admin/users'],
    ['GET', `/auth/v1/admin/users/${seed.userId}`], ['POST', '/auth/v1/token?grant_type=password'],
    ['POST', '/auth/v1/token?grant_type=refresh_token'], ['GET', '/auth/v1/user'],
    ['POST', '/auth/v1/logout?scope=local'], ['DELETE', `/auth/v1/admin/users/${seed.userId}`],
    ['GET', `/auth/v1/admin/users/${seed.userId}`]
  ]);
  const token = legacyRefresh;
  const body = JSON.stringify({ refresh_token: token });
  const prepared = prepareTempAuthHostedRequest(seed, 'POST', refreshPlan[4].url,
    body, TEMP_AUTH_REFRESH_PURPOSE, token);
  assert.equal(prepared.keyKind, 'publishable');
  assert.equal(prepared.usesSession, false);
  for (const bad of ['{}', JSON.stringify({ refresh_token: 'def456abc123' }),
    JSON.stringify({ refresh_token: token, extra: 1 }), body.replace('{', '{"refresh_token":"duplicate",'),
    ' ' + body]) assert.throws(() => prepareTempAuthHostedRequest(seed, 'POST', refreshPlan[4].url,
    bad, TEMP_AUTH_REFRESH_PURPOSE, token), /SEED_REQUEST_BODY_MISMATCH/);
  for (const admitted of [modernRefresh(1), modernRefresh(2)]) {
    assert.equal(prepareTempAuthHostedRequest(seed, 'POST', refreshPlan[4].url,
      JSON.stringify({ refresh_token: admitted }), TEMP_AUTH_REFRESH_PURPOSE, admitted).keyKind, 'publishable');
  }
  assert.throws(() => prepareTempAuthHostedRequest(seed, 'POST', refreshPlan[4].url, body), /OUTSIDE_ALLOWLIST/);
  assert.throws(() => tempAuthRequestPlan(seed.userId, 'TEMP_AUTH_OTHER_PURPOSE'), /PURPOSE_NOT_ALLOWED/);
});

test('HOOK-02 dispatch order rejects early refresh, replay, alternate routes and expired windows', () => {
  const fresh = () => createTempAuthDispatchSequence(seed.userId, Date.now() + 15_000,
    performance.now() + 15_000, TEMP_AUTH_REFRESH_PURPOSE);
  const advance = (sequence, index, proof = () => false) =>
    sequence(refreshPlan[index].method, refreshPlan[index].url, proof);
  const sequence = fresh();
  assert.throws(() => advance(sequence, 4), /OUT_OF_ORDER/);
  for (const index of refreshPlan.keys()) advance(sequence, index);
  assert.throws(() => advance(sequence, 4), /OUT_OF_ORDER/);
  const cleanup = fresh();
  for (const index of [0, 1, 2, 3, 4]) advance(cleanup, index);
  assert.throws(() => advance(cleanup, 7), /OUT_OF_ORDER/);
  advance(cleanup, 7, () => true);
  advance(cleanup, 8);
  assert.throws(() => advance(createTempAuthDispatchSequence(seed.userId, Date.now(),
    performance.now() + 1000, TEMP_AUTH_REFRESH_PURPOSE), 0), /EXPIRED/);
  assert.throws(() => advance(createTempAuthDispatchSequence(seed.userId, Date.now() + 1000,
    performance.now(), TEMP_AUTH_REFRESH_PURPOSE), 0), /EXPIRED/);
});

test('HOOK-02 refresh response rejects duplicate or malformed JSON before claim classification', async () => {
  const prepared = prepareTempAuthHostedRequest(seed, 'POST', refreshPlan[4].url,
    JSON.stringify({ refresh_token: legacyRefresh }), TEMP_AUTH_REFRESH_PURPOSE, legacyRefresh);
  const response = raw => Object.assign(Readable.from([Buffer.from(raw)]), { statusCode: 200 });
  await assert.rejects(readTempAuthHostedResponse(prepared,
    response('{"access_token":"one","access_token":"two"}')), /JSON_DUPLICATE_MEMBER/);
  await assert.rejects(readTempAuthHostedResponse(prepared,
    response('{"access_token":}')), /INVALID_JSON/);
});

test('C1 rejects alternate origins, route encodings, methods, queries and sibling UUIDs', () => {
  for (const [method, url] of [
    ['GET', plan[0].url.replace('https:', 'http:')],
    ['GET', plan[0].url.replace('.co/', '.co:443/')],
    ['GET', plan[0].url.replace('.co/', '.co.attacker.invalid/')],
    ['GET', plan[0].url.replace('https://', 'https://user@')],
    ['GET', plan[0].url.replace(seed.userId, 'cccccccc-cccc-4ccc-accc-cccccccccccc')],
    ['GET', plan[0].url.replace('/users/', '/users/./')],
    ['GET', plan[0].url + '/'], ['GET', plan[0].url + '#'], ['get', plan[0].url],
    ['HEAD', plan[0].url], ['POST', plan[3].url + '&grant_type=password'],
    ['POST', plan[3].url.replace('password', 'refresh_token')], ['POST', plan[5].url.replace('local', 'global')],
    ['POST', TEMP_AUTH_ORIGIN + '/auth/v1/otp'], ['GET', TEMP_AUTH_ORIGIN + '/storage/v1/bucket']
  ]) {
    assert.throws(() => prepareTempAuthHostedRequest(seed, method, url), /OUTSIDE_ALLOWLIST/);
  }
});

test('C1 rejects mixed, ambiguous, wrong-identity and unsolicited payloads', () => {
  for (const value of [
    null, '{}', JSON.stringify({ ...create, email_confirm: false }), JSON.stringify({ ...create, id: 'wrong' }),
    JSON.stringify({ ...create, user_metadata: {} }), JSON.stringify({ ...create, email: 'other@example.invalid' }),
    JSON.stringify({ ...create, password: 'wrong' }), JSON.stringify(create).replace(/^\{/, '{"email":"other",'),
    ' ' + JSON.stringify(create), Buffer.from(JSON.stringify(create))
  ]) assert.throws(() => prepare(1, value), /SEED_REQUEST_BODY_MISMATCH/);
  assert.throws(() => prepare(3, JSON.stringify(create)), /SEED_REQUEST_BODY_MISMATCH/);
  for (const index of [0, 2, 4, 5, 6, 7]) assert.throws(() => prepare(index, '{}'), /UNEXPECTED_REQUEST_BODY/);
});

test('C1 dispatch rejects replay, missing cleanup proof, and expired UTC or monotonic deadlines', () => {
  const fresh = () => createTempAuthDispatchSequence(seed.userId, Date.now() + 10_000, performance.now() + 10_000);
  const advance = (sequence, index, proof = () => assert.fail('Unexpected cleanup shortcut')) =>
    sequence(plan[index].method, plan[index].url, proof);
  const full = fresh();
  assert.throws(() => advance(full, 1), /OUT_OF_ORDER/);
  for (const index of plan.keys()) advance(full, index);
  assert.throws(() => advance(full, 7), /OUT_OF_ORDER/);
  const partial = fresh();
  for (const index of [0, 1, 2, 3]) advance(partial, index);
  assert.throws(() => advance(partial, 6, () => false), /OUT_OF_ORDER/);
  advance(partial, 6, () => true);
  advance(partial, 7);
  assert.throws(() => advance(partial, 4), /OUT_OF_ORDER/);
  assert.throws(() => advance(createTempAuthDispatchSequence(seed.userId, Date.now(), performance.now() + 1000), 0), /EXPIRED/);
  assert.throws(() => advance(createTempAuthDispatchSequence(seed.userId, Date.now() + 1000, performance.now()), 0), /EXPIRED/);
});

test('C1 rejects redirects and unproven or oversized responses from in-memory streams', async () => {
  const response = (statusCode, chunks = []) => Object.assign(Readable.from(chunks), { statusCode });
  const json = value => Buffer.from(JSON.stringify(value));
  const missing = await readTempAuthHostedResponse(prepare(0), response(404, [json({ code: 'user_not_found' })]));
  assert.deepEqual(await missing.json(), { code: 'user_not_found' });
  assert.equal((await readTempAuthHostedResponse(prepare(5), response(204))).status, 204);
  for (const status of [301, 302, 303, 304, 307, 308]) {
    await assert.rejects(readTempAuthHostedResponse(prepare(0), response(status)), /REDIRECT_REJECTED/);
  }
  await assert.rejects(readTempAuthHostedResponse(prepare(0), response(404, [json({})])), /ABSENCE_UNPROVEN/);
  await assert.rejects(readTempAuthHostedResponse(prepare(5), response(200, [json({})])), /ACKNOWLEDGEMENT_UNPROVEN/);
  const oversized = Buffer.alloc(65_537, 33);
  await assert.rejects(readTempAuthHostedResponse(prepare(0), response(200, [oversized])), /RESPONSE_LIMIT/);
  assert.ok(oversized.every(value => value === 0));
});

function rawProofResponse(chunks) {
  return Object.assign(Readable.from(chunks), { statusCode: 404 });
}

test('C1 accepts the legacy Supabase user absence response at both exact seed checks', async () => {
  const legacy = { code: 404, error_code: 'user_not_found', msg: 'User not found' };
  for (const index of [0, 7]) {
    const response = await readTempAuthHostedResponse(prepare(index),
      rawProofResponse([Buffer.from(JSON.stringify(legacy))]));
    assert.equal(response.status, 404);
    assert.equal(response.ok, false);
    assert.deepEqual(await response.json(), legacy);
  }
});

test('C1 rejects numeric status without exact, unambiguous user absence evidence', async () => {
  for (const body of [
    { code: 404 },
    { code: 404, error_code: 'validation_failed' },
    { code: 404, error_code: null },
    { code: 400, error_code: 'user_not_found' },
    { code: '404', error_code: 'user_not_found' },
    { code: 'validation_failed', error_code: 'user_not_found' }
  ]) {
    await assert.rejects(readTempAuthHostedResponse(prepare(0),
      rawProofResponse([Buffer.from(JSON.stringify(body))])), /TEMP_AUTH_USER_ABSENCE_UNPROVEN/);
  }
});

test('C1 rejects duplicate proof fields before classifying user absence', async () => {
  for (const raw of [
    '{"code":"fixture_error","code":"user_not_found"}',
    '{"error_code":"fixture_error","error_code":"user_not_found"}',
    '{"code":"user_not_found","code":"user_not_found"}'
  ]) {
    const bytes = Buffer.from(raw);
    await assert.rejects(readTempAuthHostedResponse(prepare(0), rawProofResponse([bytes])),
      /TEMP_AUTH_HTTPS_JSON_DUPLICATE_MEMBER/);
    assertWiped(bytes);
  }
});

test('C1 rejects escaped-equivalent and nested duplicate member names', async () => {
  for (const raw of [
    '{"co\\u0064e":"fixture_error","code":"user_not_found"}',
    '{"code":"user_not_found","meta":[{"owner":1,"ow\\u006eer":2}]}',
    '{"code":"user_not_found","meta":{"😀":true,"\\ud83d\\ude00":false}}'
  ]) {
    await assert.rejects(readTempAuthHostedResponse(prepare(0), rawProofResponse([Buffer.from(raw)])),
      /TEMP_AUTH_HTTPS_JSON_DUPLICATE_MEMBER/);
  }
});

test('C1 rejects malformed JSON and malformed UTF-8 even outside proof fields', async () => {
  for (const raw of [
    '{"code":"user_not_found",}',
    '{"code":"user_not_found","meta":[01]}',
    '{"code":"user_not_found","message":"bad\\u00gg"}',
    '{"code":"user_not_found","message":"unfinished',
    '{"code":"user_not_found"}null'
  ]) {
    await assert.rejects(readTempAuthHostedResponse(prepare(0), rawProofResponse([Buffer.from(raw)])),
      /TEMP_AUTH_HTTPS_INVALID_JSON/);
  }
  const chunks = [Buffer.from('{"code":"user_not_found","message":"'), Buffer.of(0xe2),
    Buffer.of(0x82), Buffer.from('"}')];
  await assert.rejects(readTempAuthHostedResponse(prepare(0), rawProofResponse(chunks)),
    /TEMP_AUTH_HTTPS_INVALID_UTF8/);
  for (const bytes of chunks) assertWiped(bytes);
});

test('C1 accepts an unambiguous absence proof and keeps conflicting distinct codes blocked', async () => {
  const raw = '{"co\\u0064e":"user_not_found","meta":[{"name":"one"},{"name":" café \\"code\\":"}]}';
  const bytes = Buffer.from(raw);
  const split = bytes.indexOf(0xc3) + 1;
  const found = await readTempAuthHostedResponse(prepare(0), rawProofResponse([
    bytes.subarray(0, split), bytes.subarray(split)
  ]));
  assert.equal(found.status, 404);
  assert.deepEqual(await found.json(), {
    code: 'user_not_found', meta: [{ name: 'one' }, { name: ' café "code":' }]
  });
  const conflict = Buffer.from('{"error_code":"fixture_error","code":"user_not_found"}');
  await assert.rejects(readTempAuthHostedResponse(prepare(0), rawProofResponse([conflict])),
    /TEMP_AUTH_USER_ABSENCE_UNPROVEN/);
});

test('C1 bounds parser depth before classification and accepts the exact response byte ceiling', async () => {
  const nested = depth => Buffer.from('{"code":"user_not_found","meta":' +
    '['.repeat(depth) + 'null' + ']'.repeat(depth) + '}');
  assert.equal((await readTempAuthHostedResponse(prepare(0), rawProofResponse([nested(63)]))).status, 404);
  await assert.rejects(readTempAuthHostedResponse(prepare(0), rawProofResponse([nested(64)])),
    /TEMP_AUTH_HTTPS_JSON_DEPTH_LIMIT/);
  const json = '{"code":"user_not_found"}';
  const maximum = Buffer.from(json.padEnd(65_536, ' '));
  const response = await readTempAuthHostedResponse(prepare(0), rawProofResponse([maximum]));
  assert.deepEqual(await response.json(), { code: 'user_not_found' });
  assertWiped(maximum);
});

function credentialRequest(prepared, overrides = {}) {
  return {
    prepared, key: Buffer.from('inert-http-fixture-key'), expiresAt: Date.now() + 60_000,
    monotonicExpiresAt: performance.now() + 60_000, ...overrides
  };
}

function recordingRequest() {
  const socket = new EventEmitter();
  const outbound = new EventEmitter();
  const observation = { opens: 0, writes: 0, destroyed: 0, sends: [] };
  outbound.end = body => {
    observation.writes += 1;
    observation.sends.push(performance.now());
    observation.body = body;
  };
  outbound.destroy = () => { observation.destroyed += 1; };
  return {
    observation, outbound, socket,
    open(headers, respond) {
      observation.opens += 1;
      observation.headers = headers;
      observation.respond = respond;
      return outbound;
    }
  };
}

function assertWiped(bytes) {
  assert.ok(Buffer.isBuffer(bytes));
  assert.ok(bytes.every(value => value === 0));
}

test('HOOK-02 late cancellation during native pacing does not send refresh material', async () => {
  const token = legacyRefresh;
  const prepared = prepareTempAuthHostedRequest(seed, 'POST', refreshPlan[4].url,
    JSON.stringify({ refresh_token: token }), TEMP_AUTH_REFRESH_PURPOSE, token);
  const pacer = createTempAuthNativeSendPacer();
  pacer.recordSend();
  const controller = new AbortController();
  const rec = recordingRequest();
  const pending = sendTempAuthRequest(credentialRequest(prepared, { pacer,
    requestBody: JSON.stringify({ refresh_token: token }), signal: controller.signal }), rec.open);
  rec.outbound.emit('socket', rec.socket);
  rec.socket.emit('secureConnect');
  controller.abort();
  await assert.rejects(pending, /AbortError|ABORTED/);
  assert.equal(rec.observation.opens, 1);
  assert.equal(rec.observation.writes, 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('C1 sends wipeable key and bearer headers through Node HTTPS serialization with an in-memory socket', async t => {
  const bearer = 'inert.fixture.token';
  const options = credentialRequest(prepare(5), { sessionBearer: bearer });
  const expectedKeyHeader = Buffer.concat([Buffer.from('apikey: '), options.key, Buffer.from('\r\n')]);
  const expectedBearer = Buffer.from('authorization: Bearer inert.fixture.token\r\n');
  let serialized = false;
  let outbound;
  let requestKey;
  let requestBearer;
  class OfflineAgent extends Agent {
    createConnection() {
      const socket = new Duplex({
        read() {},
        write(bytes, _encoding, done) {
          serialized = bytes.includes(expectedKeyHeader) && bytes.includes(expectedBearer);
          done();
          this.push(Buffer.from('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n'));
        }
      });
      setImmediate(() => socket.emit('secureConnect'));
      return socket;
    }
  }
  const agent = new OfflineAgent();
  t.after(() => agent.destroy());
  const response = await sendTempAuthRequest(options, (headers, respond) => {
    requestKey = headers.apikey;
    requestBearer = headers.authorization;
    assert.ok(Buffer.isBuffer(requestKey) && requestKey.equals(options.key));
    assert.notEqual(requestKey, options.key);
    assert.ok(Buffer.isBuffer(requestBearer));
    outbound = request({ hostname: 'offline.invalid', agent, headers }, respond);
    return outbound;
  });
  assert.equal(response.status, 204);
  assert.equal(serialized, true);
  assert.equal(outbound.getHeader('apikey'), requestKey);
  assert.equal(outbound.getHeader('authorization'), requestBearer);
  assertWiped(requestKey);
  assertWiped(requestBearer);
  assert.ok(options.key.equals(Buffer.from('inert-http-fixture-key')));
});

test('C1 wipes request credentials on timeout and never writes after late TLS connection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { observation, outbound, socket, open } = recordingRequest();
  const pending = sendTempAuthRequest(credentialRequest(prepare(4), { sessionBearer: 'inert.fixture.token' }), open);
  outbound.emit('socket', socket);
  t.mock.timers.tick(10_000);
  await assert.rejects(pending, /TEMP_AUTH_HTTPS_DEADLINE/);
  assertWiped(observation.headers.apikey);
  assertWiped(observation.headers.authorization);
  socket.emit('secureConnect');
  assert.equal(observation.writes, 0);
  assert.equal(observation.destroyed, 1);
});

function nativeClock(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const advance = ms => {
    now += ms;
    t.mock.timers.tick(ms);
  };
  advance.stall = ms => {
    now += ms;
  };
  return advance;
}

test('C1 spaces actual sends under unequal TLS delays even with spaced journal admissions', async t => {
  const advance = nativeClock(t);
  const pacer = createTempAuthNativeSendPacer();
  const first = recordingRequest();
  const second = recordingRequest();
  const options = credentialRequest(prepare(0), { pacer });
  let rechecks = 0;
  const firstResponse = sendTempAuthRequest(options, first.open);
  first.outbound.emit('socket', first.socket);
  advance(700);
  first.socket.emit('secureConnect');
  await first.observation.respond(rawProofResponse([Buffer.from('{"code":"user_not_found"}')]));
  await firstResponse;

  // Journal admission #2 is one second after #1, but TLS takes only 30 ms.
  advance(300);
  const secondResponse = sendTempAuthRequest({ ...options, assertReceiptCurrent: () => { rechecks += 1; } }, second.open);
  second.outbound.emit('socket', second.socket);
  advance(30);
  second.socket.emit('secureConnect');
  assert.deepEqual(first.observation.sends, [700]);
  assert.deepEqual(second.observation.sends, []);
  advance(669);
  assert.equal(second.observation.writes, 0);
  assert.equal(rechecks, 0);
  advance(1);
  assert.deepEqual(second.observation.sends, [1700]);
  assert.equal(second.observation.sends[0] - first.observation.sends[0], 1_000);
  assert.equal(rechecks, 1);
  await second.observation.respond(rawProofResponse([Buffer.from('{"code":"user_not_found"}')]));
  await secondResponse;
});

test('C1 rejects pre-aborted signals before opening and cancels a pending TLS connection', async () => {
  const controller = new AbortController();
  const pendingWire = recordingRequest();
  const options = credentialRequest(prepare(4), { signal: controller.signal, sessionBearer: 'inert.fixture.token' });
  const pending = sendTempAuthRequest(options, pendingWire.open);
  pendingWire.outbound.emit('socket', pendingWire.socket);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  pendingWire.socket.emit('secureConnect');
  assert.equal(pendingWire.observation.writes, 0);
  assert.equal(pendingWire.observation.destroyed, 1);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  assertWiped(pendingWire.observation.headers.apikey);
  assertWiped(pendingWire.observation.headers.authorization);
  const unopened = recordingRequest();
  await assert.rejects(sendTempAuthRequest(options, unopened.open), { name: 'AbortError' });
  assert.equal(unopened.observation.opens, 0);
});

test('C1 cancels the native pacing wait without sending or renewing the receipt', async t => {
  const advance = nativeClock(t);
  const pacer = createTempAuthNativeSendPacer();
  pacer.recordSend();
  const controller = new AbortController();
  const wire = recordingRequest();
  let rechecks = 0;
  const options = credentialRequest(prepare(0), { pacer, signal: controller.signal,
    assertReceiptCurrent: () => { rechecks += 1; } });
  const pending = sendTempAuthRequest(options, wire.open);
  wire.outbound.emit('socket', wire.socket);
  wire.socket.emit('secureConnect');
  advance(500);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  advance(1000);
  assert.deepEqual(wire.observation.sends, []);
  assert.equal(wire.observation.destroyed, 1);
  assert.equal(rechecks, 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  assertWiped(wire.observation.headers.apikey);
});

test('C1 rechecks the receipt and original deadline after native pacing', async t => {
  const advance = nativeClock(t);
  const pacer = createTempAuthNativeSendPacer();
  pacer.recordSend();
  const expired = recordingRequest();
  const stale = recordingRequest();
  const expiry = sendTempAuthRequest(credentialRequest(prepare(0), { pacer, monotonicExpiresAt: 500 }), expired.open);
  const recheck = sendTempAuthRequest(credentialRequest(prepare(0), {
    pacer, assertReceiptCurrent: () => { throw new Error('fixture receipt no longer pending'); }
  }), stale.open);
  expired.outbound.emit('socket', expired.socket);
  stale.outbound.emit('socket', stale.socket);
  expired.socket.emit('secureConnect');
  stale.socket.emit('secureConnect');
  advance(500);
  await assert.rejects(expiry, /TEMP_AUTH_HTTPS_DEADLINE/);
  advance(500);
  await assert.rejects(recheck, /TEMP_AUTH_HTTPS_SEND_NOT_AUTHORIZED/);
  assert.equal(expired.observation.writes + stale.observation.writes, 0);
  assertWiped(expired.observation.headers.apikey);
  assertWiped(stale.observation.headers.apikey);
});

test('C1 blocks send when synchronous receipt revalidation crosses the native request deadline before timeout fires', async t => {
  const advance = nativeClock(t);
  const pacer = createTempAuthNativeSendPacer();
  const wire = recordingRequest();
  const requestBody = JSON.stringify(create);
  let rechecks = 0;
  const pending = sendTempAuthRequest(credentialRequest(prepare(1, requestBody), {
    requestBody,
    pacer,
    expiresAt: Date.now() + 60_000,
    monotonicExpiresAt: 60_000,
    assertReceiptCurrent() {
      rechecks += 1;
      advance.stall(600);
    }
  }), wire.open);
  wire.outbound.emit('socket', wire.socket);
  advance(9_711);
  wire.socket.emit('secureConnect');
  await assert.rejects(pending, { message: 'TEMP_AUTH_HTTPS_DEADLINE' });
  assert.equal(performance.now(), 10_311);
  assert.equal(rechecks, 1);
  assert.equal(wire.observation.writes, 0);
  assert.equal(wire.observation.body, undefined);
  assert.deepEqual(wire.observation.sends, []);
  assert.equal(wire.observation.destroyed, 1);
  assert.equal(pacer.delay(), 0);
  assertWiped(wire.observation.headers.apikey);

  const lateSocket = new EventEmitter();
  wire.outbound.emit('socket', lateSocket);
  lateSocket.emit('secureConnect');
  wire.socket.emit('secureConnect');
  const lateResponse = rawProofResponse([Buffer.from('{"code":"user_not_found"}')]);
  await wire.observation.respond(lateResponse);
  assert.equal(lateResponse.destroyed, true);
  assert.equal(wire.observation.writes, 0);
  assert.equal(rechecks, 1);
});

test('C1 enforces the native request deadline before opening HTTPS', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  t.mock.method(performance, 'now', () => (++calls <= 4 ? 0 : 10_000));
  const wire = recordingRequest();
  const options = credentialRequest(prepare(4), {
    sessionBearer: 'inert.fixture.token',
    expiresAt: Date.now() + 60_000,
    monotonicExpiresAt: 60_000
  });
  await assert.rejects(sendTempAuthRequest(options, wire.open), { message: 'TEMP_AUTH_HTTPS_DEADLINE' });
  assert.equal(wire.observation.opens, 0);
  assert.equal(wire.observation.writes, 0);
});

test('C1 rejects when native request deadline timer expires during pacing while signed authorization remains valid', async t => {
  const advance = nativeClock(t);
  const pacer = createTempAuthNativeSendPacer();
  const wire = recordingRequest();
  let rechecks = 0;
  const pending = sendTempAuthRequest(credentialRequest(prepare(4), {
    sessionBearer: 'inert.fixture.token',
    pacer,
    expiresAt: Date.now() + 60_000,
    monotonicExpiresAt: 60_000,
    assertReceiptCurrent() { rechecks += 1; }
  }), wire.open);
  advance(9_500);
  pacer.recordSend();
  wire.outbound.emit('socket', wire.socket);
  wire.socket.emit('secureConnect');
  advance(500);
  await assert.rejects(pending, { message: 'TEMP_AUTH_HTTPS_DEADLINE' });
  advance(1_000);
  assert.equal(wire.observation.writes, 0);
  assert.equal(rechecks, 0);
  assert.equal(wire.observation.destroyed, 1);
  assertWiped(wire.observation.headers.apikey);
  assertWiped(wire.observation.headers.authorization);
});

test('C1 rejects post-pacing send when native request deadline expires before timeout callback executes', async t => {
  const advance = nativeClock(t);
  const pacer = createTempAuthNativeSendPacer();
  const wire = recordingRequest();
  let rechecks = 0;
  const pending = sendTempAuthRequest(credentialRequest(prepare(0), {
    pacer,
    expiresAt: Date.now() + 60_000,
    monotonicExpiresAt: 60_000,
    assertReceiptCurrent() { rechecks += 1; }
  }), wire.open);
  advance(8_999);
  pacer.recordSend();
  wire.outbound.emit('socket', wire.socket);
  wire.socket.emit('secureConnect');
  advance.stall(1);
  advance(1_000);
  await assert.rejects(pending, { message: 'TEMP_AUTH_HTTPS_DEADLINE' });
  assert.equal(wire.observation.writes, 0);
  assert.equal(rechecks, 0);
  assert.equal(wire.observation.destroyed, 1);
  assertWiped(wire.observation.headers.apikey);
});

test('C1 rejects response processing when native request deadline timer fires mid-stream', async t => {
  const advance = nativeClock(t);
  const wire = recordingRequest();
  const pending = sendTempAuthRequest(credentialRequest(prepare(0), {
    expiresAt: Date.now() + 60_000,
    monotonicExpiresAt: 60_000
  }), wire.open);
  wire.outbound.emit('socket', wire.socket);
  wire.socket.emit('secureConnect');
  assert.equal(wire.observation.writes, 1);
  const stalledStream = new PassThrough();
  stalledStream.statusCode = 200;
  const stalledDone = wire.observation.respond(stalledStream);
  stalledStream.write(Buffer.from('{"id":'));
  advance(10_000);
  await assert.rejects(pending, { message: 'TEMP_AUTH_HTTPS_DEADLINE' });
  stalledStream.end();
  await stalledDone;
  assert.equal(wire.observation.destroyed, 1);
  assertWiped(wire.observation.headers.apikey);
});

test('C1 rejects response processing when native request deadline passes before response acceptance', async t => {
  const advance = nativeClock(t);
  const wire = recordingRequest();
  const pending = sendTempAuthRequest(credentialRequest(prepare(0), {
    expiresAt: Date.now() + 60_000,
    monotonicExpiresAt: 60_000
  }), wire.open);
  wire.outbound.emit('socket', wire.socket);
  wire.socket.emit('secureConnect');
  advance(9_500);
  const lateStream = Object.assign(Readable.from((async function* () {
    yield Buffer.from('{"code":');
    advance.stall(600);
    yield Buffer.from('"user_not_found"}');
  })()), { statusCode: 404 });
  await wire.observation.respond(lateStream);
  await assert.rejects(pending, { message: 'TEMP_AUTH_HTTPS_DEADLINE' });
  assert.equal(lateStream.destroyed, true);
  assert.equal(wire.observation.destroyed, 1);
  assertWiped(wire.observation.headers.apikey);
});

test('C1 aborts an already sent request without hiding the send or retaining buffers', async () => {
  const controller = new AbortController();
  const wire = recordingRequest();
  const requestBody = JSON.stringify(create);
  const pending = sendTempAuthRequest(credentialRequest(prepare(1, requestBody), {
    requestBody, signal: controller.signal
  }), wire.open);
  wire.outbound.emit('socket', wire.socket);
  wire.socket.emit('secureConnect');
  assert.equal(wire.observation.writes, 1);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(wire.observation.writes, 1);
  assert.equal(wire.observation.destroyed, 1);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  assertWiped(wire.observation.headers.apikey);
  assertWiped(wire.observation.body);
});

test('C1 rejects a redirect without retry and wipes the key and request body', async () => {
  const { observation, outbound, socket, open } = recordingRequest();
  const requestBody = JSON.stringify(create);
  const pending = sendTempAuthRequest(credentialRequest(prepare(1, requestBody), { requestBody }), open);
  outbound.emit('socket', socket);
  socket.emit('secureConnect');
  assert.ok(Buffer.isBuffer(observation.body) && observation.body.equals(Buffer.from(requestBody)));
  assert.equal(observation.headers['content-length'], observation.body.length);
  await observation.respond(Object.assign(Readable.from([]), {
    statusCode: 307, headers: { location: 'https://other.invalid/' }
  }));
  await assert.rejects(pending, /TEMP_AUTH_HTTPS_RESPONSE_REJECTED/);
  assertWiped(observation.headers.apikey);
  assertWiped(observation.body);
  assert.equal(observation.opens, 1);
  assert.equal(observation.writes, 1);
  assert.equal(observation.destroyed, 1);
});

test('C1 treats ambiguous response proof as a failed request and wipes its key', async () => {
  const { observation, outbound, socket, open } = recordingRequest();
  const pending = sendTempAuthRequest(credentialRequest(prepare(0)), open);
  outbound.emit('socket', socket);
  socket.emit('secureConnect');
  await observation.respond(rawProofResponse([Buffer.from('{"code":"fixture_error","code":"user_not_found"}')]));
  await assert.rejects(pending, /TEMP_AUTH_HTTPS_RESPONSE_REJECTED/);
  assertWiped(observation.headers.apikey);
  assert.equal(observation.opens, 1);
  assert.equal(observation.destroyed, 1);
});

test('C1 wipes request credentials when opening or sending fails and sanitizes the error', async () => {
  const options = credentialRequest(prepare(5), { sessionBearer: 'inert.fixture.token' });
  let captured;
  await assert.rejects(sendTempAuthRequest(options, headers => {
    captured = headers;
    throw new Error('synthetic untrusted opener detail');
  }), { message: 'TEMP_AUTH_HTTPS_REQUEST_FAILED' });
  assertWiped(captured.apikey);
  assertWiped(captured.authorization);

  const { observation, outbound, socket, open } = recordingRequest();
  const pending = sendTempAuthRequest(options, open);
  outbound.emit('socket', socket);
  socket.emit('secureConnect');
  outbound.emit('error', new Error('synthetic untrusted request detail'));
  await assert.rejects(pending, { message: 'TEMP_AUTH_HTTPS_REQUEST_FAILED' });
  assertWiped(observation.headers.apikey);
  assertWiped(observation.headers.authorization);
  assert.equal(observation.destroyed, 1);
});

test('C1 native HTTPS rejects missing or fabricated dispatch receipts before reaching the wire', async () => {
  await assert.rejects(dispatchTempAuthHostedRequest({}), /LIVE_BLOCKED/);
  const authority = new Proxy({}, { get: () => assert.fail('Authority dereferenced before Gate 3') });
  await assert.rejects(dispatchTempAuthHostedRequest({ authority }), /LIVE_BLOCKED/);
});

test('C1 opaque key lease rejects forged handles and wipes both masked buffers on failure', async () => {
  const values = ['publishable', 'secret'].map(kind => ['sb', kind, 'inertFixture1234567890'].join('_'));
  const digests = values.map(value => createHash('sha256').update(value).digest('hex'));
  const input = new PassThrough();
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = flag => { input.isRaw = flag; };
  const transcript = [];
  let next = 0;
  const output = { write(line) {
    transcript.push(line);
    if (line.includes('(hidden)')) queueMicrotask(() => input.write(Buffer.from(values[next++] + '\r')));
  } };
  const observed = [];
  let leased;
  await assert.rejects(withTempAuthOperatorKeys({ publishable: digests[0], secret: digests[1] }, lease => {
    leased = lease;
    for (const kind of ['publishable', 'secret']) {
      useTempAuthOperatorKey(lease, kind, value => { observed.push(value); });
    }
    assert.throws(() => useTempAuthOperatorKey({}, 'secret', () => assert.fail()), /LEASE_UNAVAILABLE/);
    throw new Error('synthetic callback failure');
  }, input, output), /synthetic callback failure/);
  assert.equal(observed.length, 2);
  assert.ok(observed.every(buffer => buffer.every(value => value === 0)));
  assert.ok(values.every(value => !transcript.join('').includes(value)));
  assert.throws(() => useTempAuthOperatorKey(leased, 'secret', () => assert.fail()), /LEASE_UNAVAILABLE/);
});
