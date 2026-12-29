import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  decidePull,
  loginNotHomeSteps,
  pullProfileIntoSession,
  pullProfileIntoSessionAsync,
  recoverLoginFromLiveSession,
  type PullEvidence,
} from './credential-sync.js';
import { credentialFileFingerprint, credentialPath, credentialFingerprint } from './credential-vault.js';
import { forgetKeptRenewal, keepRenewal } from './kept-renewal.js';
import { keychainBlocking } from './keychain-view.js';
import { runBlocking } from '../util/steps.js';
import { sha256Fingerprint } from '../util/fingerprint.js';
import { rememberDeadLogin } from '../usage/dead-login-store.js';
import { readCredentialEvents } from './credential-log.js';
import { takeLease } from '../session/lease.js';

function evidence(overrides: Partial<PullEvidence> = {}): PullEvidence {
  return {
    sessionUsable: true,
    profileUsable: true,
    sameLineage: false,
    sessionEmail: 'a@example.com',
    accountEmail: 'a@example.com',
    sessionExpiresAt: 1_000,
    profileExpiresAt: 2_000,
    ...overrides,
  };
}

describe('whether the profile login replaces the session copy', () => {
  it('pulls when the stored login is a newer lineage than the session copy', () => {
    // The /login bug this file ends: any other holder renewing retires the
    // lineage this session holds, and its next refresh dies mid-work.
    expect(decidePull(evidence()).pull).toBe(true);
  });

  it('pulls into a session whose copy is unusable, whoever it belonged to', () => {
    // A failed refresh leaves a valid-JSON credential with empty tokens; the
    // session is stranded until someone rearms it.
    const d = decidePull(evidence({ sessionUsable: false, sessionEmail: null }));
    expect(d.pull).toBe(true);
  });

  it('never pulls over a session signed in as a DIFFERENT account', () => {
    // A mid-session /login made the session somebody else. Overwriting that
    // login would hijack a running Claude; rotation realigns it, not sync.
    const d = decidePull(evidence({ sessionEmail: 'someone-else@example.com' }));
    expect(d.pull).toBe(false);
  });

  it('never pulls when both copies are the same login already', () => {
    expect(decidePull(evidence({ sameLineage: true })).pull).toBe(false);
  });

  it('never pulls a profile that is not newer: the mirror carries the other way', () => {
    const d = decidePull(evidence({ sessionExpiresAt: 3_000, profileExpiresAt: 2_000 }));
    expect(d.pull).toBe(false);
  });

  it('never pulls from a profile with no usable login', () => {
    expect(decidePull(evidence({ profileUsable: false })).pull).toBe(false);
  });

  it('never pulls a login the token endpoint refused, however fresh it looks', () => {
    // Its expiry was written before it was revoked, and the session's own copy may still work.
    expect(decidePull(evidence({ profileRefused: true })).pull).toBe(false);
    expect(decidePull(evidence({ profileRefused: true, sessionRefused: true })).pull).toBe(false);
  });

  it('still pulls when identities are unrecorded, on freshness alone', () => {
    // Not knowing is not evidence of a mismatch; refusing on unknown would
    // leave the session to die on a retired token for no reason.
    const d = decidePull(evidence({ sessionEmail: null, accountEmail: null }));
    expect(d.pull).toBe(true);
  });
});

function dirWithLogin(root: string, name: string, token: string, expiresAt: number, email?: string) {
  const dir = path.join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    credentialPath(dir),
    JSON.stringify({
      claudeAiOauth: { accessToken: `at-${token}`, refreshToken: `rt-${token}`, expiresAt },
    }),
  );
  if (email) {
    writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: email } }));
  }
  return dir;
}

