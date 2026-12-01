import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, openSync, closeSync, realpathSync, readFileSync, mkdtempSync, chmodSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { types } from 'node:util';
import { assertRecoveryStorageObservation } from './conditional-storage-fixture.mjs';
import { validateSessionResolutionJournalEvidence, canonicalSessionResetHeader, parseSessionResetHeader,
  canonicalSessionResetRecord, parseSessionResetRecord, sessionResetEvidenceDigest,
  validateSessionResetEvidencePacket } from './session-revocation-evidence.mjs';
import { TEMP_AUTH_RESET_OBSERVATIONS } from './temp-auth-pilot-contract.mjs';
import { consumeLiveCleanupResolution, validateLiveAuthDeletion } from './hosted-probe-runner.mjs';

export const RECOVERY_PROJECT = 'wvdabiwbaavfggcmpizd';
export const REQUEST_LIMIT = 25;
export const REQUEST_INTERVAL_MS = 1000;
const VERSION = 1;
const MAX_EVENTS = 512;
// All replay-admitted scalar strings are bounded ASCII. Non-resolution
// events fit 256 bytes; total resolution keys <= event count, ordinals <=25.
// 512*256 + 512*67 + 25*4 + envelope < 256 KiB, including legacy V1 events.
const MAX_PAYLOAD_BYTES = 256 * 1024;
const SCHEMA = 'CREATE TABLE journal (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL, digest TEXT NOT NULL) STRICT';
const require = createRequire(import.meta.url);
const active = new Map();
const handles = new WeakMap();
const protectedSeeds = new Map();
const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const runPattern = /^h4-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const kinds = ['read', 'storage_absence_read', 'storage_upload', 'storage_delete', 'auth_effect', 'auth_delete', 'seed_create', 'other_effect', 'recovery_lookup', 'recovery_delete'];
const categories = ['probe', 'auxiliary', 'cleanup'];
const outcomes = ['success', 'failed', 'cancelled_after_dispatch'];
const modes = ['standard', 'recorded_zero_wait'];
const storageKinds = ['storage_upload', 'storage_delete', 'recovery_delete'];
const inventoryKinds = ['auth', 'storage', 'other'];

function fail(code) {
  return Object.assign(new Error(code), { code });
}

export function recoveryOptions(raw, fields) {
  if (!raw || typeof raw !== 'object' || types.isProxy(raw) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(raw)) || Object.getOwnPropertySymbols(raw).length) {
    throw fail('INVALID_RECOVERY_OPTIONS');
  }
  const options = Object.create(null);
  for (const key of Object.getOwnPropertyNames(raw)) {
    const descriptor = Object.getOwnPropertyDescriptor(raw, key);
    if (!fields.includes(key) || !Object.hasOwn(descriptor, 'value')) throw fail('INVALID_RECOVERY_OPTIONS');
    options[key] = descriptor.value;
  }
  return options;
}

function stat(path) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function validateRegularFile(path, file, { optional = false, empty = false } = {}) {
  if (!file && optional) return;
  if (!file?.isFile() || file.isSymbolicLink() || file.nlink !== 1 || (!empty && file.size === 0) ||
      file.size > 1024 * 1024 || realpathSync.native(path) !== path) throw fail('UNSAFE_RECOVERY_JOURNAL_FILE');
}

function directoryPath(directory) {
  if (!['win32', 'linux'].includes(process.platform) || typeof directory !== 'string' || !isAbsolute(directory) ||
      directory !== resolve(directory) || (process.platform === 'win32' && !/^[A-Z]:\\/i.test(directory))) {
    throw fail('UNSAFE_RECOVERY_DIRECTORY');
  }
  const canonical = realpathSync.native(directory);
  if (canonical !== directory) throw fail('UNSAFE_RECOVERY_DIRECTORY');
  const fromProject = relative(resolve(projectRoot), canonical);
  if (!fromProject || (!isAbsolute(fromProject) && fromProject !== '..' && !fromProject.startsWith('..' + sep))) {
    throw fail('RECOVERY_DIRECTORY_INSIDE_CHECKOUT');
  }
  for (let path = canonical; ; path = dirname(path)) {
    const entry = stat(path);
    if (!entry?.isDirectory() || entry.isSymbolicLink() || existsSync(join(path, '.git'))) throw fail('UNSAFE_RECOVERY_DIRECTORY');
    if (dirname(path) === path) break;
  }
  const owner = stat(canonical);
  if (process.platform === 'linux' && (owner.uid !== process.getuid() || (owner.mode & 0o077) !== 0)) {
    throw fail('RECOVERY_DIRECTORY_NOT_PRIVATE');
  }
  return canonical;
}

function verifyFiles(path, creating) {
  validateRegularFile(path, stat(path), { empty: creating });
  const rollback = path + '-journal';
  validateRegularFile(rollback, stat(rollback), { optional: true, empty: true });
  if (stat(path + '-wal') || stat(path + '-shm')) throw fail('UNEXPECTED_RECOVERY_SIDECAR');
}

function digest(payload) {
  return createHash('sha256').update(payload).digest('hex');
}

