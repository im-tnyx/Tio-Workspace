import { types } from 'node:util';
import { createHash } from 'node:crypto';
import { TEMP_AUTH_PROJECT, TEMP_AUTH_ORIGIN, TEMP_AUTH_SESSION_RESET_PURPOSE,
  TEMP_AUTH_RESET_OBSERVATIONS, classifyTempAuthResetIdentity, prepareTempAuthResetIdentityQuery
} from './temp-auth-pilot-contract.mjs';
import { parseTempAuthResponseJson } from './temp-auth-response-json.mjs';

const purposes = Object.freeze({
  session_02_post_reset_user_read: {
    method: 'GET', path: '/auth/v1/user', kind: 'read', statuses: [401, 403],
    classification: 'provider_session_revoked', providerEvidence: ['SESSION_NOT_FOUND', 'SESSION_REVOKED', 'AUTH_SESSION_MISSING'],
    prerequisites: ['password_reset_confirmed', 'pre_invalidation_session_valid', 'intended_user_correlated']
  },
  session_03_post_reset_user_read: {
    method: 'GET', path: '/auth/v1/user', kind: 'read', statuses: [401, 403],
    classification: 'provider_session_revoked', providerEvidence: ['SESSION_NOT_FOUND', 'SESSION_REVOKED', 'AUTH_SESSION_MISSING'],
    prerequisites: ['password_reset_confirmed', 'pre_invalidation_session_valid', 'intended_user_correlated']
  },
  session_06_post_reset_edge_probe: {
    method: 'POST', path: '/functions/v1/auth-user-probe', kind: 'other_effect', statuses: [401, 403, 500],
    providerEvidence: ['SESSION_NOT_FOUND', 'AUTH_SESSION_MISSING'],
    classification: 'provider_session_revoked', prerequisites: ['password_reset_confirmed', 'pre_invalidation_session_valid', 'intended_user_correlated']
  },
  targeted_local_logout: {
    method: 'POST', path: '/auth/v1/logout', kind: 'auth_effect', statuses: null,
    classification: null, providerEvidence: ['SESSION_NOT_FOUND', 'AUTH_SESSION_MISSING'],
    prerequisites: ['session_token_correlated']
  },
  credential_verification_local_logout: {
    method: 'POST', path: '/auth/v1/logout', kind: 'auth_effect', statuses: null,
    classification: null, providerEvidence: ['SESSION_NOT_FOUND', 'AUTH_SESSION_MISSING'],
    prerequisites: ['session_token_correlated', 'intended_user_correlated']
  },
  restoration_retry_local_logout: {
    method: 'POST', path: '/auth/v1/logout', kind: 'auth_effect', statuses: null,
    classification: null, providerEvidence: ['SESSION_NOT_FOUND', 'AUTH_SESSION_MISSING'],
    prerequisites: ['session_token_correlated', 'intended_user_correlated']
  }
});

function purposeContract(purpose) {
  return typeof purpose === 'string' && Object.hasOwn(purposes, purpose) ? purposes[purpose] : null;
}

function plainRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || types.isProxy(value) ||
      Object.getOwnPropertySymbols(value).length !== 0) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  for (const key of Object.getOwnPropertyNames(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) return false;
  }
  return true;
}

function exactKeys(value, keys) {
  return plainRecord(value) && Object.getOwnPropertySymbols(value).length === 0 &&
    Object.getOwnPropertyNames(value).length === keys.length && keys.every(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor && Object.hasOwn(descriptor, 'value');
    });
}

function exactRequest(response, expected, projectRef) {
  const target = response?.target;
  return exactKeys(target, ['origin', 'method', 'path', 'scope']) &&
    target.origin === `https://${projectRef}.supabase.co` &&
    target.method === expected.method && target.path === expected.path &&
    target.scope === (expected.path === '/auth/v1/logout' ? 'local' : null) &&
    response.kind === expected.kind;
}

function proofExpected(purpose, classification, status, providerEvidence) {
  const expected = purposeContract(purpose);
  if (!expected) return null;
  if (purpose.startsWith('session_')) {
    return classification === expected.classification && expected.statuses.includes(status) &&
      expected.providerEvidence.includes(providerEvidence) ? expected : null;
  }
  if (purpose.endsWith('_local_logout')) {
    if (classification === 'local_logout_completed' && Number.isInteger(status) && status >= 200 && status < 300) {
      return providerEvidence === null ? expected : null;
    }
    if (classification === 'provider_session_absent' && [400, 401, 403, 404].includes(status) &&
        expected.providerEvidence.includes(providerEvidence)) return expected;
  }
  return null;
}