describe('carrying a renewal into a running session', () => {
  // A scratch home, so these tests' log entries never land in the real one.
  const scratch = (root: string) => ({ env: { CLAUDE_AUTO_SWITCH_HOME: root } });
  it('replaces the session copy and reports what it did', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cas-sync-'));
    const profile = dirWithLogin(root, 'profile', 'new', 9_000);
    const session = dirWithLogin(root, 'session', 'old', 1_000, 'a@example.com');
    const result = pullProfileIntoSession(
      { name: 'work', dir: profile, email: 'a@example.com' },
      session,
      scratch(root),
    );
    expect(result).toBe('pulled');
    expect(credentialFingerprint(session)).toBe(credentialFingerprint(profile));
  });

  it('does nothing when the lineages already match', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cas-sync-'));
    const profile = dirWithLogin(root, 'profile', 'same', 9_000);
    const session = dirWithLogin(root, 'session', 'same', 9_000);
    expect(pullProfileIntoSession({ name: 'work', dir: profile }, session, scratch(root))).toBe('skipped');
  });

  it('reports busy when the PROFILE is mid-refresh, and copies nothing', () => {
    // The snapshot is taken under the profile's own lock, because Claude's
    // credential writes are not guaranteed atomic and half a login must never
    // reach a running session.
    const root = mkdtempSync(path.join(tmpdir(), 'cas-sync-'));
    const profile = dirWithLogin(root, 'profile', 'new', 9_000);
    const session = dirWithLogin(root, 'session', 'old', 1_000, 'a@example.com');
    mkdirSync(path.join(profile, '.oauth_refresh.lock'), { recursive: true });
    expect(
      pullProfileIntoSession({ name: 'work', dir: profile, email: 'a@example.com' }, session, scratch(root)),
    ).toBe('busy');
    expect(credentialFingerprint(session)).not.toBe(credentialFingerprint(profile));
  });

  it('reports busy instead of waiting when a refresh holds the lock', () => {
    // A busy lock means a refresh is mid-write, which is exactly when to come
    // back next tick. This runs on the poll that relays the session's screen,
    // so waiting here would visibly freeze the terminal.
    const root = mkdtempSync(path.join(tmpdir(), 'cas-sync-'));
    const profile = dirWithLogin(root, 'profile', 'new', 9_000);
    const session = dirWithLogin(root, 'session', 'old', 1_000, 'a@example.com');
    mkdirSync(path.join(session, '.oauth_refresh.lock'), { recursive: true });
    expect(
      pullProfileIntoSession({ name: 'work', dir: profile, email: 'a@example.com' }, session, scratch(root)),
    ).toBe('busy');
    // And nothing was written under the busy lock.
    expect(credentialFingerprint(session)).not.toBe(credentialFingerprint(profile));
  });

  it('leaves a login somebody signed in with alone, when it took the refused one\'s place meanwhile', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cas-sync-'));
    const profile = dirWithLogin(root, 'profile', 'stored', 5_000);
    const session = dirWithLogin(root, 'session', 'refused', 9_000, 'a@example.com');
    const refused = credentialFingerprint(session);
    // /login, while the refused copy was being asked about.
    dirWithLogin(root, 'session', 'signed-in-again', 9_500);
    const account = { name: 'work', dir: profile, email: 'a@example.com' };
    expect(await pullProfileIntoSessionAsync(account, session, scratch(root), { refused })).toBe('skipped');
    expect(credentialFingerprint(session)).not.toBe(credentialFingerprint(profile));
  });

  it("does not carry in an account's login known to be refused, though it expires later than the session's", async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cas-sync-'));
    const profile = dirWithLogin(root, 'profile', 'revoked', 9_000);
    const session = dirWithLogin(root, 'session', 'working', 5_000, 'a@example.com');
    const ctx = scratch(root);
    rememberDeadLogin(credentialFileFingerprint(profile), 'Refresh token not found or invalid', ctx);
    const account = { name: 'work', dir: profile, email: 'a@example.com' };
    const before = credentialFingerprint(session);
    expect(await pullProfileIntoSessionAsync(account, session, ctx)).toBe('skipped');
    expect(pullProfileIntoSession(account, session, ctx)).toBe('skipped');
    expect(credentialFingerprint(session)).toBe(before);
  });

  it("carries the account's login over a session copy the token endpoint just refused, however long it says it has", async () => {
    // Claude was refused with this session's copy and the token endpoint
    // refused to renew it, while the account's stored login is another one
    // that works. The dead copy's later expiry must not keep the working one out.
    const root = mkdtempSync(path.join(tmpdir(), 'cas-sync-'));
    const profile = dirWithLogin(root, 'profile', 'working', 5_000);
    const session = dirWithLogin(root, 'session', 'refused', 9_000, 'a@example.com');
    const account = { name: 'work', dir: profile, email: 'a@example.com' };
    expect(await pullProfileIntoSessionAsync(account, session, scratch(root), { refused: credentialFingerprint(session) })).toBe(
      'pulled',
    );
    expect(credentialFingerprint(session)).toBe(credentialFingerprint(profile));
  });

  it('does the same on timers for a running session, by the same rules', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cas-sync-'));
    const profile = dirWithLogin(root, 'profile', 'new', 9_000);
    const session = dirWithLogin(root, 'session', 'old', 1_000, 'a@example.com');
    const account = { name: 'work', dir: profile, email: 'a@example.com' };
    mkdirSync(path.join(session, '.oauth_refresh.lock'), { recursive: true });
    expect(await pullProfileIntoSessionAsync(account, session, scratch(root))).toBe('busy');
    expect(credentialFingerprint(session)).not.toBe(credentialFingerprint(profile));
    rmSync(path.join(session, '.oauth_refresh.lock'), { recursive: true, force: true });
    expect(await pullProfileIntoSessionAsync(account, session, scratch(root))).toBe('pulled');
    expect(credentialFingerprint(session)).toBe(credentialFingerprint(profile));
    expect(await pullProfileIntoSessionAsync(account, session, scratch(root))).toBe('skipped');
  });
});

