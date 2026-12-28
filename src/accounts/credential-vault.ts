import { readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { sha256Fingerprint } from '../util/fingerprint.js';
import path from 'node:path';
import { call, runBlocking, type Steps } from '../util/steps.js';
import {
  CREDENTIALS_FILE,
  copyCredential,
  copyCredentialSteps,
  readCredential,
  readCredentialSteps,
  removeCredential,
  writeCredentialSteps,
} from './credential-storage.js';
import { keychainBlocking, type KeychainIo } from './keychain-view.js';
import { MCP_OAUTH_KEY, mergeMcpLogins, type McpMode } from './mcp-logins.js';
export { CREDENTIALS_FILE } from './credential-storage.js';

/**
 * Credential storage with a safety net.
 *
 * Every write of a credential file keeps the PREVIOUS one alongside it, so a
 * bad swap (or a token that turns out to be dead) can always be rolled back
 * instead of leaving an account permanently logged out. Combined with the
 * identity check below, this is what stops two profiles from silently ending up
 * on one login, and what stops a killed refresh from destroying a good account.
 */

export const PREVIOUS_FILE = '.credentials.prev.json';

/**
 * A short, comparable fingerprint of the login stored in `dir`, or null when
 * there is none. Used to tell whether a sign-in actually produced a NEW login,
 * which is the only reliable way to judge one: the browser step can fail while
 * the person finishes the sign-in by hand, and it can appear to succeed while
 * nothing was written.
 *
 * Never returns the token itself.
 */
export function credentialFingerprint(dir: string): string | null {
  return runBlocking(credentialFingerprintSteps(dir, keychainBlocking));
}

export function credentialFingerprintSteps(dir: string, io: KeychainIo): Steps<string | null> {
  return judgedSteps(credentialPath(dir), io, loginTextFingerprint, null);
}

/**
 * Whether two folders hold the very same login, both its tokens: one renewed
 * without being given a new refresh token differs in the other only.
 */
export function* holdSameLoginSteps(a: string, b: string, io: KeychainIo): Steps<boolean> {
  const tokens = yield* judgedSteps(credentialPath(a), io, loginTokens, null);
  return tokens !== null && tokens === (yield* judgedSteps(credentialPath(b), io, loginTokens, null));
}

/** The refresh token of a login, or null when it has none: an empty one renews nothing either. */
export function refreshTokenOf(oauth: { refreshToken?: unknown } | undefined): string | null {
  return typeof oauth?.refreshToken === 'string' && oauth.refreshToken !== '' ? oauth.refreshToken : null;
}

function loginTokens(text: string): string | null {
  try {
    const oauth = (JSON.parse(text) as { claudeAiOauth: Record<string, unknown> }).claudeAiOauth;
    return oauth.accessToken ? JSON.stringify([oauth.accessToken, refreshTokenOf(oauth)]) : null;
  } catch {
    return null;
  }
}

/** What `judge` makes of the login in `file`, or `otherwise` when it cannot be read. */
function* judgedSteps<T>(file: string, io: KeychainIo, judge: (text: string) => T, otherwise: T): Steps<T> {
  let text: string;
  try {
    text = yield* readCredentialSteps(file, io);
  } catch {
    return otherwise;
  }
  return judge(text);
}

/** credentialFingerprint for a login already read, as text. */
export function loginTextFingerprint(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as {
      claudeAiOauth?: { refreshToken?: string; accessToken?: string };
    };
    const material = refreshTokenOf(parsed.claudeAiOauth) ?? parsed.claudeAiOauth?.accessToken;
    if (typeof material !== 'string' || material.length === 0) return null;
    return sha256Fingerprint(material);
  } catch {
    return null;
  }
}

/**
 * Identify a credential by the WHOLE FILE, not just its token.
 *
 * This is the key a recorded refusal is filed under, so any change to the file
 * retries rather than staying refused: being stuck costs a working login, and
 * re-asking costs one request. It must be the same function on both sides, or a
 * refusal is written under one key and looked up under another and nothing ever
 * matches, which is exactly what happened before this existed.
 */
export function credentialFileFingerprint(dir: string): string | null {
  try {
    return sha256Fingerprint(readCredential(credentialPath(dir)));
  } catch {
    return null;
  }
}

export function credentialPath(dir: string): string {
  return path.join(dir, CREDENTIALS_FILE);
}

export function previousCredentialPath(dir: string): string {
  return path.join(dir, PREVIOUS_FILE);
}

/**
 * True when the file actually carries a login, not merely the right shape.
 *
 * This distinction matters: when a session is logged out (or a token refresh
 * fails) Claude leaves a complete, valid-JSON credential whose token strings are
 * EMPTY. Treating that as a credential and saving it back over a stored account
 * destroys that login, which is exactly how an account here ended up with empty
 * tokens and no way back.
 *
 * Unrecognised shapes are accepted when they carry any non-empty value, so a
 * future change to Claude's credential format cannot make ccx refuse everything.
 * The person's MCP sign-ins (`mcpOAuth`) are not a login to Claude, so a text
 * that holds only those is not one.
 */