function validPrerequisites(contract, values, hasSupporting) {
  if (!Array.isArray(values) || new Set(values).size !== values.length ||
      values.some(value => typeof value !== 'string')) return false;
  const allowed = new Set(contract.prerequisites);
  if (hasSupporting) allowed.add('pre_invalidation_session_valid');
  return contract.prerequisites.every(value => values.includes(value)) && values.every(value => allowed.has(value));
}

/**
 * Validate ephemeral provider evidence and return a bounded, secret-free record
 * suitable for durable replay. This function never creates a resolution receipt.
 */
export function validateSessionRevocationEvidence({ entry, proof, expected } = {}) {
  if (!plainRecord(expected) || !plainRecord(entry) || !plainRecord(proof) ||
      typeof expected.projectRef !== 'string' || typeof expected.runId !== 'string' ||
      typeof expected.sessionId !== 'string' || typeof expected.userId !== 'string' ||
      typeof expected.tokenHash !== 'string' || typeof expected.resourceKey !== 'string' ||
      entry.projectRef !== expected.projectRef || entry.runId !== expected.runId ||
      entry.resource !== 'session:' + expected.sessionId || entry.key !== expected.resourceKey ||
      proof.projectRef !== expected.projectRef || proof.runId !== expected.runId ||
      proof.sessionId !== expected.sessionId || proof.userId !== expected.userId ||
      proof.tokenHash !== expected.tokenHash || !Array.isArray(entry.requestOrdinals) ||
      !Array.isArray(entry.responses) || entry.requestOrdinals.length === 0 ||
      entry.responses.length !== entry.requestOrdinals.length ||
      !Array.isArray(proof.prerequisites) || !Array.isArray(proof.supportingOrdinals) ||
      (proof.supportingRequests !== undefined && !Array.isArray(proof.supportingRequests))) return null;

  const contract = purposeContract(proof.purpose);
  if (!contract || !validPrerequisites(contract, proof.prerequisites, proof.supportingOrdinals.length > 0)) return null;
  const responseByOrdinal = new Map();
  let priorOrdinal = 0;
  for (let index = 0; index < entry.requestOrdinals.length; index++) {
    const ordinal = entry.requestOrdinals[index];
    const response = entry.responses[index];
    if (!Number.isSafeInteger(ordinal) || ordinal <= priorOrdinal || !plainRecord(response) ||
        response.ordinal !== ordinal || !Number.isInteger(response.status) || response.status < 100 || response.status > 599 ||
        responseByOrdinal.has(ordinal)) return null;
    priorOrdinal = ordinal;
    responseByOrdinal.set(ordinal, response);
  }

  const supportingRequests = proof.supportingRequests || [];
  for (const response of supportingRequests) {
    if (!exactKeys(response, ['ordinal', 'status', 'kind', 'target']) || responseByOrdinal.has(response.ordinal) ||
        !Number.isSafeInteger(response.ordinal) || !plainRecord(response.target)) return null;
    responseByOrdinal.set(response.ordinal, response);
  }
  const decisive = responseByOrdinal.get(proof.decisiveOrdinal);
  const decisiveContract = proofExpected(proof.purpose, proof.classification, decisive?.status, proof.providerEvidence);
  if (!decisive || !decisiveContract || !exactRequest(decisive, decisiveContract, expected.projectRef)) return null;

  const supportSet = new Set();
  let previousSupport = 0;
  for (const ordinal of proof.supportingOrdinals) {
    const response = responseByOrdinal.get(ordinal);
    if (!Number.isSafeInteger(ordinal) || ordinal <= previousSupport || ordinal >= proof.decisiveOrdinal ||
        ordinal === proof.decisiveOrdinal || !response || response.kind !== 'read' || response.status < 200 || response.status >= 300 ||
        !exactRequest(response, { method: 'GET', path: '/auth/v1/user', kind: 'read' }, expected.projectRef) ||
        !proof.prerequisites.includes('pre_invalidation_session_valid')) return null;
    previousSupport = ordinal;
    supportSet.add(ordinal);
  }
  if (responseByOrdinal.size !== supportSet.size + 1 ||
      (expected.requireDurableBaseline === true && proof.purpose.startsWith('session_') && supportSet.size === 0)) return null;

  const requests = [...responseByOrdinal.values()].sort((left, right) => left.ordinal - right.ordinal).map(response => ({
    ordinal: response.ordinal,
    status: response.status,
    kind: response.kind,
    method: response.target.method,
    path: response.target.path,
    scope: response.target.scope,
    role: response.ordinal === proof.decisiveOrdinal ? 'decisive' : 'supporting',
    classification: response.ordinal === proof.decisiveOrdinal ? proof.classification : 'pre_invalidation_session_valid'
  }));
  const evidence = {
    version: 1,
    purpose: proof.purpose,
    classification: proof.classification,
    providerEvidence: proof.providerEvidence ?? null,
    decisiveOrdinal: proof.decisiveOrdinal,
    prerequisites: [...new Set(proof.prerequisites)].sort(),
    requests
  };
  const evidenceOrdinals = [...responseByOrdinal.keys()].sort((left, right) => left - right);
  return validateSessionResolutionJournalEvidence(expected.resourceKey, evidenceOrdinals, evidence) ? evidence : null;
}