describe('recovering a dead profile login from a live session', () => {
  function home(): { root: string; c: { env: Record<string, string> } } {
    const root = mkdtempSync(path.join(tmpdir(), 'cas-recover-'));
    return { root, c: { env: { CLAUDE_AUTO_SWITCH_HOME: root } } };
  }

  it('adopts the live session copy when its identity matches the account', () => {
    const { root, c } = home();
    const profile = dirWithLogin(root, 'profile', 'dead', 1);
    const live = dirWithLogin(root, 'live-session', 'fresh', 9_000, 'a@example.com');
    takeLease('work', live, c);
    const result = recoverLoginFromLiveSession(
      { name: 'work', dir: profile, email: 'a@example.com' },
      null,
      c,
    );
    expect(result.recovered).toBe(true);
    expect(result.fromPid).toBe(process.pid);
    expect(credentialFingerprint(profile)).toBe(credentialFingerprint(live));
  });

  it('refuses a live session signed in as somebody else, whatever the lease says', () => {
    // Leases have lied before: a contaminated session carried another account's
    // login under the right lease. The session's own recorded identity decides.
    const { root, c } = home();
    const profile = dirWithLogin(root, 'profile', 'dead', 1);
    const live = dirWithLogin(root, 'live-session', 'stolen', 9_000, 'thief@example.com');
    takeLease('work', live, c);
    const before = credentialFingerprint(profile);
    expect(
      recoverLoginFromLiveSession({ name: 'work', dir: profile, email: 'a@example.com' }, null, c)
        .recovered,
    ).toBe(false);
    expect(credentialFingerprint(profile)).toBe(before);
  });

  it('refuses when the account has no registered address to verify against', () => {
    const { root, c } = home();
    const profile = dirWithLogin(root, 'profile', 'dead', 1);
    const live = dirWithLogin(root, 'live-session', 'fresh', 9_000, 'a@example.com');
    takeLease('work', live, c);
    expect(recoverLoginFromLiveSession({ name: 'work', dir: profile }, null, c).recovered).toBe(
      false,
    );
  });

  it('skips a live session that is mid-refresh rather than adopting half a write', () => {
    const { root, c } = home();
    const profile = dirWithLogin(root, 'profile', 'dead', 1);
    const live = dirWithLogin(root, 'live-session', 'fresh', 9_000, 'a@example.com');
    mkdirSync(path.join(live, '.oauth_refresh.lock'), { recursive: true });
    takeLease('work', live, c);
    const before = credentialFingerprint(profile);
    expect(
      recoverLoginFromLiveSession({ name: 'work', dir: profile, email: 'a@example.com' }, null, c)
        .recovered,
    ).toBe(false);
    expect(credentialFingerprint(profile)).toBe(before);
  });

  it('never calls the copy it adopts a working one, since nothing here asked Anthropic', () => {
    // An idle session's copy can be as dead as the profile's, which only the
    // check after this one finds out.
    const { root, c } = home();
    const profile = dirWithLogin(root, 'profile', 'dead', 1);
    const live = dirWithLogin(root, 'live-session', 'also-dead', 9_000, 'a@example.com');
    takeLease('work', live, c);
    expect(
      recoverLoginFromLiveSession({ name: 'work', dir: profile, email: 'a@example.com' }, null, c).recovered,
    ).toBe(true);
    const said = readCredentialEvents(10, c).map((e) => e.detail ?? '');
    expect(said).toHaveLength(1);
    expect(said[0]).not.toMatch(/working/);
  });

  it('never adopts from the session that is asking', () => {
    // The caller IS a session: adopting its own copy would "recover" the very
    // login that was just judged dead.
    const { root, c } = home();
    const profile = dirWithLogin(root, 'profile', 'dead', 1);
    const own = dirWithLogin(root, 'own-session', 'fresh', 9_000, 'a@example.com');
    takeLease('work', own, c);
    expect(
      recoverLoginFromLiveSession({ name: 'work', dir: profile, email: 'a@example.com' }, own, c)
        .recovered,
    ).toBe(false);
  });
});