export function isUsableCredential(file: string): boolean {
  return runBlocking(isUsableCredentialSteps(file, keychainBlocking));
}

export function isUsableCredentialSteps(file: string, io: KeychainIo): Steps<boolean> {
  return judgedSteps(file, io, usableLoginText, false);
}

/** isUsableCredential for a login already read, as text. */
export function usableLoginText(text: string): boolean {
  try {
    if (text.trim().length === 0) return false;
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (typeof parsed !== 'object' || parsed === null) return false;

    const oauth = parsed.claudeAiOauth as { accessToken?: unknown } | undefined;
    if (oauth && typeof oauth === 'object') {
      // Known shape: it is a login only if there is an access token in it.
      return typeof oauth.accessToken === 'string' && oauth.accessToken.length > 0;
    }
    if (typeof parsed.primaryApiKey === 'string' && parsed.primaryApiKey.length > 0) return true;
    // Sign-ins to MCP servers are not a login to Claude.
    return hasNonEmptyValue(
      Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== MCP_OAUTH_KEY)),
    );
  } catch {
    return false;
  }
}

/**
 * Whether a profile can actually run a session.
 *
 * The credential FILE existing is not the same as being signed in: a signed-out
 * profile keeps a complete file whose tokens are empty. Selecting such an
 * account starts a session that cannot work, and (worse) mis-reports the
 * failure as a usage limit.
 */
export function hasUsableLogin(dir: string): boolean {
  return isUsableCredential(credentialPath(dir));
}

/**
 * The email a config dir is currently signed in as, or null. Claude keeps this
 * current for the session it is running, which makes it the reliable answer to
 * "who is this session actually logged in as right now".
 */
export function sessionIdentityEmail(configDir: string): string | null {
  try {
    const cfg = JSON.parse(readFileSync(path.join(configDir, '.claude.json'), 'utf8')) as {
      oauthAccount?: { emailAddress?: unknown };
    };
    const email = cfg.oauthAccount?.emailAddress;
    return typeof email === 'string' && email.length > 0 ? email : null;
  } catch {
    return null;
  }
}

/** Any non-empty string/number anywhere in the object (forward compatibility). */
function hasNonEmptyValue(value: unknown, depth = 0): boolean {
  if (depth > 4) return false;
  if (typeof value === 'string') return value.length > 0;
  if (typeof value === 'number') return true;
  if (Array.isArray(value)) return value.some((v) => hasNonEmptyValue(v, depth + 1));
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((v) => hasNonEmptyValue(v, depth + 1));
  }
  return false;
}

/**
 * A stable identity fingerprint for a config dir's `.claude.json` (account uuid /
 * email / org), or null when it carries no identity. Used to notice that a
 * session became a DIFFERENT account (an interactive `/login`), which must never
 * be written back over the profile it started from.
 */
export function identityKey(configDir: string): string | null {
  try {
    const cfg = JSON.parse(readFileSync(path.join(configDir, '.claude.json'), 'utf8')) as {
      oauthAccount?: Record<string, unknown>;
    };
    const oauth = cfg.oauthAccount;
    if (!oauth) return null;
    const parts = ['accountUuid', 'emailAddress', 'organizationUuid']
      .map((k) => (typeof oauth[k] === 'string' ? (oauth[k] as string) : ''))
      .filter((v) => v.length > 0);
    return parts.length > 0 ? parts.join('|') : null;
  } catch {
    return null;
  }
}

/** What is written where there is no login file, so that one appears: no login, to Claude or to ccx. */
export const REREAD_PLACEHOLDER = '{}';

/**
 * Make a running Claude read the login in its config folder `configDir` again
 * at its next request, after the login there was replaced under it, or before
 * a request that counts on the one already there.
 *
 * Claude keeps the login it read for up to 30 seconds and drops it early only
 * when the time of `.credentials.json` in that folder changes (read from the
 * 2.1.296 binary, and measured live on macOS). A login that lives in the
 * Keychain is replaced without touching that file, so its time is changed
 * here; the contents of a file that is there are never read or written.
 *
 * Once Claude has saved the login to the Keychain itself, the file is gone
 * (measured on macOS), and then a file appearing is the change: when the
 * Keychain holds this folder's login, REREAD_PLACEHOLDER is created, never
 * over a file. It carries no login. Claude and every reader in ccx read the
 * Keychain first, and on its own it reads as signed out (isUsableCredential),
 * so it is never saved over a login. With neither a file nor a Keychain login
 * there is nothing to read again, and nothing is written.
 *
 * True once Claude will read the login again or has none to read; false when
 * that could not be made sure of. Never throws.
 */