/** Validate the safe semantic summary persisted in a session_resolution event. */
export function validateSessionResolutionJournalEvidence(resourceKey, ordinals, evidence) {
  if (typeof resourceKey !== 'string' || !Array.isArray(ordinals) || !exactKeys(evidence,
    ['version', 'purpose', 'classification', 'providerEvidence', 'decisiveOrdinal', 'prerequisites', 'requests']) || evidence.version !== 1 ||
      !Array.isArray(evidence.prerequisites) || !Array.isArray(evidence.requests) ||
      ordinals.length === 0 || evidence.requests.length !== ordinals.length) return false;
  const contract = purposeContract(evidence.purpose);
  if (!contract || !validPrerequisites(contract, evidence.prerequisites,
      evidence.requests.some(request => request?.role === 'supporting'))) return false;
  const roles = new Map();
  let previous = 0;
  for (let index = 0; index < evidence.requests.length; index++) {
    const request = evidence.requests[index];
    if (!exactKeys(request, ['ordinal', 'status', 'kind', 'method', 'path', 'scope', 'role', 'classification']) ||
        request.ordinal !== ordinals[index] || !Number.isSafeInteger(request.ordinal) || request.ordinal <= previous ||
        !Number.isInteger(request.status) || request.status < 100 || request.status > 599 ||
        typeof request.kind !== 'string' || typeof request.method !== 'string' || typeof request.path !== 'string' ||
        ![null, 'local'].includes(request.scope) || !['decisive', 'supporting'].includes(request.role) ||
        typeof request.classification !== 'string') return false;
    previous = request.ordinal;
    roles.set(request.ordinal, request);
  }
  const decisive = roles.get(evidence.decisiveOrdinal);
  const decisiveContract = proofExpected(evidence.purpose, evidence.classification, decisive?.status, evidence.providerEvidence);
  if (!decisive || decisive.role !== 'decisive' || decisive.classification !== evidence.classification ||
      decisive.method !== decisiveContract?.method || decisive.path !== decisiveContract?.path || decisive.kind !== decisiveContract?.kind ||
      decisive.scope !== (decisiveContract?.path === '/auth/v1/logout' ? 'local' : null)) return false;
  for (const request of evidence.requests) {
    if (request.ordinal === decisive.ordinal) continue;
    if (request.role !== 'supporting' || request.ordinal >= decisive.ordinal ||
        request.classification !== 'pre_invalidation_session_valid' || !evidence.prerequisites.includes('pre_invalidation_session_valid') ||
        request.method !== 'GET' || request.path !== '/auth/v1/user' || request.kind !== 'read' || request.scope !== null ||
        request.status < 200 || request.status >= 300) return false;
  }
  if (evidence.purpose.startsWith('session_') &&
      !evidence.requests.some(request => request.role === 'supporting' && request.classification === 'pre_invalidation_session_valid')) return false;
  return true;
}


// V1 retention is local runtime attestation. Canonical hashes authenticate no
// provider or JWT signature; they make the retained observation reconstructable.
const resetHeaderFields = ['version', 'projectRef', 'purpose', 'runId', 'baseHead', 'reviewedHead',
  'mergedHead', 'runtimeDigest', 'tree', 'authorizationDigest', 'wire'];