describe('the MCP logins in the stores a login is carried between', () => {
  const mcp = (n: number) => ({
    'notion|1': { accessToken: `mcp-access-fake-${n}`, refreshToken: `mcp-refresh-fake-${n}` },
  });
  const login = (token: string, expiresAt: number, mcpOAuth?: unknown): string =>
    JSON.stringify({
      claudeAiOauth: { accessToken: `at-${token}`, refreshToken: `rt-${token}`, expiresAt },
      ...(mcpOAuth === undefined ? {} : { mcpOAuth }),
    });
  const put = (root: string, name: string, text: string | null, email?: string): string => {
    const dir = path.join(root, name);
    mkdirSync(dir, { recursive: true });
    if (text !== null) writeFileSync(credentialPath(dir), text);
    if (email)
      writeFileSync(
        path.join(dir, '.claude.json'),
        JSON.stringify({ oauthAccount: { emailAddress: email } }),
      );
    return dir;
  };
  const textOf = (dir: string): string => readFileSync(credentialPath(dir), 'utf8');
  const scratch = (root: string) => ({ env: { CLAUDE_AUTO_SWITCH_HOME: root } });

  it('keeps the running session its own when a renewal made elsewhere is carried into it', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cas-sync-mcp-'));
    const profile = put(root, 'profile', login('new', 9_000, mcp(2)));
    const session = put(root, 'session', login('old', 1_000, mcp(1)), 'a@example.com');

    const result = pullProfileIntoSession(
      { name: 'work', dir: profile, email: 'a@example.com' },
      session,
      scratch(root),
    );

    expect(result).toBe('pulled');
    expect(textOf(session)).toBe(login('new', 9_000, mcp(1)));
    expect(textOf(profile)).toBe(login('new', 9_000, mcp(2)));
  });

  it('does the same on timers for a running session', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cas-sync-mcp-'));
    const profile = put(root, 'profile', login('new', 9_000, mcp(2)));
    const session = put(root, 'session', login('old', 1_000, mcp(1)), 'a@example.com');

    const result = await pullProfileIntoSessionAsync(
      { name: 'work', dir: profile, email: 'a@example.com' },
      session,
      scratch(root),
    );

    expect(result).toBe('pulled');
    expect(textOf(session)).toBe(login('new', 9_000, mcp(1)));
  });

  it('keeps a session whose Claude signed out its own, too', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cas-sync-mcp-'));
    const profile = put(root, 'profile', login('new', 9_000, mcp(2)));
    const signedOut = JSON.stringify({
      claudeAiOauth: { accessToken: '', refreshToken: '' },
      mcpOAuth: mcp(1),
    });
    const session = put(root, 'session', signedOut, 'a@example.com');

    expect(
      pullProfileIntoSession(
        { name: 'work', dir: profile, email: 'a@example.com' },
        session,
        scratch(root),
      ),
    ).toBe('pulled');

    expect(textOf(session)).toBe(login('new', 9_000, mcp(1)));
  });

  it('starts a session that holds no login at all from the profile whole', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cas-sync-mcp-'));
    const profile = put(root, 'profile', login('new', 9_000, mcp(2)));
    const session = put(root, 'session', null, 'a@example.com');

    expect(
      pullProfileIntoSession(
        { name: 'work', dir: profile, email: 'a@example.com' },
        session,
        scratch(root),
      ),
    ).toBe('pulled');

    expect(textOf(session)).toBe(login('new', 9_000, mcp(2)));
  });

  it("keeps the profile its own when a live session's login is adopted in place of its dead one", () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cas-sync-mcp-'));
    const profile = put(root, 'profile', login('dead', 1, mcp(1)));
    const live = put(root, 'live-session', login('fresh', 9_000, mcp(2)), 'a@example.com');
    takeLease('work', live, scratch(root));

    const result = recoverLoginFromLiveSession(
      { name: 'work', dir: profile, email: 'a@example.com' },
      null,
      scratch(root),
    );

    expect(result.recovered).toBe(true);
    expect(textOf(profile)).toBe(login('fresh', 9_000, mcp(1)));
    expect(textOf(live)).toBe(login('fresh', 9_000, mcp(2)));
  });
});