export function nudgeLoginReread(
  configDir: string,
  now: Date = new Date(),
  deps: { keychainHolds?: (dir: string) => boolean } = {},
): boolean {
  return runBlocking(nudgeLoginRereadSteps(configDir, now, keychainBlocking, deps));
}

/** nudgeLoginReread as steps, the Keychain reached through `io`. */
export function* nudgeLoginRereadSteps(
  configDir: string,
  now: Date,
  io: KeychainIo,
  deps: { keychainHolds?: (dir: string) => boolean } = {},
): Steps<boolean> {
  const file = credentialPath(configDir);
  try {
    utimesSync(file, now, now);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') return false;
  }
  try {
    const keychainHolds = deps.keychainHolds
      ? deps.keychainHolds(configDir)
      : (yield* call(() => io.read(configDir))) !== null;
    if (!keychainHolds) return true;
    writeFileSync(file, REREAD_PLACEHOLDER, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return true;
  } catch (error) {
    // Made meanwhile, by Claude or a move: its time is the change, as above.
    if ((error as NodeJS.ErrnoException | null)?.code !== 'EEXIST') return false;
    try {
      utimesSync(file, now, now);
      return true;
    } catch {
      return false;
    }
  }
}

export interface InstallHow {
  /** What becomes of the source's MCP logins (mcp-logins.ts); keep-target when not given. */
  mcp?: McpMode;
  /** Told the text the install replaced, as read just before the write: null when the target held none. */
  replaced?: (previous: string | null) => void;
}

/**
 * Install `sourceFile` as `dir`'s credential, keeping the existing one as the
 * previous generation. Refuses to install an unusable (empty/corrupt) source,
 * because overwriting a good login with garbage is the worst outcome.
 * The target keeps its own MCP logins unless `how.mcp` says otherwise.
 * Returns false when nothing was installed.
 */
export function installCredential(dir: string, sourceFile: string, how: InstallHow = {}): boolean {
  return runBlocking(installCredentialSteps(dir, sourceFile, keychainBlocking, how));
}

export function* installCredentialSteps(
  dir: string,
  sourceFile: string,
  io: KeychainIo,
  how: InstallHow = {},
): Steps<boolean> {
  let source: string;
  try {
    source = yield* readCredentialSteps(sourceFile, io);
  } catch {
    return false;
  }
  if (!usableLoginText(source)) return false;
  const target = credentialPath(dir);
  if (yield* isUsableCredentialSteps(target, io)) {
    try {
      yield* copyCredentialSteps(target, previousCredentialPath(dir), io);
    } catch {
      /* the backup is a cushion, not a precondition */
    }
  }
  yield* writeCredentialSteps(
    target,
    (current) => {
      how.replaced?.(current);
      return mergeMcpLogins(source, current, how.mcp);
    },
    io,
  );
  return true;
}

/**
 * Restore the previous generation (used when a swap fails part-way). Returns
 * false when there is no usable backup to restore.
 */
export function rollbackCredential(dir: string): boolean {
  return runBlocking(rollbackCredentialSteps(dir, keychainBlocking));
}

export function* rollbackCredentialSteps(dir: string, io: KeychainIo): Steps<boolean> {
  const prev = previousCredentialPath(dir);
  if (!(yield* isUsableCredentialSteps(prev, io))) return false;
  yield* copyCredentialSteps(prev, credentialPath(dir), io);
  return true;
}

/**
 * Whether `dir` holds a login that no longer reads as one at all, as a save
 * cut short by `security -i` left many before 2.6.26. A login Claude signed
 * out still reads as JSON, so it is not counted.
 */
export function loginIsCutShort(dir: string): boolean {
  let text: string;
  try {
    text = readCredential(credentialPath(dir));
  } catch {
    return false;
  }
  try {
    JSON.parse(text);
    return false;
  } catch {
    return true;
  }
}

/**
 * Put back the login kept before a cut-short save (loginIsCutShort). The kept
 * one is only ever this folder's own, replaced while it still worked.
 */
export function restoreCutShortLogin(dir: string): boolean {
  return loginIsCutShort(dir) && rollbackCredential(dir);
}

/**
 * Keep the login a profile holds right now as the one to put back, just before
 * a sign-in replaces it. `claude auth login` writes over the live credential
 * itself, so without this the backup is whatever a renewal last retired, which
 * the server has already invalidated. With no login now, the backup is removed,
 * so a refused sign-in leaves no login rather than a dead one.
 */
export function keepForRollback(dir: string): void {
  if (isUsableCredential(credentialPath(dir))) copyCredential(credentialPath(dir), previousCredentialPath(dir));
  else forgetRollback(dir);
}

/** Leave nothing for a refused sign-in to put back. */
export function forgetRollback(dir: string): void {
  removeCredential(previousCredentialPath(dir));
}

/** Remove a config dir's live credential (used to scrub a shared session dir). */
export function clearCredential(dir: string): void {
  removeCredential(credentialPath(dir));
}