const resetRecordFields = ['version', 'kind', 'ordinal', 'recordedAt', 'details'];
const resetSessionFields = ['userId', 'email', 'sessionId', 'issuer', 'issuedAt', 'expiresAt',
  'amr', 'amrAuthenticated', 'tokenDigest'];
const resetNativeFields = ['method', 'path', 'userId', 'credentialClass', 'tokenDigest',
  'requestFieldNames', 'replacementProvenance', 'status', 'identity', 'providerCode'];
const resetManagementFields = ['scope', 'startedAt', 'receivedAt', 'row', 'result', 'observationDigest'];
const resetScopeFields = ['projectRef', 'purpose', 'runId', 'email', 'userId', 'phase', 'nonce', 'sessionId'];
const resetRowFields = [...resetScopeFields, 'authoritative', 'observedAt', 'users', 'exactUser',
  'foreignUser', 'sessions', 'exactSession', 'otherSession'];
const resetResultFields = ['users', 'exactSession', 'otherSession', 'observedAt'];
const resetIdentityFields = ['userId', 'email'];
const resetUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const resetRunId = /^h4-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const resetSha = /^[a-f0-9]{64}$/;
const resetCommit = /^[a-f0-9]{40}$/;
const resetRecordLimit = 8192;
const resetPacketLimit = 65536;
const resetOrder = [
  'management:before_create', 'session:4', 'native-send:5', 'native-response:5', 'management:before_reset',
  'native-send:6', 'native-response:6', 'native-send:7', 'native-response:7', 'management:after_reset',
  'native-send:8', 'native-response:8', 'management:after_delete'
];
const resetHash = text => createHash('sha256').update(text).digest('hex');
const resetTime = value => Number.isSafeInteger(value) && value > 0;
const resetEmail = userId => 'tio-test-h5-' + userId + '@proof.invalid';

function resetReject() {
  throw new Error('TEMP_AUTH_SESSION_RETENTION_INVALID');
}

function resetArray(value, maximum) {
  if (!Array.isArray(value) || types.isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length > maximum || Object.getOwnPropertySymbols(value).length ||
      Object.getOwnPropertyNames(value).length !== value.length + 1) return false;
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) return false;
  }
  return true;
}

function resetOrdered(record, fields) {
  if (!exactKeys(record, fields)) resetReject();
  return fields.map(field => record[field]);
}

function resetObject(array, fields) {
  if (!resetArray(array, fields.length) || array.length !== fields.length) resetReject();
  return Object.fromEntries(fields.map((field, index) => [field, array[index]]));
}

function resetValidIdentity(identity) {
  return exactKeys(identity, resetIdentityFields) && typeof identity.userId === 'string' &&
    resetUuid.test(identity.userId) && identity.email === resetEmail(identity.userId);
}

export function canonicalSessionResetHeader(header) {
  const values = resetOrdered(header, resetHeaderFields);
  if (header.version !== 1 || header.projectRef !== TEMP_AUTH_PROJECT ||
      header.purpose !== TEMP_AUTH_SESSION_RESET_PURPOSE || typeof header.runId !== 'string' ||
      !resetRunId.test(header.runId) || !['baseHead', 'reviewedHead', 'mergedHead', 'tree'].every(field =>
        typeof header[field] === 'string' && resetCommit.test(header[field])) ||
      !['runtimeDigest', 'authorizationDigest'].every(field => typeof header[field] === 'string' && resetSha.test(header[field])) ||
      !['hosted', 'inert'].includes(header.wire)) resetReject();
  return JSON.stringify(values);
}

export function parseSessionResetHeader(canonical) {
  if (typeof canonical !== 'string' || Buffer.byteLength(canonical) > 2048) resetReject();
  const header = resetObject(parseTempAuthResponseJson(Buffer.from(canonical)), resetHeaderFields);
  if (canonicalSessionResetHeader(header) !== canonical) resetReject();
  return header;
}

