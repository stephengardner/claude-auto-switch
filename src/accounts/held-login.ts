import path from 'node:path';
import type { PathCtx } from '../config/paths.js';
import { CREDENTIALS_LOCK_DIR, lockDirSteps } from '../claude/locks.js';
import { rememberDeadLogin } from '../usage/dead-login-store.js';
import { readOauthToken } from '../usage/limit-probe.js';
import { takeUpRenewal, type RefreshOutcome } from '../usage/oauth-refresh.js';
import { sha256Fingerprint } from '../util/fingerprint.js';
import { call, runOnTimers, type Steps } from '../util/steps.js';
import { loginWasRejected } from './account-login.js';
import { sourceSnapshotSteps, type SyncAccount } from './credential-sync.js';
import {
  credentialFileFingerprint,
  credentialFingerprintSteps,
  credentialPath,
  installCredentialSteps,
} from './credential-vault.js';
import { keychainOnTimers } from './keychain-view.js';

/**
 * Renewing the login a running session holds, when its account holds the same
 * one.
 *
 * A refresh token works once. Every session on an account starts from a copy
 * of the account's login, so when that login is turned away, all of them are
 * refused at the same moment and each sets about renewing its own copy. Each
 * copy has a lock of its own, so nothing there keeps two sessions apart: the
 * first renewal retires the token the second is about to send, and the second
 * is told its login is finished while the first one's works.
 *
 * So the renewal is made where they all meet, in the account's folder, under
 * the account's lock, and then put into the session. Whoever comes second
 * finds the login there already renewed, and sends nothing. The session's own
 * lock is held throughout, as for any renewal of the login in it, so its
 * Claude does not start one either, and the session cannot be moved onto
 * another account half-way.
 */

export interface HeldRenewal {
  ctx: PathCtx;
  /** The fingerprint of the access token Claude was refused with. */
  rejected: string;
  /** Renew the login in the account's folder for that token, and carry it to the profiles that share it. */
  renewStored: () => Promise<RefreshOutcome>;
  /** Whether the session is still on this account: its login is not put under one that has moved. */
  stillOn: () => boolean;
}

/**
 * `apart`: the account holds another login than the session does, so there is
 * nothing here to renew for both.
 */
export type HeldRenewalOutcome = RefreshOutcome | { status: 'apart' };

export async function renewHeldLogin(
  account: SyncAccount,
  sessionDir: string,
  how: HeldRenewal,
): Promise<HeldRenewalOutcome> {
  // A renewal of the session's own login whose save failed first, as before
  // any renewal: what is stored beside it is the login it retired.
  const kept = await takeUpRenewal(sessionDir, { ctx: how.ctx, lockWaitMs: 0 });
  if (kept.state === 'later') {
    return {
      status: kept.busy ? 'busy' : 'unavailable',
      detail: `a renewal kept when its save failed is not saved yet: ${kept.detail}`,
    };
  }
  if (kept.state === 'saved') return { status: 'refreshed', detail: 'saved a renewal kept when its save failed' };
  return runOnTimers(renewHeldLoginSteps(account, sessionDir, how));
}

function* renewHeldLoginSteps(
  account: SyncAccount,
  sessionDir: string,
  how: HeldRenewal,
): Steps<HeldRenewalOutcome> {
  const io = keychainOnTimers;
  const lock = yield* lockDirSteps(path.join(sessionDir, CREDENTIALS_LOCK_DIR), { waitMs: 0 });
  if (lock.unusable) {
    return { status: 'unavailable', detail: `its lock folder could not be created (${lock.unusable})` };
  }
  if (!lock.held) return { status: 'busy', detail: 'something else is renewing this login' };
  try {
    const mine = yield* credentialFingerprintSteps(sessionDir, io);
    if (mine === null || mine !== (yield* credentialFingerprintSteps(account.dir, io))) return { status: 'apart' };
    const held = readOauthToken(credentialPath(sessionDir));
    // Replaced since Claude was refused with it: nothing to renew for that refusal.
    if (!held || sha256Fingerprint(held) !== how.rejected) return { status: 'not-needed' };

    const renewal = yield* call(how.renewStored);
    // Another login came into this session while the endpoint was asked: the answer is not about that one.
    const since = yield* credentialFingerprintSteps(sessionDir, io);
    const replaced = since !== null && since !== mine;
    if (renewal.status === 'needs-login') {
      if (replaced) return { status: 'not-needed' };
      // Refusals are kept by the text of a login's file, and the session's
      // copy can differ from the account's in the MCP sign-ins it keeps.
      if (loginWasRejected(account.dir, how.ctx)) {
        rememberDeadLogin(credentialFileFingerprint(sessionDir), renewal.detail ?? 'renewal refused', how.ctx);
      }
      return renewal;
    }
    if (renewal.status !== 'refreshed' && renewal.status !== 'not-needed') return renewal;
    // Renewed, by this call or by another holder just before it.
    if (!how.stillOn()) {
      return { status: 'unavailable', detail: 'it was renewed for the account, but the session had moved off it by then' };
    }
    if (replaced) return { status: 'not-needed' };
    const installed = yield* sourceSnapshotSteps(
      account.dir,
      (snapshot) => installCredentialSteps(sessionDir, snapshot, io, { mcp: 'folder' }),
      io,
    );
    if (!installed.ok && installed.reason === 'busy') {
      return { status: 'busy', detail: 'the renewed login is being written' };
    }
    return installed.ok && installed.value
      ? { status: 'refreshed' }
      : { status: 'unavailable', detail: 'the renewed login could not be put into this session' };
  } finally {
    lock.release();
  }
}