describe('what a session holds of a login that its own account does not', () => {
  const login = (refresh: string, expiresAt: number): string =>
    JSON.stringify({ claudeAiOauth: { accessToken: `a-${refresh}`, refreshToken: refresh, expiresAt } });
  /** The account's folder holding `stored` and the session's `own`, null for no login, and what is not home of it. */
  const folders = (stored: string | null, own: string | null) => {
    const root = mkdtempSync(path.join(tmpdir(), 'cas-not-home-'));
    const ctx = { env: { CLAUDE_AUTO_SWITCH_HOME: root, HOME: root, USERPROFILE: root } };
    const [dir, session] = ['account', 'session'].map((name) => path.join(root, name)) as [string, string];
    for (const [at, text] of [[dir, stored], [session, own]] as const) {
      mkdirSync(at, { recursive: true });
      if (text !== null) writeFileSync(credentialPath(at), text);
    }
    const left = () => runBlocking(loginNotHomeSteps({ name: 'work', dir }, session, ctx, keychainBlocking));
    return { ctx, session, left };
  };

  it('is nothing where both hold the same login, and where the session holds none', () => {
    expect(folders(login('r-1', 9_000), login('r-1', 9_000)).left()).toBeNull();
    expect(folders(login('r-1', 9_000), null).left()).toBeNull();
    expect(folders(null, JSON.stringify({ claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0 } })).left()).toBeNull();
  });

  it('is its own login, naming the one it takes the place of', () => {
    const own = login('r-2', 9_000);
    expect(folders(login('r-1', 1_000), own).left()).toEqual({ retired: sha256Fingerprint('r-1'), login: own });
    expect(folders(null, own).left()).toEqual({ retired: null, login: own });
  });

  it('is not a login older than the one its account holds, nor one refused since', () => {
    // Kept beside a newer one, and naming it as the one it retired, it would be saved over that.
    expect(folders(login('r-3', 9_000), login('r-1', 1_000)).left()).toBeNull();
    const f = folders(login('r-1', 1_000), login('r-2', 9_000));
    rememberDeadLogin(sha256Fingerprint(login('r-2', 9_000)), 'refused', f.ctx);
    expect(f.left()).toBeNull();
  });

  it('is the renewal still kept beside its login, until the account holds one as new', () => {
    const [first, renewed] = [login('r-1', 1_000), login('r-2', 9_000)];
    const f = folders(first, first);
    keepRenewal(f.session, renewed, sha256Fingerprint('r-1'));
    expect(f.left()).toEqual({ retired: sha256Fingerprint('r-1'), login: renewed });
    forgetKeptRenewal(f.session);
    expect(f.left()).toBeNull();
    // Then not the login it retired either, though that says it has longer left.
    for (const own of [first, login('r-1', 99_000)]) {
      const taken = folders(renewed, own);
      keepRenewal(taken.session, renewed, sha256Fingerprint('r-1'));
      expect(taken.left()).toBeNull();
    }
  });
});