function resetSessionValues(record) {
  const details = record.details;
  const values = resetOrdered(details, resetSessionFields);
  if (record.ordinal !== 4 || !resetValidIdentity({ userId: details.userId, email: details.email }) ||
      typeof details.sessionId !== 'string' || !resetUuid.test(details.sessionId) ||
      details.issuer !== TEMP_AUTH_ORIGIN + '/auth/v1' || !resetTime(details.issuedAt) || !resetTime(details.expiresAt) ||
      !Number.isSafeInteger(details.expiresAt * 1000) || details.expiresAt <= details.issuedAt ||
      details.expiresAt - details.issuedAt > 300 || details.amrAuthenticated !== true ||
      typeof details.tokenDigest !== 'string' || !resetSha.test(details.tokenDigest) ||
      !resetArray(details.amr, 8) || details.amr.length === 0 ||
      !(details.issuedAt * 1000 <= record.recordedAt && record.recordedAt < details.expiresAt * 1000)) resetReject();
  values[6] = details.amr.map(entry => {
    const amr = resetOrdered(entry, ['method', 'timestamp']);
    if (entry.method !== 'password' || (entry.timestamp !== null &&
        (!Number.isSafeInteger(entry.timestamp) || entry.timestamp < 0 || entry.timestamp > details.expiresAt))) resetReject();
    return amr;
  });
  return values;
}

function resetNativeValues(record) {
  const details = record.details;
  const values = resetOrdered(details, resetNativeFields);
  const reset = record.ordinal === 6;
  const send = record.kind === 'native-send';
  if (![5, 6, 7, 8].includes(record.ordinal) || typeof details.userId !== 'string' ||
      !resetUuid.test(details.userId) || details.method !== (reset ? 'PUT' : 'GET') ||
      details.path !== (reset ? '/auth/v1/admin/users/' + details.userId : '/auth/v1/user') ||
      details.credentialClass !== (reset ? 'secret' : 'publishable') ||
      (reset ? details.tokenDigest !== null : typeof details.tokenDigest !== 'string' || !resetSha.test(details.tokenDigest))) resetReject();
  if (reset && send) {
    if (!resetArray(details.requestFieldNames, 1) || details.requestFieldNames.length !== 1 ||
        details.requestFieldNames[0] !== 'password' || details.replacementProvenance !== 'run-owned-reset-password') resetReject();
  } else if (details.requestFieldNames !== null || details.replacementProvenance !== null) resetReject();
  if (send) {
    if (details.status !== null || details.identity !== null || details.providerCode !== null) resetReject();
  } else if ([5, 6].includes(record.ordinal)) {
    if (details.status !== 200 || !resetValidIdentity(details.identity) ||
        details.identity.userId !== details.userId || details.providerCode !== null) resetReject();
    values[8] = resetIdentityFields.map(field => details.identity[field]);
  } else if (details.status !== 403 || details.identity !== null || details.providerCode !== 'session_not_found') resetReject();
  return values;
}

function resetManagementValues(record) {
  const details = record.details;
  const values = resetOrdered(details, resetManagementFields);
  values[0] = resetOrdered(details.scope, resetScopeFields);
  values[3] = resetOrdered(details.row, resetRowFields);
  values[4] = resetOrdered(details.result, resetResultFields);
  if (!Object.hasOwn(TEMP_AUTH_RESET_OBSERVATIONS, details.scope.phase) ||
      record.ordinal !== TEMP_AUTH_RESET_OBSERVATIONS[details.scope.phase] ||
      !resetTime(details.startedAt) || !resetTime(details.receivedAt) ||
      details.receivedAt < details.startedAt || details.receivedAt > record.recordedAt ||
      details.receivedAt - details.startedAt > 10_000 || typeof details.observationDigest !== 'string' ||
      !resetSha.test(details.observationDigest)) resetReject();
  prepareTempAuthResetIdentityQuery(details.scope);
  const classified = classifyTempAuthResetIdentity(Buffer.from(JSON.stringify([details.row])),
    details.scope, details.startedAt, details.receivedAt);
  if (JSON.stringify(resetResultFields.map(field => classified[field])) !== JSON.stringify(values[4])) resetReject();
  // Rebuild the original insertion order, which is part of the historical digest.
  const scope = Object.fromEntries(resetScopeFields.map(field => [field, details.scope[field]]));
  const result = Object.fromEntries(resetResultFields.map(field => [field, details.result[field]]));
  if (resetHash(JSON.stringify([scope, details.startedAt, result])) !== details.observationDigest) resetReject();
  return values;
}