function validTime(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function validIdentity(first, second) {
  return typeof first === 'string' && uuid.test(first) && typeof second === 'string' && uuid.test(second);
}

function pendingStorage(state) {
  return state.attempts.filter(a => a.dispatchedAt !== null && storageKinds.includes(a.kind) &&
    a.ordinal > state.absentThrough && !state.storageResolvedAttempts.has(a.ordinal));
}

function hasStorageObligation(state) {
  return pendingStorage(state).length > 0 || state.inventoryKinds.has('storage') || [...state.obligations.values()].includes('storage');
}

function residuals(state) {
  const effects = state.attempts.filter(a => !state.resolvedAttempts.has(a.ordinal) && a.dispatchedAt !== null && ['auth_effect', 'auth_delete', 'seed_create', 'other_effect'].includes(a.kind));
  return {
    storage: pendingStorage(state),
    other: effects,
    volatileInventory: state.inventoryKinds.size > 0 || state.obligations.size > 0
  };
}

// Replaying the closed set of events validates on-disk transitions before any
// budget or provider capability can use them. Sequence is the array index.
function seedDeletionReplayAllowed(state, key, operation) {
  const seed = state.seeds.get(key);
  return Boolean(seed?.verified && !seed.cleaned && seed.operation === operation &&
    (!state.retentionHeader || state.retentionRecords.length === 12) && !state.inventoryKinds.has('auth') &&
    ![...state.obligations].some(([other, kind]) => kind === 'auth' && other !== key) &&
    !state.attempts.some(a => a.dispatchedAt !== null && !state.resolvedAttempts.has(a.ordinal) &&
      ['seed_create', 'auth_effect', 'auth_delete'].includes(a.kind) &&
      (a.resourceKey !== key || a.outcome !== 'success')));
}

function replay(events, mode, runId) {
  const state = { attempts: [], absentThrough: 0, lastVerifiedAbsenceOrdinal: 0, ownership: null, terminal: false,
    inventoryKinds: new Set(), obligations: new Map(), reservations: new Map(), resolvedAttempts: new Set(),
    storageResolvedAttempts: new Set(), seeds: new Map(), recovery: false, liveAdmission: null,
    bypassEvidence: new Map(), sessionResetEvidence: new Map(), sessionResetRejections: new Map(),
    retentionHeader: null, retentionRecords: [] };
  const invalid = () => { throw fail('INVALID_RECOVERY_TRANSITION'); };
  if (!Array.isArray(events) || events.length > MAX_EVENTS) invalid();
  for (const event of events) {
    if (!Array.isArray(event) || state.terminal) invalid();
    const [type, ordinal, first, second, third] = event;
    const attempt = Number.isSafeInteger(ordinal) ? state.attempts[ordinal - 1] : undefined;
    switch (type) {
      case 'live_admission':
        if (event !== events[0] || event.length !== 4 || mode !== 'standard' ||
            typeof ordinal !== 'string' || !/^[A-Za-z0-9_.-]{1,80}$/.test(ordinal) ||
            !['hosted', 'inert'].includes(first) || typeof second !== 'string' || !/^[a-f0-9]{64}$/.test(second)) invalid();
        state.liveAdmission = { operator: ordinal, wire: first, authorizationDigest: second };
        break;
      case 'retention_start': {
        if (event.length !== 2 || state.retentionHeader || !state.liveAdmission || events.indexOf(event) !== 1 || state.attempts.length) invalid();
        const header = parseSessionResetHeader(ordinal);
        if (header.runId !== runId || header.authorizationDigest !== state.liveAdmission.authorizationDigest ||
            header.wire !== state.liveAdmission.wire) invalid();
        state.retentionHeader = header;
        break;
      }
      case 'session_retention': {
        if (event.length !== 4 || !state.retentionHeader || state.recovery || ordinal !== state.retentionRecords.length + 1) invalid();
        const record = parseSessionResetRecord(first);
        const order = ['management:before_create', 'session:4', 'native-send:5', 'native-response:5',
          'management:before_reset', 'native-send:6', 'native-response:6', 'native-send:7', 'native-response:7',
          'management:after_reset', 'native-send:8', 'native-response:8', 'management:after_delete'];
        const key = record.kind === 'management' ? 'management:' + record.details.scope.phase : record.kind + ':' + record.ordinal;
        if (key !== order[ordinal - 1] || record.ordinal !== state.attempts.length ||
            second !== sessionResetEvidenceDigest(state.retentionHeader, record) ||
            (state.retentionRecords.length && record.recordedAt < state.retentionRecords.at(-1).recordedAt)) invalid();
        state.retentionRecords.push(record);
        break;
      }
      case 'recovery':
        if (event.length !== 1 || state.recovery) invalid();
        state.recovery = true;
        break;
      case 'bypass_evidence': {
        const phase = ordinal;
        const previous = state.bypassEvidence.get(phase);
        const auth = state.attempts[0];
        const observed = second === 'identity_absent' || second === 'identity_present';
        if (event.length !== (observed ? 7 : 4) || state.recovery || !state.liveAdmission ||
            !validTime(first) || !['pending', 'identity_absent', 'identity_present', 'unproven'].includes(second) ||
            (observed && (![0, 1, 2].includes(third) || typeof event[5] !== 'boolean' ||
              typeof event[6] !== 'boolean' || (event[5] && third === 0) ||
              (second === 'identity_absent') !== (third === 0 && !event[5] && !event[6]))) ||
            (phase === 'before' ? state.attempts.length !== 0 :
              phase !== 'after' || state.bypassEvidence.get('before')?.outcome !== 'identity_absent' ||
              state.attempts.length !== 1 || auth?.kind !== 'auth_effect' ||
              auth.dispatchedAt === null || auth.outcome === 'pending' || first < auth.dispatchedAt) ||
            (previous ? previous.outcome !== 'pending' || second === 'pending' || first < previous.startedAt :
              second !== 'pending')) invalid();
        state.bypassEvidence.set(phase, {
          startedAt: previous?.startedAt ?? first, completedAt: second === 'pending' ? null : first, outcome: second,
          ...(observed ? { matchedUsersAtMostTwo: third, foreignUser: event[5], hasSessions: event[6] } : {})
        });
        break;
      }
      case 'session_reset_evidence': {
        const phase = ordinal;
        const observationOrdinal = TEMP_AUTH_RESET_OBSERVATIONS[phase];
        const previous = state.sessionResetEvidence.get(phase);
        const phases = Object.keys(TEMP_AUTH_RESET_OBSERVATIONS);
        const phaseIndex = phases.indexOf(phase);
        const auth = state.attempts[observationOrdinal - 1];
        const [seedKey, sessionKey, digest] = event.slice(4);
        const prior = state.sessionResetEvidence.get(phases[phaseIndex - 1]);
        if (event.length !== 7 || state.recovery || !state.liveAdmission || state.bypassEvidence.size ||
            phaseIndex < 0 || !validTime(first) || !['pending', 'matched', 'unproven'].includes(second) ||
            state.attempts.length !== observationOrdinal || !state.seeds.has(seedKey) ||
            (phaseIndex > 0 && (prior?.outcome !== 'matched' || prior.seedKey !== seedKey ||
              (phaseIndex > 1 && prior.sessionKey !== sessionKey) ||
              auth?.kind !== 'read' || auth.dispatchedAt == null || first < auth.dispatchedAt)) ||
            (phaseIndex === 0 ? sessionKey !== null : !/^[a-f0-9]{64}$/.test(sessionKey)) ||
            (second === 'matched' ? !/^[a-f0-9]{64}$/.test(digest) : digest !== null) ||
            (previous ? previous.outcome !== 'pending' || second === 'pending' || first < previous.startedAt ||
              previous.seedKey !== seedKey || previous.sessionKey !== sessionKey : second !== 'pending')) invalid();
        state.sessionResetEvidence.set(phase, { startedAt: previous?.startedAt ?? first,
          completedAt: second === 'pending' ? null : first, outcome: second, seedKey, sessionKey, digest });
        break;
      }
      case 'session_reset_rejection': {
        const observed = state.sessionResetEvidence.get('after_reset');
        if (event.length !== 5 || state.recovery || ![7, 8].includes(ordinal) ||
            state.sessionResetRejections.size !== ordinal - 7 || ordinal !== state.attempts.length ||
            attempt?.kind !== 'read' || attempt.resourceKey !== third || attempt.dispatchedAt == null ||
            !validTime(first) || first < attempt.dispatchedAt || first < observed?.completedAt ||
            second !== 403 || observed?.outcome !== 'matched' || observed.sessionKey !== third ||
            state.attempts[5]?.httpStatus !== 200) invalid();
        state.sessionResetRejections.set(ordinal, { at: first, status: second, providerCode: 'session_not_found' });
        break;
      }
      case 'reserve':
        if (![5, 6, 7].includes(event.length) ||
            (event.length >= 6 && (typeof event[5] !== 'string' || !/^[a-f0-9]{64}$/.test(event[5]))) ||
            (event.length === 7 && (!['storage_upload', 'seed_create', 'auth_delete'].includes(second) || typeof event[6] !== 'string' || !/^[a-f0-9]{64}$/.test(event[6]))) ||
            ordinal !== state.attempts.length + 1 || ordinal > REQUEST_LIMIT ||
            !categories.includes(first) || !kinds.includes(second) || !validTime(third) ||
            (state.recovery !== second.startsWith('recovery_')) ||
            (second.startsWith('recovery_') && first !== 'cleanup') ||
            (second === 'recovery_delete' && state.ownership?.lookupOrdinal !== ordinal - 1) ||
            (second === 'auth_delete' && hasStorageObligation(state))) invalid();
        if (second === 'auth_delete' && state.seeds.size) {
          if (event.length < 6) invalid();
          const seed = state.seeds.get(event[5]);
          if (seed ? !seedDeletionReplayAllowed(state, event[5], event[6]) : event.length === 7) invalid();
        } else if (second === 'auth_delete' && event.length === 7) invalid();
        if (mode === 'standard' && state.attempts.length &&
            third - (state.attempts.at(-1).dispatchedAt ?? state.attempts.at(-1).reservedAt) < REQUEST_INTERVAL_MS) invalid();
        if (second === 'seed_create') {
          const seed = state.seeds.get(event[5]);
          if (event.length !== 7 || !seed || seed.operation !== event[6] || seed.ordinal !== null) invalid();
          seed.ordinal = ordinal;
        }
        state.attempts.push({
          ordinal, category: first, kind: second, reservedAt: third,
          dispatchedAt: null, outcome: 'pending', objectId: null, ownerId: null,
          ...(event.length >= 6 ? { resourceKey: event[5] } : {}),
          ...(event.length === 7 ? { operationHash: event[6] } : {})
        });
        break;
      case 'dispatch':
        if (event.length !== 3 || !attempt || ordinal !== state.attempts.length ||
            attempt.dispatchedAt !== null || !validTime(first) || first < attempt.reservedAt ||
            (state.recovery !== attempt.kind.startsWith('recovery_')) ||
            (attempt.kind === 'auth_delete' && hasStorageObligation(state))) invalid();
        if (attempt.kind === 'auth_delete' && state.seeds.has(attempt.resourceKey) &&
            !seedDeletionReplayAllowed(state, attempt.resourceKey, attempt.operationHash)) invalid();
        attempt.dispatchedAt = first;
        break;
      case 'outcome':
        if (![5, 6].includes(event.length) || !attempt || attempt.dispatchedAt === null || attempt.outcome !== 'pending' ||
            !outcomes.includes(first) || (state.recovery !== attempt.kind.startsWith('recovery_'))) invalid();
        attempt.outcome = first;
        if (event.length === 5) {
          if ((second !== null || third !== null) &&
              (attempt.kind !== 'storage_upload' || first !== 'success' || !validIdentity(second, third))) invalid();
          attempt.objectId = second;
          attempt.ownerId = third;
        } else {
          const httpStatus = event[3];
          const objectId = event[4];
          const ownerId = event[5];
          if ((httpStatus !== null && (!Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599)) ||
              ((objectId !== null || ownerId !== null) &&
                (attempt.kind !== 'storage_upload' || first !== 'success' || !validIdentity(objectId, ownerId)))) invalid();
          attempt.httpStatus = httpStatus;
          attempt.objectId = objectId;
          attempt.ownerId = ownerId;
        }
        break;
      case 'ownership':
        if (event.length !== 5 || !state.recovery || !attempt || attempt.kind !== 'storage_upload' ||
            attempt.dispatchedAt === null || ordinal <= state.absentThrough || first !== state.attempts.length ||
            state.attempts.at(-1).kind !== 'recovery_lookup' || state.attempts.at(-1).outcome !== 'success' ||
            !validIdentity(second, third) ||
            (attempt.objectId && (attempt.objectId !== second || attempt.ownerId !== third)) ||
            (state.ownership?.attemptOrdinal === ordinal &&
              (state.ownership.lookupOrdinal === first || state.ownership.objectId !== second || state.ownership.ownerId !== third))) invalid();
        state.ownership = { attemptOrdinal: ordinal, lookupOrdinal: first, objectId: second, ownerId: third };
        break;
      case 'volatile':
        if (![2, 3].includes(event.length) || !inventoryKinds.includes(ordinal) || state.recovery) invalid();
        if (event.length === 2) {
          if (state.inventoryKinds.has(ordinal)) invalid();
          state.inventoryKinds.add(ordinal);
        } else {
          if (typeof first !== 'string' || !/^[a-f0-9]{64}$/.test(first) || state.obligations.has(first)) invalid();
          state.obligations.set(first, ordinal);
        }
        break;
      case 'storage_reservation':
        if (event.length !== 3 || state.recovery || typeof ordinal !== 'string' || !/^[a-f0-9]{64}$/.test(ordinal) ||
            typeof first !== 'string' || !/^[a-f0-9]{64}$/.test(first) || state.obligations.has(ordinal) || state.reservations.has(ordinal)) invalid();
        state.obligations.set(ordinal, 'storage');
        state.reservations.set(ordinal, first);
        break;
      case 'noncreation':
        if (event.length !== 3 || state.recovery || !state.obligations.has(ordinal) || state.reservations.get(ordinal) !== first) invalid();
        state.obligations.delete(ordinal);
        state.reservations.delete(ordinal);
        break;
      case 'reservation_absence':
        if (event.length !== 3 || !state.recovery || ordinal !== state.attempts.length ||
            attempt?.kind !== 'recovery_lookup' || attempt.outcome !== 'success' || !state.reservations.has(first) ||
            !state.obligations.has(first)) invalid();
        state.obligations.delete(first);
        state.reservations.delete(first);
        break;
      case 'session_resolution': {
        if (event.length !== 5 || state.recovery || ordinal !== state.attempts.length || state.obligations.get(first) !== 'auth' ||
            !Array.isArray(second) || second.length === 0) invalid();
        if (!validateSessionResolutionJournalEvidence(first, second, third)) invalid();
        let previous = 0;
        for (const index of second) {
          const effect = state.attempts[index - 1];
          if (!Number.isSafeInteger(index) || index <= previous || !effect || effect.dispatchedAt === null ||
              !['success', 'failed'].includes(effect.outcome) || state.resolvedAttempts.has(index) || effect.resourceKey !== first ||
              !['read', 'auth_effect', 'other_effect'].includes(effect.kind)) invalid();
          previous = index;
          state.resolvedAttempts.add(index);
        }
        for (const request of third.requests) {
          const effect = state.attempts[request.ordinal - 1];
          if (!second.includes(request.ordinal) || !effect || effect.resourceKey !== first || effect.kind !== request.kind ||
              effect.httpStatus !== request.status ||
              (request.role === 'supporting' && (effect.kind !== 'read' || effect.outcome !== 'success' || request.status !== 200)) ||
              (request.role === 'decisive' && effect.outcome === 'cancelled_after_dispatch')) invalid();
        }
        state.obligations.delete(first);
        break;
      }
      case 'seed_intent': {
        if (event.length !== 4 || state.recovery || typeof ordinal !== 'string' || !/^[a-f0-9]{64}$/.test(ordinal) ||
            typeof first !== 'string' || !/^[a-f0-9]{64}$/.test(first) || typeof second !== 'string' || !uuid.test(second) ||
            ordinal !== digest('auth:user:' + second) || state.obligations.has(ordinal) || state.seeds.size !== 0) invalid();
        state.obligations.set(ordinal, 'auth');
        state.seeds.set(ordinal, { userId: second, operation: first, ordinal: null, verified: false, cleaned: false });
        break;
      }
      case 'seed_verified': {
        const seed = state.seeds.get(first);
        const creation = seed && state.attempts[seed.ordinal - 1];
        if (event.length !== 5 || state.recovery || ordinal !== state.attempts.length || !seed || seed.verified ||
            seed.operation !== second || !creation || creation.kind !== 'seed_create' || creation.resourceKey !== first ||
            creation.operationHash !== second || creation.outcome !== 'success' || ![200, 201].includes(creation.httpStatus) ||
            !Array.isArray(third) || third.length !== 3 || third[1] !== seed.ordinal || third[2] !== ordinal) invalid();
        const before = state.attempts[third[0] - 1];
        const after = state.attempts[third[2] - 1];
        if (!before || before.ordinal >= seed.ordinal || before.kind !== 'read' || before.resourceKey !== first || before.httpStatus !== 404 || before.outcome !== 'failed' ||
            !after || after.ordinal <= seed.ordinal || after.kind !== 'read' || after.resourceKey !== first || after.httpStatus !== 200 || after.outcome !== 'success') invalid();
        seed.verified = true;
        break;
      }
      case 'auth_absence_resolution': {
        if (event.length !== 6 || state.recovery || ordinal !== state.attempts.length || state.seeds.size === 0 ||
            state.seeds.has(first) || state.obligations.get(first) !== 'auth' || !Array.isArray(second)) invalid();
        const scoped = state.attempts.filter(a => a.resourceKey === first && a.dispatchedAt !== null && !state.resolvedAttempts.has(a.ordinal));
        if (second.length !== scoped.length || second.some((index, pos) => index !== scoped[pos].ordinal) || scoped.length < 2) invalid();
        if (scoped.some(a => !['read', 'auth_effect', 'auth_delete'].includes(a.kind) ||
            !['success', 'failed'].includes(a.outcome) || (a.kind !== 'read' && a.outcome !== 'success'))) invalid();
        const deletion = scoped.at(-2);
        const absence = scoped.at(-1);
        if (deletion.ordinal !== third || absence.ordinal !== event[5] || absence.ordinal !== ordinal ||
            deletion.kind !== 'auth_delete' || deletion.outcome !== 'success' || deletion.httpStatus < 200 || deletion.httpStatus >= 300 ||
            absence.kind !== 'read' || absence.httpStatus !== 404 || absence.outcome !== 'failed' || hasStorageObligation(state)) invalid();
        for (const index of second) state.resolvedAttempts.add(index);
        state.obligations.delete(first);
        break;
      }
      case 'seed_absence': {
        const seed = state.seeds.get(first);
        if (event.length !== 5 || state.recovery || ordinal !== state.attempts.length || !seed?.verified || seed.cleaned || seed.operation !== second ||
            !Array.isArray(third) || third.length < 3 || third.at(-1) !== ordinal) invalid();
        const scoped = state.attempts.filter(a => a.resourceKey === first && a.dispatchedAt !== null && !state.resolvedAttempts.has(a.ordinal));
        if (third.length !== scoped.length || third.some((index, pos) => index !== scoped[pos].ordinal)) invalid();
        for (const effect of scoped) {
          if (!['seed_create', 'auth_effect', 'auth_delete', 'read'].includes(effect.kind) ||
              !['success', 'failed'].includes(effect.outcome) ||
              (effect.kind !== 'read' && effect.outcome !== 'success')) invalid();
        }
        const absent = scoped.at(-1);
        const deletion = scoped.at(-2);
        if (absent.kind !== 'read' || absent.httpStatus !== 404 || absent.outcome !== 'failed' ||
            deletion.kind !== 'auth_delete' || deletion.outcome !== 'success' || deletion.httpStatus < 200 || deletion.httpStatus >= 300 ||
            hasStorageObligation(state) || state.inventoryKinds.has('auth') ||
            [...state.obligations].some(([key, kind]) => kind === 'auth' && key !== first)) invalid();
        for (const index of third) state.resolvedAttempts.add(index);
        state.obligations.delete(first);
        seed.cleaned = true;
        break;
      }
      case 'resolution': {
        if (event.length !== 4 || state.recovery || ordinal !== state.attempts.length ||
            !Array.isArray(first) || !Array.isArray(second) || first.length + second.length === 0) invalid();
        if (state.bypassEvidence.size && (ordinal !== 1 || first.length !== 1 || second.length !== 1 ||
            first[0] !== attempt?.resourceKey || second[0] !== 1 || attempt?.httpStatus !== 422 ||
            state.bypassEvidence.get('after')?.outcome !== 'identity_absent')) invalid();
        if (first.some(key => state.seeds.has(key))) invalid();
        if (first.some(key => state.obligations.get(key) === 'storage')) {
          const absence = state.attempts[ordinal - 1];
          if (state.absentThrough !== ordinal || absence?.kind !== 'storage_absence_read' ||
              !['success', 'failed'].includes(absence.outcome)) invalid();
        }
        const seen = new Set();
        for (const key of first) {
          if (typeof key !== 'string' || !state.obligations.has(key) || seen.has(key) ||
              !second.some(index => state.attempts[index - 1]?.resourceKey === key)) invalid();
          if (state.obligations.get(key) === 'storage' &&
              !second.some(index => state.attempts[index - 1]?.resourceKey === key &&
                state.attempts[index - 1]?.kind === 'storage_delete' && state.attempts[index - 1]?.outcome === 'success')) invalid();
          seen.add(key);
          state.obligations.delete(key);
          state.reservations.delete(key);
        }
        let previous = 0;
        for (const index of second) {
          const effect = state.attempts[index - 1];
          if (!Number.isSafeInteger(index) || index <= previous || !effect || effect.dispatchedAt === null ||
              effect.outcome !== 'success' || state.resolvedAttempts.has(index) ||
              !first.includes(effect.resourceKey) ||
              !['auth_effect', 'auth_delete', 'other_effect', 'storage_delete', 'storage_absence_read', 'read'].includes(effect.kind)) invalid();
          previous = index;
          state.resolvedAttempts.add(index);
        }
        break;
      }
      case 'storage_absence_resolution': {
        if (event.length !== 15 || state.recovery || ordinal !== state.attempts.length ||
            !/^[a-f0-9]{64}$/.test(first) || state.obligations.get(first) !== 'storage' ||
            typeof second !== 'string' || !/^[a-f0-9]{64}$/.test(second) || state.reservations.get(first) !== second ||
            !Array.isArray(third) || third.length < 3 ||
            !['EXPECTED_OBJECT_DELETED', 'EXPECTED_OBJECT_ABSENT'].includes(event[5]) || event[6] !== 'OBJECT_ABSENT' ||
            !validIdentity(event[7], event[8]) || !Number.isSafeInteger(event[9]) ||
            !Number.isInteger(event[10]) || event[10] < 100 || event[10] > 599 ||
            !['OBJECT_DELETED', 'ATOMIC_OBJECT_ABSENT', 'STRUCTURED_NOSUCHKEY'].includes(event[11]) ||
            !Number.isSafeInteger(event[12]) || !Number.isInteger(event[13]) || event[13] < 100 || event[13] > 599 ||
            !['STRUCTURED_NOSUCHKEY', 'HTTP404_NOSUCHKEY'].includes(event[14])) invalid();
        const uploadOrdinal = third[0];
        const upload = Number.isSafeInteger(uploadOrdinal) ? state.attempts[uploadOrdinal - 1] : null;
        const pendingUploads = pendingStorage(state).filter(item => item.kind === 'storage_upload');
        if (pendingUploads.length !== 1 || pendingUploads[0] !== upload || !upload || upload.dispatchedAt === null ||
            upload.outcome !== 'success' || upload.objectId !== event[7] || upload.ownerId !== event[8] ||
            upload.resourceKey !== first || upload.operationHash !== second || state.resolvedAttempts.has(uploadOrdinal)) invalid();
        const unresolvedScoped = state.attempts.filter(item => item.dispatchedAt !== null &&
          item.resourceKey === first && ['storage_delete', 'storage_absence_read'].includes(item.kind) &&
          !state.resolvedAttempts.has(item.ordinal));
        const scopedOrdinals = unresolvedScoped.map(item => item.ordinal);
        if (third.length !== scopedOrdinals.length + 1 ||
            third.slice(1).some((index, position) => index !== scopedOrdinals[position]) ||
            third[0] >= third[1] || third.at(-1) !== ordinal) invalid();
        const scopedAttempts = unresolvedScoped;
        if (scopedAttempts.length < 2 ||
            !scopedAttempts.some(item => item.kind === 'storage_delete') ||
            scopedAttempts.at(-1)?.kind !== 'storage_absence_read') invalid();
        for (let position = 0; position < scopedAttempts.length; position++) {
          const effect = scopedAttempts[position];
          if (effect.resourceKey !== first || effect.dispatchedAt === null ||
              !['success', 'failed'].includes(effect.outcome) || state.resolvedAttempts.has(effect.ordinal)) invalid();
        }
        const deleteAttempt = state.attempts[event[9] - 1];
        const absenceAttempt = state.attempts[event[12] - 1];
        if (!deleteAttempt || deleteAttempt.kind !== 'storage_delete' || deleteAttempt.resourceKey !== first ||
            !third.slice(1, -1).includes(event[9]) || deleteAttempt.httpStatus !== event[10] ||
            !absenceAttempt || absenceAttempt.kind !== 'storage_absence_read' || absenceAttempt.resourceKey !== first ||
            absenceAttempt.ordinal !== ordinal || event[12] !== third.at(-1) || absenceAttempt.httpStatus !== event[13]) invalid();
        if (event[5] === 'EXPECTED_OBJECT_DELETED') {
          if (event[11] !== 'OBJECT_DELETED' || event[10] < 200 || event[10] >= 300 || deleteAttempt.outcome !== 'success') invalid();
        } else if (event[10] >= 200 && event[10] < 300) {
          if (event[11] !== 'ATOMIC_OBJECT_ABSENT' || deleteAttempt.outcome !== 'success') invalid();
        } else if (![400, 404].includes(event[10]) || event[11] !== 'STRUCTURED_NOSUCHKEY' || deleteAttempt.outcome !== 'failed') invalid();
        if (event[13] === 400) {
          if (event[14] !== 'STRUCTURED_NOSUCHKEY' || absenceAttempt.outcome !== 'failed') invalid();
        } else if (event[13] !== 404 || event[14] !== 'HTTP404_NOSUCHKEY' || absenceAttempt.outcome !== 'failed') invalid();
        if (state.attempts[ordinal - 1]?.kind !== 'storage_absence_read' ||
            state.attempts[ordinal - 1]?.resourceKey !== first ||
            state.attempts[ordinal - 1]?.httpStatus !== event[13] ||
            state.attempts[ordinal - 1]?.outcome !== 'failed') invalid();
        for (const index of third) {
          state.resolvedAttempts.add(index);
          state.storageResolvedAttempts.add(index);
        }
        state.obligations.delete(first);
        state.reservations.delete(first);
        state.lastVerifiedAbsenceOrdinal = ordinal;
        break;
      }
      case 'absence':
        if (event.length !== 2 || ordinal !== state.attempts.length || !attempt ||
            (state.recovery ? attempt.kind !== 'recovery_lookup' || attempt.outcome !== 'success' :
              attempt.kind !== 'storage_absence_read' || attempt.category !== 'cleanup' ||
              !['failed', 'success'].includes(attempt.outcome)) ||
            pendingStorage(state).length === 0) invalid();
        state.absentThrough = ordinal;
        state.lastVerifiedAbsenceOrdinal = ordinal;
        break;
      case 'terminal': {
        if (state.retentionHeader) validateSessionResetEvidencePacket({ header: state.retentionHeader,
          records: state.retentionRecords, journal: retentionJournalSummary(state, runId) });
        const pending = residuals(state);
        if (event.length !== 1 || pending.storage.length || pending.other.length || pending.volatileInventory ||
            (state.sessionResetEvidence.size && (state.sessionResetEvidence.get('after_delete')?.outcome !== 'matched' ||
              state.sessionResetRejections.size !== 2 ||
              state.attempts.length !== TEMP_AUTH_RESET_OBSERVATIONS.after_delete)) ||
            (state.bypassEvidence.size && (state.bypassEvidence.get('after')?.outcome !== 'identity_absent' ||
              state.attempts.length !== 1 || state.attempts[0].outcome !== 'success'))) invalid();
        state.terminal = true;
        break;
      }
      default:
        invalid();
    }
  }
  return state;
}

function retentionJournalSummary(state, runId) {
  const pending = residuals(state);
  return { runId, liveAdmission: state.liveAdmission, attempts: state.attempts,
    sessionResetEvidence: [...state.sessionResetEvidence].map(([phase, entry]) => ({ phase, ...entry })),
    sessionResetRejections: [...state.sessionResetRejections].map(([ordinal, entry]) => ({ ordinal, ...entry })),
    seeds: [...state.seeds.values()].map(seed => ({ userId: seed.userId, cleaned: seed.cleaned, verified: seed.verified })),
    residual: { storage: pending.storage.length, other: pending.other.length, volatileInventory: pending.volatileInventory } };
}

function openJournal(rawOptions, creating) {
  const options = recoveryOptions(rawOptions, creating ? ['directory', 'projectRef', 'mode', 'runId', 'liveAdmission'] : ['directory', 'projectRef', 'runId']);
  const runId = creating && !Object.hasOwn(options, 'runId') ? 'h4-' + randomUUID() : options.runId;
  if (options.projectRef !== RECOVERY_PROJECT || typeof runId !== 'string' || !runPattern.test(runId)) {
    throw fail('RECOVERY_SCOPE_MISMATCH');
  }
  const directory = directoryPath(options.directory);
  if (active.has(runId)) throw fail('RECOVERY_JOURNAL_BUSY');
  const path = join(directory, runId + '.sqlite');
  let mode = creating && Object.hasOwn(options, 'mode') ? options.mode : 'standard';
  if (!modes.includes(mode)) throw fail('INVALID_RECOVERY_PACING_MODE');
  const admission = options.liveAdmission === undefined ? null :
    recoveryOptions(options.liveAdmission, ['operator', 'wire', 'authorizationDigest']);
  const initialEvents = admission === null ? [] : [['live_admission', admission.operator, admission.wire, admission.authorizationDigest]];
  if (creating) replay(initialEvents, mode, runId);
  if (creating) closeSync(openSync(path, 'wx', 0o600));
  else if (!stat(path)) throw fail('RECOVERY_ACCOUNTING_MISSING');
  verifyFiles(path, creating);

  const { DatabaseSync } = require('node:sqlite');
  let db;
  try {
    db = new DatabaseSync(path, { allowExtension: false });
    db.exec('PRAGMA busy_timeout = 0; PRAGMA trusted_schema = OFF; PRAGMA locking_mode = EXCLUSIVE; PRAGMA synchronous = EXTRA;');
    if (db.prepare('PRAGMA journal_mode').get().journal_mode !== 'delete' ||
        db.prepare('PRAGMA locking_mode').get().locking_mode !== 'exclusive' ||
        db.prepare('PRAGMA synchronous').get().synchronous !== 3) throw fail('UNSAFE_RECOVERY_SQLITE_CONFIGURATION');
    db.exec('BEGIN EXCLUSIVE;');
    let events = initialEvents;
    let state;
    if (creating) {
      db.exec(SCHEMA);
      const payload = JSON.stringify([VERSION, options.projectRef, runId, mode, events]);
      db.prepare('INSERT INTO journal VALUES (1, ?, ?)').run(payload, digest(payload));
    } else {
      const schema = db.prepare('SELECT type, name, sql FROM sqlite_schema').all();
      if (db.prepare('PRAGMA integrity_check(1)').get().integrity_check !== 'ok' ||
          schema.length !== 1 || schema[0].type !== 'table' || schema[0].name !== 'journal' || schema[0].sql !== SCHEMA) {
        throw fail('INVALID_RECOVERY_SCHEMA');
      }
      const rows = db.prepare('SELECT id, payload, digest FROM journal LIMIT 2').all();
      const row = rows[0];
      if (rows.length !== 1 || row.id !== 1 || typeof row.payload !== 'string' || Buffer.byteLength(row.payload, 'utf8') > MAX_PAYLOAD_BYTES ||
          row.digest !== digest(row.payload)) throw fail('CORRUPT_RECOVERY_JOURNAL');
      const envelope = JSON.parse(row.payload);
      if (!Array.isArray(envelope) || envelope.length !== 5 || JSON.stringify(envelope) !== row.payload) throw fail('CORRUPT_RECOVERY_JOURNAL');
      if (envelope[0] !== VERSION) throw fail('UNSUPPORTED_RECOVERY_VERSION');
      if (envelope[1] !== options.projectRef || envelope[2] !== runId) throw fail('RECOVERY_SCOPE_MISMATCH');
      mode = envelope[3];
      if (!modes.includes(mode)) throw fail('INVALID_RECOVERY_PACING_MODE');
      events = envelope[4];
    }
    state = replay(events, mode, runId);
    for (const key of state.seeds.keys()) protectedSeeds.set(key, runId);
    db.exec('COMMIT;'); // In EXCLUSIVE locking mode the connection retains ownership.
    const originalFile = stat(path);
    let failed = false;
    let closed = false;
    let leases = 0;
    let reconciling = false;
    const requireUsable = () => {
      if (closed || failed) throw fail('RECOVERY_JOURNAL_UNAVAILABLE');
    };
    function append(event) {
      requireUsable();
      const next = [...events, event];
      const nextState = replay(next, mode, runId);
      const payload = JSON.stringify([VERSION, RECOVERY_PROJECT, runId, mode, next]);
      // Eight events per remaining request cover reserve/dispatch/outcome,
      // ownership/absence/resolution plus slack. Existing admitted requests
      // retain two completion events; every pending key retains a resolution.
      const outstanding = nextState.attempts.filter(a => a.outcome === 'pending').length;
      const headroom = 8 * (REQUEST_LIMIT - nextState.attempts.length) + 2 * outstanding + nextState.obligations.size + 4;
      if (Buffer.byteLength(payload, 'utf8') > MAX_PAYLOAD_BYTES ||
          (['volatile', 'storage_reservation', 'seed_intent', 'reserve'].includes(event[0]) && next.length + headroom > MAX_EVENTS)) {
        throw fail('RECOVERY_CAPACITY_EXCEEDED');
      }
      try {
        verifyFiles(path, false);
        const currentFile = stat(path);
        if (currentFile.dev !== originalFile.dev || currentFile.ino !== originalFile.ino) throw fail('RECOVERY_FILE_REPLACED');
        if (db.prepare('UPDATE journal SET payload = ?, digest = ? WHERE id = 1').run(payload, digest(payload)).changes !== 1) {
          throw fail('RECOVERY_ACCOUNTING_MISSING');
        }
      } catch {
        failed = true;
        throw fail('RECOVERY_PERSISTENCE_FAILED');
      }
      events = next;
      state = nextState;
    }
    if (!creating && !state.terminal && !state.recovery) append(['recovery']);
    const handle = Object.freeze({
      projectRef: RECOVERY_PROJECT,
      runId,
      report() {
        requireUsable();
        return {
          projectRef: RECOVERY_PROJECT, runId, mode, consumed: state.attempts.length,
          status: state.terminal ? 'CLEANUP_VERIFIED_SUCCESS' : 'RECOVERY_REQUIRED',
          ...(state.retentionHeader ? { sessionResetRetention: { header: state.retentionHeader,
            records: state.retentionRecords, journal: retentionJournalSummary(state, runId) } } : {}),
          ...(state.liveAdmission ? { liveAdmission: { ...state.liveAdmission } } : {}),
          ...(state.bypassEvidence.size ? { bypassEvidence: [...state.bypassEvidence].map(([phase, entry]) =>
            ({ phase, ...entry })) } : {}),
          ...(state.sessionResetEvidence.size ? { sessionResetEvidence: [...state.sessionResetEvidence].map(([phase, entry]) =>
            ({ phase, ...entry })), sessionResetRejections: [...state.sessionResetRejections].map(([ordinal, entry]) =>
            ({ ordinal, ...entry })) } : {}),
          lastVerifiedStorageAbsenceOrdinal: state.lastVerifiedAbsenceOrdinal || null,
          attempts: state.attempts.map(attempt => ({ ...attempt })),
          seeds: [...state.seeds.values()].map(seed => ({ userId: seed.userId, creationOrdinal: seed.ordinal,
            state: seed.cleaned ? 'CLEANUP_VERIFIED' : seed.verified ? 'CREATION_VERIFIED' : seed.ordinal ? 'CREATION_INDETERMINATE' : 'CREATION_PENDING' })),
          residual: {
            storage: pendingStorage(state).map(a => a.ordinal),
            credentialDependent: residuals(state).other.filter(a => ['auth_effect', 'auth_delete', 'seed_create'].includes(a.kind)).map(a => a.ordinal),
            unclassified: residuals(state).other.filter(a => a.kind === 'other_effect').map(a => a.ordinal),
            volatileInventory: residuals(state).volatileInventory,
            volatileKinds: [...new Set([...state.inventoryKinds, ...state.obligations.values()])]
          }
        };
      },
      close() {
        if (closed) return;
        if (leases || reconciling) throw fail('RECOVERY_JOURNAL_IN_USE');
        db.close();
        closed = true;
        active.delete(runId);
      }
    });
    const internal = Object.freeze({
      get state() { requireUsable(); return replay(events, mode, runId); },
      handle, mode,
      enterRequest() { requireUsable(); leases++; },
      leaveRequest() { leases--; },
      recordBypassEvidence(phase, time, outcome, observation = null) {
        requireUsable();
        append(['bypass_evidence', phase, time, outcome,
          ...(observation ? [observation.users, observation.foreignUser, observation.sessions] : [])]);
      },
      startSessionResetRetention(header) {
        requireUsable();
        append(['retention_start', canonicalSessionResetHeader(header)]);
      },
      recordSessionResetRetention(record) {
        requireUsable();
        if (!state.retentionHeader) throw fail('SESSION_RETENTION_NOT_ADMITTED');
        append(['session_retention', state.retentionRecords.length + 1, canonicalSessionResetRecord(record),
          sessionResetEvidenceDigest(state.retentionHeader, record)]);
      },
      recordSessionResetEvidence(phase, time, outcome, seedKey, sessionKey, digest = null) {
        requireUsable();
        append(['session_reset_evidence', phase, time, outcome, seedKey, sessionKey, digest]);
      },
      recordSessionResetRejection(ordinal, time, sessionKey) {
        requireUsable();
        append(['session_reset_rejection', ordinal, time, 403, sessionKey]);
      },
      reserve(ordinal, category, kind, time, resourceKey = null, operationHash = null) {
        if (state.recovery && !reconciling) throw fail('RECOVERY_RECONCILIATION_REQUIRED');
        if (kind === 'auth_delete' && state.seeds.size) validateLiveAuthDeletion(handle, resourceKey, operationHash, ordinal, 'reserve');
        append(operationHash !== null ? ['reserve', ordinal, category, kind, time, resourceKey, operationHash] :
          resourceKey === null ? ['reserve', ordinal, category, kind, time] : ['reserve', ordinal, category, kind, time, resourceKey]);
      },
      dispatch(ordinal, time) {
        const attempt = state.attempts[ordinal - 1];
        if (attempt?.kind === 'auth_delete' && state.seeds.size) validateLiveAuthDeletion(handle, attempt.resourceKey, attempt.operationHash ?? null, ordinal, 'dispatch');
        append(['dispatch', ordinal, time]);
      },
      admitAuthDeletionProvider(ordinal) {
        const attempt = state.attempts[ordinal - 1];
        if (attempt?.kind === 'auth_delete' && hasStorageObligation(state)) throw fail('RECOVERY_AUTH_DELETION_BLOCKED');
        if (attempt?.kind === 'auth_delete' && state.seeds.size) validateLiveAuthDeletion(handle, attempt.resourceKey, attempt.operationHash ?? null, ordinal, 'provider');
      },
      complete(ordinal, outcome, identity, httpStatus = null) {
        const candidate = identity === null ? null : recoveryOptions(identity, ['projectRef', 'runId', 'bucket', 'path', 'objectId', 'ownerId']);
        if (candidate && (candidate.projectRef !== RECOVERY_PROJECT || candidate.runId !== runId ||
            candidate.bucket !== 'task06i_probe_bucket' || candidate.path !== runId + '/probe.txt' ||
            !validIdentity(candidate.objectId, candidate.ownerId))) throw fail('INVALID_RECOVERY_STORAGE_CANDIDATE');
        append(['outcome', ordinal, outcome, httpStatus, candidate?.objectId ?? null, candidate?.ownerId ?? null]);
      },
      volatile(kind, resource = null) {
        requireUsable();
        if (state.recovery || state.terminal) throw fail('RECOVERY_INVENTORY_MUTATION_BLOCKED');
        if (resource !== null) {
          if (typeof resource !== 'string' || resource.length > 512) throw fail('INVALID_RECOVERY_RESOURCE');
          const key = digest(kind + ':' + resource);
          if (!state.obligations.has(key)) append(['volatile', kind, key]);
          return key;
        }
        if (!state.inventoryKinds.has(kind)) append(['volatile', kind]);
      },
      reserveStorage(resource, operation) {
        requireUsable();
        if (typeof resource !== 'string' || resource.length > 512 || typeof operation !== 'string' || !operation || operation.length > 512) throw fail('INVALID_RECOVERY_RESOURCE');
        const key = digest('storage:' + resource);
        append(['storage_reservation', key, digest(operation)]);
        return key;
      },
      reserveSeed(userId, operation) {
        const key = digest('auth:user:' + userId);
        append(['seed_intent', key, digest(operation), userId]);
        protectedSeeds.set(key, runId);
        return key;
      },
      verifySeed(receipt) {
        if (leases || state.recovery || state.terminal) throw fail('RECOVERY_RESOLUTION_BLOCKED');
        const proof = consumeLiveCleanupResolution(receipt, handle);
        if (proof.type !== 'seed_verified') throw fail('UNTRUSTED_LIVE_CLEANUP_RESOLUTION');
        append(['seed_verified', state.attempts.length, proof.key, proof.operation, proof.attempts]);
      },
      resolveSeed(receipt) {
        if (leases || state.recovery || state.terminal) throw fail('RECOVERY_RESOLUTION_BLOCKED');
        const proof = consumeLiveCleanupResolution(receipt, handle);
        if (proof.type !== 'seed_absence') throw fail('UNTRUSTED_LIVE_CLEANUP_RESOLUTION');
        append(['seed_absence', state.attempts.length, proof.key, proof.operation, proof.attempts]);
      },
      resolveAuthAbsence(receipt) {
        requireUsable();
        if (leases || state.recovery || state.terminal) throw fail('RECOVERY_RESOLUTION_BLOCKED');
        const proof = consumeLiveCleanupResolution(receipt, handle);
        if (proof.type !== 'auth_absence') throw fail('UNTRUSTED_LIVE_CLEANUP_RESOLUTION');
        append(['auth_absence_resolution', state.attempts.length, proof.key, proof.attempts, proof.deletionOrdinal, proof.absenceOrdinal]);
      },
      resolveNonCreation(receipt) {
        requireUsable();
        if (leases || state.recovery || state.terminal) throw fail('RECOVERY_RESOLUTION_BLOCKED');
        const proof = consumeLiveCleanupResolution(receipt, handle);
        if (proof.type !== 'noncreation') throw fail('UNTRUSTED_LIVE_CLEANUP_RESOLUTION');
        append(['noncreation', proof.key, proof.operation]);
      },
      resolveSession(receipt) {
        requireUsable();
        if (leases || state.recovery || state.terminal) throw fail('RECOVERY_RESOLUTION_BLOCKED');
        const proof = consumeLiveCleanupResolution(receipt, handle);
        if (proof.type !== 'session') throw fail('UNTRUSTED_LIVE_CLEANUP_RESOLUTION');
        append(['session_resolution', state.attempts.length, proof.key, proof.attempts, proof.evidence]);
      },
      resolveStorageAbsence(receipt) {
        requireUsable();
        if (leases || state.recovery || state.terminal) throw fail('RECOVERY_RESOLUTION_BLOCKED');
        const proof = consumeLiveCleanupResolution(receipt, handle);
        if (proof.type !== 'storage_absence') throw fail('UNTRUSTED_LIVE_CLEANUP_RESOLUTION');
        append(['storage_absence_resolution', state.attempts.length, proof.key, proof.operation,
          proof.attempts, proof.deletionStatus, proof.absenceClassification, proof.objectId, proof.ownerId,
          proof.deleteOrdinal, proof.deleteHttpStatus, proof.deleteEvidenceClass,
          proof.absenceOrdinal, proof.absenceHttpStatus, proof.absenceEvidenceClass]);
      },
      resolveLive(receipt) {
        requireUsable();
        if (leases || state.recovery || state.terminal) throw fail('RECOVERY_RESOLUTION_BLOCKED');
        const proof = consumeLiveCleanupResolution(receipt, handle);
        const keys = proof.keys.filter(key => state.obligations.has(key));
        const attempts = proof.attempts.filter(index => !state.resolvedAttempts.has(index));
        if (keys.length || attempts.length) append(['resolution', state.attempts.length, keys, attempts]);
      },
      observeOwnership(lookupOrdinal, observation) {
        assertRecoveryStorageObservation(observation, RECOVERY_PROJECT, runId);
        if (observation.indeterminate || !observation.current || !observation.creationOrdinal) throw fail('RECOVERY_OWNERSHIP_UNPROVEN');
        append(['ownership', observation.creationOrdinal, lookupOrdinal, observation.current.objectId, observation.current.ownerId]);
      },
      absent(lookupOrdinal, observation) {
        assertRecoveryStorageObservation(observation, RECOVERY_PROJECT, runId);
        if (observation.indeterminate || observation.current) throw fail('RECOVERY_ABSENCE_UNPROVEN');
        if (pendingStorage(state).length) append(['absence', lookupOrdinal]);
        const key = digest('storage:storage:task06i_probe_bucket/' + runId + '/probe.txt');
        if (state.reservations.has(key) && state.obligations.has(key)) append(['reservation_absence', lookupOrdinal, key]);
      },
      hasRecoveryStorageReservation() {
        const key = digest('storage:storage:task06i_probe_bucket/' + runId + '/probe.txt');
        return state.reservations.has(key) && state.obligations.has(key);
      },
      finish() {
        requireUsable();
        if (state.terminal) return true;
        const pending = residuals(state);
        if (leases || pending.storage.length || pending.other.length || pending.volatileInventory) return false;
        append(['terminal']);
        return true;
      },
      beginReconciliation() {
        requireUsable();
        if (!state.recovery && !state.terminal) throw fail('RECOVERY_REOPEN_REQUIRED');
        if (reconciling || leases) throw fail('RECOVERY_JOURNAL_IN_USE');
        reconciling = true;
      },
      endReconciliation() { reconciling = false; }
    });
    active.set(runId, internal);
    handles.set(handle, internal);
    return handle;
  } catch (error) {
    db?.close();
    if (error?.errcode === 5 || error?.errcode === 6) throw fail('RECOVERY_JOURNAL_BUSY');
    if (error?.code?.startsWith('ERR_SQLITE') || error instanceof SyntaxError) throw fail('CORRUPT_OR_UNAVAILABLE_RECOVERY_JOURNAL');
    throw error;
  }
}

export function createOfflineRecoveryJournal(options) {
  return openJournal(options, true);
}

export function reopenOfflineRecoveryJournal(options) {
  return openJournal(options, false);
}

// SQLite uses POSIX byte-range locks, rather than BSD flock. A shared lock
// over its pending/reserved/shared range excludes a writer and prevents source
// recovery while these bounded forensic bytes are copied. Recovery touches only
// the private copy. Python is the isolated system interpreter in pinned Linux.
const consistentCopyProgram = String.raw`
import os, sys, json, stat, hashlib, fcntl
request = json.load(sys.stdin)
source = request['source']
destination = request['destination']
name = os.path.basename(source)
parent = os.path.dirname(source)
handles = []
def reject(code):
    raise RuntimeError(code)
def private_directory(path):
    info = os.lstat(path)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077 or os.path.realpath(path) != path:
        reject('UNSAFE_COPY_DIRECTORY')
def open_source(filename, optional=False):
    try:
        handle = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=directory)
    except FileNotFoundError:
        if optional: return None
        raise
    handles.append(handle)
    info = os.fstat(handle)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_size > 1048576:
        reject('UNSAFE_COPY_FILE')
    return handle
def read_bounded(handle):
    before = os.fstat(handle)
    os.lseek(handle, 0, os.SEEK_SET)
    parts = []
    size = 0
    while True:
        part = os.read(handle, 65536)
        if not part: break
        size += len(part)
        if size > 1048576: reject('UNSAFE_COPY_FILE')
        parts.append(part)
    after = os.fstat(handle)
    if (before.st_dev,before.st_ino,before.st_size,before.st_mtime_ns,before.st_ctime_ns) != (after.st_dev,after.st_ino,after.st_size,after.st_mtime_ns,after.st_ctime_ns):
        reject('SOURCE_CHANGED')
    return b''.join(parts)
def absent_sidecars():
    for suffix in ['-wal','-shm']:
        try: os.stat(name+suffix, dir_fd=directory, follow_symlinks=False)
        except FileNotFoundError: continue
        reject('UNEXPECTED_RECOVERY_SIDECAR')
def write_copy(filename, data):
    handle = os.open(os.path.join(destination,filename), os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    try:
        view = memoryview(data)
        while view:
            written = os.write(handle,view)
            if not written: reject('COPY_WRITE_FAILED')
            view = view[written:]
        os.fsync(handle)
    finally: os.close(handle)
def manifest(data):
    return {'sha256':hashlib.sha256(data).hexdigest(),'size':len(data)}
try:
    private_directory(parent)
    private_directory(destination)
    directory = os.open(parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    handles.append(directory)
    database = open_source(name)
    try: fcntl.lockf(database,fcntl.LOCK_SH|fcntl.LOCK_NB,512,1073741824,os.SEEK_SET)
    except BlockingIOError: reject('SOURCE_NOT_QUIESCENT')
    absent_sidecars()
    rollback = open_source(name+'-journal',True)
    data = read_bounded(database)
    if not data: reject('UNSAFE_COPY_FILE')
    sidecar = None if rollback is None else read_bounded(rollback)
    write_copy(name,data)
    if sidecar is not None: write_copy(name+'-journal',sidecar)
    if data != read_bounded(database) or (rollback is not None and sidecar != read_bounded(rollback)):
        reject('SOURCE_CHANGED')
    for filename,handle in [(name,database),(name+'-journal',rollback)]:
        if handle is None:
            try: os.stat(filename,dir_fd=directory,follow_symlinks=False)
            except FileNotFoundError: continue
            reject('SOURCE_CHANGED')
        current = os.stat(filename,dir_fd=directory,follow_symlinks=False)
        opened = os.fstat(handle)
        if current.st_ino != opened.st_ino or current.st_dev != opened.st_dev or not stat.S_ISREG(current.st_mode):
            reject('SOURCE_CHANGED')
    absent_sidecars()
    print(json.dumps({'database':manifest(data),'rollback':None if sidecar is None else manifest(sidecar)}))
except Exception as error:
    code = str(error) if isinstance(error,RuntimeError) else 'CONSISTENT_COPY_FAILED'
    print(json.dumps({'error':code}))
    sys.exit(1)
finally:
    for handle in reversed(handles): os.close(handle)
`;

function copyQuiescentJournal(source, destination) {
  const result = spawnSync('/usr/bin/python3', ['-I', '-S', '-c', consistentCopyProgram], {
    input: JSON.stringify({ source, destination }), encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin' }, timeout: 10_000, maxBuffer: 8192, windowsHide: true
  });
  let manifest;
  try { manifest = JSON.parse(result.stdout); } catch { throw fail('RECOVERY_CONSISTENT_COPY_FAILED'); }
  if (result.status !== 0 || manifest.error) {
    const codes = ['SOURCE_NOT_QUIESCENT', 'SOURCE_CHANGED', 'UNSAFE_COPY_FILE', 'UNSAFE_COPY_DIRECTORY', 'UNEXPECTED_RECOVERY_SIDECAR'];
    throw fail(codes.includes(manifest.error) ? 'RECOVERY_' + manifest.error : 'RECOVERY_CONSISTENT_COPY_FAILED');
  }
  if (!manifest.database || !/^[a-f0-9]{64}$/.test(manifest.database.sha256) ||
      !Number.isSafeInteger(manifest.database.size) || manifest.database.size <= 0 || manifest.database.size > 1024 * 1024 ||
      (manifest.rollback !== null && (!/^[a-f0-9]{64}$/.test(manifest.rollback?.sha256) ||
        !Number.isSafeInteger(manifest.rollback.size) || manifest.rollback.size < 0 || manifest.rollback.size > 1024 * 1024))) {
    throw fail('RECOVERY_CONSISTENT_COPY_FAILED');
  }
  return manifest;
}

// Read-only evidence reconstruction never appends recovery markers or upgrades
// historical journals. Only the original replayed state supplies the proof DTO.
export function inspectSessionResetEvidenceJournal(rawOptions) {
  const options = recoveryOptions(rawOptions, ['directory', 'projectRef', 'runId']);
  if (options.projectRef !== RECOVERY_PROJECT || typeof options.runId !== 'string' || !runPattern.test(options.runId)) {
    throw fail('INVALID_RECOVERY_OPTIONS');
  }
  if (active.has(options.runId)) throw fail('RECOVERY_SOURCE_NOT_QUIESCENT');
  const source = join(directoryPath(options.directory), options.runId + '.sqlite');
  verifyFiles(source, false);
  // Existing clean Windows inspection stays read-only. Hot-journal recovery
  // requires the pinned Linux environment and its real SQLite byte-range lock.
  if (process.platform !== 'linux' && stat(source + '-journal')?.size) {
    throw fail('RECOVERY_QUIESCENCE_LOCK_UNAVAILABLE');
  }
  const temporary = process.platform === 'linux' ? mkdtempSync(join(realpathSync.native(tmpdir()), 'tio-retained-copy-')) : null;
  let db;
  try {
    if (temporary) chmodSync(temporary, 0o700);
    const sourceArtifactHashes = temporary ? copyQuiescentJournal(source, temporary) :
      { database: { sha256: digest(readFileSync(source)), size: stat(source).size }, rollback: null };
    const path = temporary ? join(temporary, options.runId + '.sqlite') : source;
    const { DatabaseSync } = require('node:sqlite');
    // Ordinary SQLite recovery of the copied database honors its copied rollback
    // sidecar. Immutable mode is deliberately excluded.
    db = new DatabaseSync(path, { readOnly: !temporary, allowExtension: false });
    db.exec('PRAGMA trusted_schema = OFF;');
    const schema = db.prepare('SELECT type, name, sql FROM sqlite_schema').all();
    if (db.prepare('PRAGMA integrity_check(1)').get().integrity_check !== 'ok' || schema.length !== 1 ||
        schema[0].type !== 'table' || schema[0].name !== 'journal' || schema[0].sql !== SCHEMA) {
      throw fail('INVALID_RECOVERY_SCHEMA');
    }
    const rows = db.prepare('SELECT id, payload, digest FROM journal LIMIT 2').all();
    const row = rows[0];
    if (rows.length !== 1 || row.id !== 1 || typeof row.payload !== 'string' ||
        Buffer.byteLength(row.payload) > MAX_PAYLOAD_BYTES || digest(row.payload) !== row.digest) {
      throw fail('CORRUPT_RECOVERY_JOURNAL');
    }
    const envelope = JSON.parse(row.payload);
    if (!Array.isArray(envelope) || envelope.length !== 5 || JSON.stringify(envelope) !== row.payload ||
        envelope[0] !== VERSION || envelope[1] !== options.projectRef || envelope[2] !== options.runId ||
        !modes.includes(envelope[3])) throw fail('CORRUPT_RECOVERY_JOURNAL');
    const state = replay(envelope[4], envelope[3], options.runId);
    const journal = retentionJournalSummary(state, options.runId);
    const packet = state.retentionHeader ? { header: state.retentionHeader, records: state.retentionRecords, journal } : null;
    const validation = state.terminal && packet ? validateSessionResetEvidencePacket(packet) : null;
    return { runId: options.runId, journalSha256: sourceArtifactHashes.database.sha256, sourceArtifactHashes,
      recoveredJournalSha256: digest(readFileSync(path)), inspectionMethod: temporary ? 'private-consistent-copy' : 'read-only-clean-source',
      status: state.terminal ? 'CLEANUP_VERIFIED_SUCCESS' : 'RECOVERY_REQUIRED',
      evidenceStatus: validation ? 'COMPLETE_RUNTIME_ATTESTATION' : packet ? 'INCOMPLETE' : 'LEGACY_EVIDENCE_INSUFFICIENT',
      packet, validation };
  } finally {
    try { db?.close(); }
    finally { if (temporary) rmSync(temporary, { recursive: true, force: true }); }
  }
}

export function requireOfflineRecoveryJournal(handle) {
  const journal = handles.get(handle);
  if (!journal || active.get(handle.runId) !== journal) throw fail('UNTRUSTED_RECOVERY_JOURNAL');
  return journal;
}

export function journalForRun(runId) {
  if (typeof runId !== 'string' || !/^h4-/i.test(runId)) return null;
  const journal = active.get(runId);
  if (!journal) throw fail('RECOVERY_ACCOUNTING_MISSING');
  return journal;
}

/** Protective identity lookup only; durable metadata never supplies live authority. */
export function journalProtectingSeed(userId) {
  if (typeof userId !== 'string') return null;
  const key = digest('auth:user:' + userId.toLowerCase());
  for (const journal of active.values()) if (journal.state.seeds.has(key)) return journal;
  const protectedRunId = protectedSeeds.get(key);
  if (protectedRunId) {
    return { closed: true, handle: Object.freeze({ projectRef: RECOVERY_PROJECT, runId: protectedRunId }) };
  }
  return null;
}
