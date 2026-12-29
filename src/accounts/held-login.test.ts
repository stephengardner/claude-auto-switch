import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { renewHeldLogin } from './held-login.js';
import { loginWasRejected } from './account-login.js';
import { pullProfileIntoSessionAsync } from './credential-sync.js';
import { credentialFingerprint, credentialPath } from './credential-vault.js';
import { CREDENTIALS_LOCK_DIR } from '../claude/locks.js';
import { refreshCredentialIfExpired, type RefreshOutcome } from '../usage/oauth-refresh.js';
import { sha256Fingerprint } from '../util/fingerprint.js';

/** An account and `sessions` running on it, every one of them holding the login it started with. */
function scene(sessions: number) {
  const root = mkdtempSync(path.join(tmpdir(), 'cas-held-'));
  const ctx = { env: { CLAUDE_AUTO_SWITCH_HOME: path.join(root, 'home') } };
  const folder = (name: string, extra: Record<string, unknown> = {}): string => {
    const dir = path.join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      credentialPath(dir),
      JSON.stringify({
        claudeAiOauth: { accessToken: 'at-1', refreshToken: 'rt-1', expiresAt: Date.now() + 3_600_000 },
        ...extra,
      }),
    );
    return dir;
  };
  const account = { name: 'work', dir: folder('profile') };
  // Each session keeps MCP sign-ins of its own, so its file reads differently.
  const dirs = Array.from({ length: sessions }, (_, i) =>
    folder(`session-${i}`, { mcpOAuth: { [`server-${i}`]: { accessToken: `mcp-${i}` } } }),
  );
  const sent: string[] = [];
  /** The token endpoint, where a refresh token works once. */
  let refuse = false;
  let onSent = (): void => {};
  const fetchImpl = ((_url: string, init: RequestInit) => {
    const { refresh_token: token } = JSON.parse(String(init.body)) as { refresh_token: string };
    const spent = refuse || sent.includes(token);
    sent.push(token);
    onSent();
    const body = spent
      ? { error: 'invalid_grant', error_description: 'Refresh token not found or invalid' }
      : { access_token: `at-of-${token}`, refresh_token: `after-${token}`, expires_in: 28_800 };
    return Promise.resolve(new Response(JSON.stringify(body), { status: spent ? 400 : 200 }));
  }) as typeof fetch;
  const rejected = sha256Fingerprint('at-1');
  const renewStored = (): Promise<RefreshOutcome> =>
    refreshCredentialIfExpired(account.dir, { ctx, fetchImpl, lockWaitMs: 0, renewRejected: rejected });
  return {
    ctx,
    account,
    dirs,
    sent,
    refuseAll: () => {
      refuse = true;
    },
    onSent: (act: () => void) => {
      onSent = act;
    },
    renew: (dir: string, stillOn = true) =>
      renewHeldLogin(account, dir, { ctx, rejected, renewStored, stillOn: () => stillOn }),
  };
}

describe('renewing a login a session and its account both hold', () => {
  it('sends it once for two sessions refused at the same moment, and both go on with what it brought', async () => {
    const s = scene(2);
    const [one, two] = s.dirs as [string, string];

    // As a session does: again while something holds the login, and the
    // account's newer one carried in once the two hold different logins.
    const settle = async (dir: string): Promise<void> => {
      let outcome = await s.renew(dir);
      while (outcome.status === 'busy') {
        await new Promise((resolve) => setTimeout(resolve, 20));
        outcome = await s.renew(dir);
      }
      if (outcome.status === 'apart') await pullProfileIntoSessionAsync(s.account, dir, s.ctx);
    };

    await Promise.all([settle(one), settle(two)]);

    expect(s.sent).toEqual(['rt-1']);
    const renewed = credentialFingerprint(s.account.dir);
    expect(renewed).toBe(sha256Fingerprint('after-rt-1'));
    expect([credentialFingerprint(one), credentialFingerprint(two)]).toEqual([renewed, renewed]);
    // Each keeps the MCP sign-ins that are its own.
    expect(JSON.parse(readFileSync(credentialPath(two), 'utf8'))).toMatchObject({
      mcpOAuth: { 'server-1': { accessToken: 'mcp-1' } },
    });
  });

  it('sends nothing while another holder of the account renews it, and says to try again', async () => {
    const s = scene(1);
    mkdirSync(path.join(s.account.dir, CREDENTIALS_LOCK_DIR));
    expect((await s.renew(s.dirs[0]!)).status).toBe('busy');
    expect(s.sent).toEqual([]);
  });

  it('writes a refusal down for both copies, however differently they are written out', async () => {
    const s = scene(1);
    s.refuseAll();
    expect((await s.renew(s.dirs[0]!)).status).toBe('needs-login');
    expect(loginWasRejected(s.account.dir, s.ctx)).toBe(true);
    expect(loginWasRejected(s.dirs[0]!, s.ctx)).toBe(true);
  });

  it('keeps what it brought for the account, and leaves a session that has moved off it alone', async () => {
    const s = scene(1);
    const before = readFileSync(credentialPath(s.dirs[0]!), 'utf8');
    expect((await s.renew(s.dirs[0]!, false)).status).toBe('unavailable');
    expect(credentialFingerprint(s.account.dir)).toBe(sha256Fingerprint('after-rt-1'));
    expect(readFileSync(credentialPath(s.dirs[0]!), 'utf8')).toBe(before);
  });

  it('leaves a login signed in with here while the renewal was under way alone', async () => {
    const s = scene(1);
    const dir = s.dirs[0]!;
    const signedIn = JSON.stringify({ claudeAiOauth: { accessToken: 'at-new', refreshToken: 'rt-new', expiresAt: Date.now() + 9_000_000 } });
    s.onSent(() => writeFileSync(credentialPath(dir), signedIn));
    expect((await s.renew(dir)).status).toBe('not-needed');
    expect(readFileSync(credentialPath(dir), 'utf8')).toBe(signedIn);
    // What the renewal brought is the account's all the same.
    expect(credentialFingerprint(s.account.dir)).toBe(sha256Fingerprint('after-rt-1'));
  });

  it('writes no refusal down for a login signed in with here while the old one was being refused', async () => {
    const s = scene(1);
    const dir = s.dirs[0]!;
    s.refuseAll();
    s.onSent(() => writeFileSync(credentialPath(dir), JSON.stringify({ claudeAiOauth: { accessToken: 'at-new', refreshToken: 'rt-new' } })));
    expect((await s.renew(dir)).status).toBe('not-needed');
    expect(loginWasRejected(s.account.dir, s.ctx)).toBe(true);
    expect(loginWasRejected(dir, s.ctx)).toBe(false);
  });

  it('is not for a session holding another login than its account, nor for one replaced since the refusal', async () => {
    const s = scene(2);
    const [apart, replaced] = s.dirs as [string, string];
    const write = (dir: string, accessToken: string, refreshToken: string): void =>
      writeFileSync(
        credentialPath(dir),
        JSON.stringify({ claudeAiOauth: { accessToken, refreshToken, expiresAt: Date.now() + 3_600_000 } }),
      );
    write(apart, 'at-1', 'rt-other');
    write(replaced, 'at-2', 'rt-1');
    expect((await s.renew(apart)).status).toBe('apart');
    expect((await s.renew(replaced)).status).toBe('not-needed');
    expect(s.sent).toEqual([]);
  });
});