export function canonicalSessionResetRecord(record) {
  resetOrdered(record, resetRecordFields);
  if (record.version !== 1 || !resetTime(record.recordedAt) || !Number.isSafeInteger(record.ordinal) ||
      !['session', 'native-send', 'native-response', 'management'].includes(record.kind)) resetReject();
  const details = record.kind === 'session' ? resetSessionValues(record) :
    record.kind === 'management' ? resetManagementValues(record) : resetNativeValues(record);
  const canonical = JSON.stringify([1, record.kind, record.ordinal, record.recordedAt, details]);
  if (Buffer.byteLength(canonical) > resetRecordLimit) resetReject();
  return canonical;
}

export function parseSessionResetRecord(canonical) {
  if (typeof canonical !== 'string' || Buffer.byteLength(canonical) > resetRecordLimit) resetReject();
  const record = resetObject(parseTempAuthResponseJson(Buffer.from(canonical)), resetRecordFields);
  if (record.kind === 'session') {
    record.details = resetObject(record.details, resetSessionFields);
    if (!resetArray(record.details.amr, 8)) resetReject();
    record.details.amr = record.details.amr.map(entry => resetObject(entry, ['method', 'timestamp']));
  } else if (record.kind === 'management') {
    record.details = resetObject(record.details, resetManagementFields);
    record.details.scope = resetObject(record.details.scope, resetScopeFields);
    record.details.row = resetObject(record.details.row, resetRowFields);
    record.details.result = resetObject(record.details.result, resetResultFields);
  } else {
    record.details = resetObject(record.details, resetNativeFields);
    if (record.details.identity !== null) record.details.identity = resetObject(record.details.identity, resetIdentityFields);
  }
  if (canonicalSessionResetRecord(record) !== canonical) resetReject();
  return record;
}

export function sessionResetEvidenceDigest(header, record) {
  return resetHash('SESSION_RESET_RETENTION_V1\n' + canonicalSessionResetHeader(header) + '\n' +
    canonicalSessionResetRecord(record));
}

function resetEvidenceKey(record) {
  return record.kind + ':' + (record.kind === 'management' ? record.details.scope.phase : record.ordinal);
}

function resetRequireJournal(journal, header) {
  if (!plainRecord(journal) || journal.runId !== header.runId || !plainRecord(journal.liveAdmission) ||
      journal.liveAdmission.authorizationDigest !== header.authorizationDigest || journal.liveAdmission.wire !== header.wire ||
      typeof journal.liveAdmission.operator !== 'string' || !/^[A-Za-z0-9_.-]{1,80}$/.test(journal.liveAdmission.operator) ||
      !resetArray(journal.attempts, 10) || journal.attempts.length !== 10 ||
      !resetArray(journal.sessionResetEvidence, 4) || journal.sessionResetEvidence.length !== 4 ||
      !resetArray(journal.sessionResetRejections, 2) || journal.sessionResetRejections.length !== 2 ||
      !resetArray(journal.seeds, 1) || journal.seeds.length !== 1 ||
      !plainRecord(journal.residual) || journal.residual.storage !== 0 || journal.residual.other !== 0 ||
      journal.residual.volatileInventory !== false) resetReject();
  for (const [index, attempt] of journal.attempts.entries()) {
    if (!plainRecord(attempt) || attempt.ordinal !== index + 1 || !resetTime(attempt.reservedAt) ||
        !resetTime(attempt.dispatchedAt) || attempt.dispatchedAt < attempt.reservedAt ||
        !['success', 'failed'].includes(attempt.outcome)) resetReject();
  }
}

