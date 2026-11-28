import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';
import {
  assertTempAuthHostedRuntime, createTempAuthDispatchSequence, dispatchTempAuthHostedRequest,
  prepareTempAuthHostedRequest, readTempAuthHostedResponse
} from './temp-auth-hosted-transport.mjs';
import { useTempAuthOperatorKey, withTempAuthOperatorKeys } from './temp-auth-operator-credentials.mjs';
import { TEMP_AUTH_ORIGIN, tempAuthRequestPlan } from './temp-auth-pilot-contract.mjs';
import { readTempAuthRuntimeIdentity } from './temp-auth-launcher.mjs';

const seed = Object.freeze({
  userId: 'bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb',
  email: 'synthetic@example.invalid',
  password: 'synthetic-offline-seed'
});
const plan = tempAuthRequestPlan(seed.userId);
const create = { id: seed.userId, email: seed.email, password: seed.password, email_confirm: true };
const grant = { email: seed.email, password: seed.password };
const prepare = (index, body) => prepareTempAuthHostedRequest(seed, plan[index].method, plan[index].url, body);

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

test('C1 refuses historical runtime receipts and the current matched runtime still cannot reach the wire', async () => {
  const runtime = readTempAuthRuntimeIdentity();
  const reviewed = { reviewedHead: runtime.runtimeHead, reviewedDigest: runtime.runtimeDigest };
  assert.doesNotThrow(() => assertTempAuthHostedRuntime(runtime, reviewed));
  for (const historical of [
    { ...runtime, runtimeHead: '91e16b73cec9829e04cdac3cb0155b926f549737' },
    { ...runtime, runtimeDigest: '38f1f697dad9026c7d5a588376bddfe503a21477a7833c582c60575be943f6a4' }
  ]) {
    await assert.rejects(dispatchTempAuthHostedRequest({ runtime: historical,
      reviewed: { reviewedHead: historical.runtimeHead, reviewedDigest: historical.runtimeDigest } }), /HISTORICAL_RUNTIME/);
  }
  await assert.rejects(dispatchTempAuthHostedRequest({ runtime, reviewed: { ...reviewed, reviewedDigest: 'a'.repeat(64) } }),
    /IDENTITY_MISMATCH/);
  const authority = new Proxy({}, { get: () => assert.fail('Authority dereferenced before Gate 3') });
  await assert.rejects(dispatchTempAuthHostedRequest({ runtime, reviewed, authority }), /LIVE_BLOCKED/);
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