/** Reconstruct V1 consistency from retained bytes and original journal only. */
export function validateSessionResetEvidencePacket(options) {
  if (!exactKeys(options, ['header', 'records', 'journal'])) resetReject();
  const { header, records, journal } = options;
  const canonicalHeader = canonicalSessionResetHeader(header);
  if (!resetArray(records, 13) || records.length !== 13) resetReject();
  const canonicalRecords = records.map(canonicalSessionResetRecord);
  if (Buffer.byteLength(canonicalHeader) + canonicalRecords.reduce((size, item) => size + Buffer.byteLength(item), 0) > resetPacketLimit) resetReject();
  resetRequireJournal(journal, header);
  for (const [index, record] of records.entries()) {
    if (resetEvidenceKey(record) !== resetOrder[index] ||
        (index && record.recordedAt < records[index - 1].recordedAt)) resetReject();
  }
  const session = records[1].details;
  const seedKey = resetHash('auth:user:' + session.userId);
  const sessionKey = resetHash('auth:session:' + session.sessionId);
  const seed = journal.seeds[0];
  if (!plainRecord(seed) || seed.userId !== session.userId || seed.cleaned !== true || seed.verified !== true) resetReject();
  const expectedKinds = ['read', 'seed_create', 'read', 'auth_effect', 'read', 'auth_effect', 'read', 'read', 'auth_delete', 'read'];
  const expectedStatuses = [404, 200, 200, 200, 200, 200, 403, 403, 200, 404];
  for (const [index, attempt] of journal.attempts.entries()) {
    const lifecycleStatus = index === 1 ? [200, 201].includes(attempt.httpStatus) :
      index === 8 ? Number.isInteger(attempt.httpStatus) && attempt.httpStatus >= 200 && attempt.httpStatus < 300 :
      attempt.httpStatus === expectedStatuses[index];
    if (attempt.kind !== expectedKinds[index] || !lifecycleStatus ||
        ([1, 8].includes(index) && attempt.outcome !== 'success') ||
        (index > 0 && attempt.dispatchedAt < journal.attempts[index - 1].dispatchedAt)) resetReject();
  }
  if (journal.attempts[1].resourceKey !== seedKey || journal.attempts[8].resourceKey !== seedKey) resetReject();
  const nonceSet = new Set();
  for (const record of records) {
    const details = record.details;
    if (record.kind === 'management') {
      const scope = details.scope;
      if (scope.projectRef !== header.projectRef || scope.purpose !== header.purpose || scope.runId !== header.runId ||
          scope.userId !== session.userId || scope.email !== session.email ||
          scope.sessionId !== (scope.phase === 'before_create' ? null : session.sessionId) || nonceSet.has(scope.nonce)) resetReject();
      nonceSet.add(scope.nonce);
      if (!journal.sessionResetEvidence.every(plainRecord)) resetReject();
      const entry = journal.sessionResetEvidence.find(item => item.phase === scope.phase);
      if (!entry || entry.outcome !== 'matched' || entry.seedKey !== seedKey ||
          entry.sessionKey !== (scope.phase === 'before_create' ? null : sessionKey) ||
          entry.digest !== details.observationDigest || entry.startedAt !== details.startedAt ||
          entry.completedAt < details.receivedAt || entry.completedAt < record.recordedAt) resetReject();
    } else if (record.kind !== 'session') {
      if (details.userId !== session.userId ||
          (details.identity !== null && details.identity.email !== session.email) ||
          (record.ordinal !== 6 && (details.tokenDigest !== session.tokenDigest ||
            record.recordedAt < session.issuedAt * 1000 || record.recordedAt >= session.expiresAt * 1000))) resetReject();
      if (record.recordedAt < journal.attempts[record.ordinal - 1].dispatchedAt) resetReject();
    }
  }
  const deletion = journal.attempts[8];
  for (const ordinal of [7, 8]) {
    if (!journal.sessionResetRejections.every(plainRecord)) resetReject();
    const proof = journal.sessionResetRejections.find(item => item.ordinal === ordinal);
    const response = records.find(item => item.kind === 'native-response' && item.ordinal === ordinal);
    if (!proof || proof.status !== 403 || proof.providerCode !== 'session_not_found' ||
        !resetTime(proof.at) || proof.at < response.recordedAt || proof.at > deletion.reservedAt ||
        proof.at < session.issuedAt * 1000 || proof.at >= session.expiresAt * 1000) resetReject();
  }
  if (records[1].recordedAt < journal.attempts[3].dispatchedAt ||
      records[0].details.receivedAt > journal.attempts[0].reservedAt ||
      records[4].details.receivedAt > journal.attempts[5].reservedAt ||
      records[9].details.receivedAt > journal.attempts[7].reservedAt ||
      records[12].details.startedAt < journal.attempts[9].dispatchedAt) resetReject();
  return Object.freeze({ version: 1, runId: header.runId, records: 13, authority: 'runtime-attested',
    wire: header.wire, complete: true, packetDigest: resetHash(JSON.stringify([canonicalHeader, canonicalRecords])) });
}
