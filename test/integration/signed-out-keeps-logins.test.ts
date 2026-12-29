import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, rmdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runCommand } from '../../src/commands/run.js';
import { setActive } from '../../src/state/active.js';
import { configHome } from '../../src/config/paths.js';
import { readSwitchEvents } from '../../src/events/switch-events.js';
import { hasWorkingLogin } from '../../src/accounts/account-login.js';
import { leasePath } from '../../src/session/lease.js';
import { sessionDirFor } from '../../src/session/session-dir.js';
import {
  EXPIRED,
  eventsOf,
  loginContext,
  loginIn,
  loginServer,
  newHome,
  refusedForLogin,
  signedInAccount,
  signIn,
  typeable,
} from './login-server.js';
import { FAKE_ENV, PTY_AVAILABLE, QUICK, dueLogin, freshUsage, launches, prompts, readLog, waitFor } from './typeable-claude.js';

/**
 * What a turn refused for its login must never cost, whoever else is on that
 * account: a login that works written over with one that does not, one login
 * renewed by two sessions, one account's login put under a session that has
 * moved to another, a session passed back and forth for ever.
 *
 * Real sessions in a pseudo-terminal against the fake claude, as in
 * signed-out-mid-session.test.ts. The other sessions are what they leave
 * behind: a login they saved, a lock they hold, an account they announced.
 */

const LOCK = '.oauth_refresh.lock';

describe.skipIf(!PTY_AVAILABLE && !process.env.CI)('a turn refused for its login, and the logins around it', () => {
  afterEach(() => {
    for (const name of [...FAKE_ENV, 'FAKE_CLAUDE_REFUSE_AS', 'FAKE_CLAUDE_SIGNED_OUT_SAYS']) delete process.env[name];
    vi.unstubAllGlobals();
  });

  it(
    'leaves a login another session saved in the account meanwhile alone, rather than save the refused one over it',
    { timeout: 60_000 },
    async () => {
      const { home, runsLog } = newHome('save');
      Object.assign(process.env, typeable(runsLog, 'A'));
      let signedOut = false;
      let dirA = '';
      const server = loginServer({
        // As this session gets ready to move onto B, another one on A saves
        // the login it holds, which works, in A's folder.
        onRenewal: (refresh) => {
          if (signedOut && refresh === 'refresh-B') signIn(dirA, 'A', { login: 'A2' });
        },
      });
      const context = { ...loginContext(home, server), carryOn: QUICK };
      dirA = await signedInAccount(context, home, 'A', 'a@example.com');
      const dirB = await signedInAccount(context, home, 'B', 'b@example.com');
      dueLogin(dirB, 'B');
      freshUsage(home, ['A', 'B']);
      setActive('A', context.ctx);
      setTimeout(() => {
        signedOut = true;
        server.signOut('A');
      }, 1_500);

      expect(await runCommand(context, [])).toBe(0);

      expect(prompts(readLog(runsLog)).map((p) => p.marker)).toEqual(['B']);
      expect(server.renewals).toContain('refresh-B');
      // The login that works is still A's, so A is still one to start on.
      expect(loginIn(dirA).claudeAiOauth.refreshToken).toBe('r-A2');
      expect(hasWorkingLogin(dirA, context.ctx)).toBe(true);
      // The history says why it moved, and it was not for want of room.
      expect(readSwitchEvents(configHome(context.ctx), 20).filter((e) => e.kind === 'moved')).toEqual([
        expect.objectContaining({ from: 'A', to: 'B', reason: 'login-refused' }),
      ]);
    },
  );

  it(
    'waits for the renewal another session is making of the same login, and never sends that login a second time',
    { timeout: 60_000 },
    async () => {
      const { home, runsLog } = newHome('one-renewal');
      Object.assign(process.env, typeable(runsLog, '', EXPIRED));
      const server = loginServer();
      server.rateLimit();
      const context = { ...loginContext(home, server), carryOn: QUICK };
      const dirA = await signedInAccount(context, home, 'A', 'a@example.com');
      await signedInAccount(context, home, 'B', 'b@example.com');
      freshUsage(home, ['A', 'B']);
      setActive('A', context.ctx);

      const running = runCommand(context, []);
      await waitFor('the launch', () => readLog(runsLog), (log) => launches(log).length === 1);
      // Another session on A was refused at the same moment, and is renewing
      // the login both hold, under A's own lock.
      mkdirSync(path.join(dirA, LOCK));
      setTimeout(() => {
        signIn(dirA, 'A', { login: 'A3', hours: 9 });
        rmdirSync(path.join(dirA, LOCK));
      }, 6_000);
      expect(await running).toBe(0);

      expect(server.renewals).toEqual([]);
      const log = readLog(runsLog);
      expect(launches(log).map((l) => l.marker)).toEqual(['A']);
      expect(prompts(log)).toEqual([expect.objectContaining({ marker: 'A', refused: false })]);
      expect(loginIn(sessionDirFor(process.pid, context.ctx)).claudeAiOauth.refreshToken).toBe('r-A3');
      expect(loginIn(dirA).claudeAiOauth.refreshToken).toBe('r-A3');
    },
  );

  it(
    "puts a renewal that comes back late in its own account, never under the session that has moved on",
    { timeout: 60_000 },
    async () => {
      const { home, runsLog } = newHome('late');
      // Not one that can be typed into, so it is carried on by a relaunch.
      Object.assign(process.env, refusedForLogin(runsLog, 'A', EXPIRED), { FAKE_CLAUDE_RESUMED_IDLE_MS: '9000' });
      // Longer than ccx waits for the check, and than it takes to relaunch.
      const server = loginServer({ renewalMs: 10_500 });
      server.rateLimit();
      const context = loginContext(home, server);
      const dirA = await signedInAccount(context, home, 'A', 'a@example.com');
      const dirB = await signedInAccount(context, home, 'B', 'b@example.com');
      freshUsage(home, ['A', 'B']);
      setActive('A', context.ctx);

      expect(await runCommand(context, ['--resume', '77777777-6666-4777-8888-999999999999'])).toBe(0);

      expect(launches(readLog(runsLog)).map((l) => l.marker)).toEqual(['A', 'B']);
      expect(server.renewals).toEqual(['r-A']);
      // The session ended on B's login, and each account holds its own, A the renewed one.
      expect(loginIn(sessionDirFor(process.pid, context.ctx)).account).toBe('B');
      expect(loginIn(dirB).claudeAiOauth.refreshToken).toBe('r-B');
      expect(loginIn(dirA).claudeAiOauth.refreshToken).toBe('r-A-next');
    },
  );

  it(
    'stays where it is when the renewal comes back just after the check gave up on it',
    { timeout: 60_000 },
    async () => {
      const { home, runsLog } = newHome('just-late');
      Object.assign(process.env, typeable(runsLog, '', EXPIRED));
      const server = loginServer({ renewalMs: 8_500 });
      server.rateLimit();
      const context = { ...loginContext(home, server), carryOn: QUICK };
      const dirA = await signedInAccount(context, home, 'A', 'a@example.com');
      await signedInAccount(context, home, 'B', 'b@example.com');
      freshUsage(home, ['A', 'B']);
      setActive('A', context.ctx);

      expect(await runCommand(context, [])).toBe(0);

      const log = readLog(runsLog);
      expect(launches(log).map((l) => l.marker)).toEqual(['A']);
      expect(prompts(log)).toEqual([expect.objectContaining({ marker: 'A', refused: false })]);
      expect(eventsOf(context, 'cap-relief')).toEqual([]);
      expect(eventsOf(context, 'signed-out-check').map((e) => e.data?.outcome)).toEqual(['unknown', 'replaced']);
      expect(server.renewals).toEqual(['r-A']);
      expect(loginIn(dirA).claudeAiOauth.refreshToken).toBe('r-A-next');
    },
  );

  it(
    'renews a login only the session still holds where it is, and brings it home to the account',
    { timeout: 60_000 },
    async () => {
      const { home, runsLog } = newHome('own');
      Object.assign(process.env, typeable(runsLog, '', EXPIRED));
      const server = loginServer();
      server.rateLimit();
      const context = { ...loginContext(home, server), carryOn: QUICK };
      const dirA = await signedInAccount(context, home, 'A', 'a@example.com');
      await signedInAccount(context, home, 'B', 'b@example.com');
      freshUsage(home, ['A', 'B']);
      setActive('A', context.ctx);

      const running = runCommand(context, []);
      await waitFor('the launch', () => readLog(runsLog), (log) => launches(log).length === 1);
      // The account holds an older login than its session does.
      signIn(dirA, 'A', { login: 'A0', hours: 1 });
      expect(await running).toBe(0);

      expect(prompts(readLog(runsLog))).toEqual([expect.objectContaining({ marker: 'A', refused: false })]);
      expect(server.renewals).toEqual(['r-A']);
      expect(loginIn(dirA).claudeAiOauth.refreshToken).toBe('r-A-next');
    },
  );

  it(
    "asks about the account's login when Claude emptied its own, before telling it to carry on there",
    { timeout: 60_000 },
    async () => {
      // Claude empties a login whose own renewal was refused, which leaves
      // the account's copy of that very login looking like a newer one.
      const { home, runsLog } = newHome('emptied');
      Object.assign(process.env, typeable(runsLog, 'A'));
      const server = loginServer();
      const context = { ...loginContext(home, server), carryOn: QUICK };
      const dirA = await signedInAccount(context, home, 'A', 'a@example.com');
      await signedInAccount(context, home, 'B', 'b@example.com');
      freshUsage(home, ['A', 'B']);
      setActive('A', context.ctx);
      setTimeout(() => {
        server.signOut('A');
        writeFileSync(
          path.join(sessionDirFor(process.pid, context.ctx), '.credentials.json'),
          JSON.stringify({ account: 'A', claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0 } }),
        );
      }, 2_300);

      expect(await runCommand(context, [])).toBe(0);

      const log = readLog(runsLog);
      expect(launches(log).map((l) => l.marker)).toEqual(['A']);
      expect(prompts(log)).toEqual([expect.objectContaining({ marker: 'B', refused: false })]);
      expect(hasWorkingLogin(dirA, context.ctx)).toBe(false);
      expect(eventsOf(context, 'cap-relief').map((e) => e.data)).toEqual([
        expect.objectContaining({ from: 'A', to: 'B', login: 'finished' }),
      ]);
    },
  );

  it(
    'moves once, and then stays, when nothing can be learned about any login: it is not passed back and forth',
    { timeout: 60_000 },
    async () => {
      const { home, runsLog } = newHome('loop');
      Object.assign(process.env, typeable(runsLog, 'A,B'), { FAKE_CLAUDE_IDLE_MS: '16000' });
      const server = loginServer();
      server.rateLimit();
      server.cutOff('A');
      server.cutOff('B');
      const context = { ...loginContext(home, server), carryOn: QUICK };
      const dirA = await signedInAccount(context, home, 'A');
      const dirB = await signedInAccount(context, home, 'B');
      freshUsage(home, ['A', 'B']);
      setActive('A', context.ctx);

      expect(await runCommand(context, [])).toBe(0);

      expect(eventsOf(context, 'cap-relief').map((e) => [e.data?.from, e.data?.to])).toEqual([['A', 'B']]);
      // Nor told to carry on over and over, in this Claude or a new one.
      expect(prompts(readLog(runsLog)).map((p) => p.marker)).toEqual(['B']);
      expect(launches(readLog(runsLog)).map((l) => l.marker)).toEqual(['A']);
      expect(eventsOf(context, 'signed-out-check').filter((e) => e.data?.stayed).map((e) => e.data?.account)).toContain('B');
      // And neither was held against: nothing said either is finished.
      expect(hasWorkingLogin(dirA, context.ctx)).toBe(true);
      expect(hasWorkingLogin(dirB, context.ctx)).toBe(true);
    },
  );

  it(
    'asks again later about the login it left, without renewing it under another session that is on it',
    { timeout: 60_000 },
    async () => {
      const { home, runsLog } = newHome('leased');
      Object.assign(process.env, typeable(runsLog, 'A'), { FAKE_CLAUDE_EXIT_DELAY_MS: '4000' });
      const server = loginServer();
      server.rateLimit();
      server.cutOff('A');
      const context = { ...loginContext(home, server), carryOn: QUICK, loginRecheckMs: 1_000 };
      const dirA = await signedInAccount(context, home, 'A');
      await signedInAccount(context, home, 'B');
      freshUsage(home, ['A', 'B']);
      setActive('A', context.ctx);
      // Another session, on A as well, in a process that is running.
      const other = path.join(home, 'other-session');
      mkdirSync(other, { recursive: true });
      signIn(other, 'A');
      const announce = (): void => {
        const file = leasePath('A', context.ctx, process.ppid);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify({ account: 'A', pid: process.ppid, configDir: other, at: Date.now() }));
      };
      announce();

      const running = runCommand(context, []);
      await waitFor('the move', () => eventsOf(context, 'cap-relief'), (moves) => moves.length === 1);
      const before = server.renewals.filter((r) => r === 'r-A').length;
      // The usage endpoint answers again: A's token is turned away.
      announce();
      server.signOut('A');
      server.rateLimit(false);
      await waitFor(
        'the later look',
        () => eventsOf(context, 'signed-out-check'),
        (checks) => checks.some((e) => e.data?.attempt === 1),
      );
      expect(await running).toBe(0);

      expect(server.renewals.filter((r) => r === 'r-A')).toHaveLength(before);
      expect(hasWorkingLogin(dirA, context.ctx)).toBe(true);
      expect(existsSync(path.join(dirA, LOCK))).toBe(false);
    },
  );

  describe('with something else writing to the account a session is to leave', () => {
    const held = async (what: string) => {
      const { home, runsLog } = newHome(what);
      Object.assign(process.env, typeable(runsLog, 'A'), { FAKE_CLAUDE_REFUSE_AS: '' });
      const context = {
        ...loginContext(home, loginServer()),
        carryOn: QUICK,
        verifyCap: () => Promise.resolve('limited' as const),
      };
      const dirA = await signedInAccount(context, home, 'A', 'a@example.com');
      await signedInAccount(context, home, 'B', 'b@example.com');
      freshUsage(home, ['A', 'B']);
      setActive('A', context.ctx);
      const running = runCommand(context, []);
      await waitFor('the launch', () => readLog(runsLog), (log) => launches(log).length === 1);
      const moves = (): unknown[] => eventsOf(context, 'cap-relief').map((e) => [e.data?.from, e.data?.to]);
      const stored = (): unknown => loginIn(dirA).claudeAiOauth.refreshToken;
      return { context, lock: path.join(dirA, LOCK), running, moves, stored, log: () => readLog(runsLog) };
    };

    it('neither leaves a login only the session holds behind, nor saves it past the lock', { timeout: 60_000 }, async () => {
      const { context, lock, running, moves, stored, log } = await held('locked');
      // Its Claude renewed the login meanwhile.
      signIn(sessionDirFor(process.pid, context.ctx), 'A', { login: 'A7', hours: 9 });
      mkdirSync(lock);
      await new Promise((resolve) => setTimeout(resolve, 6_000));
      const whileLocked = { stored: stored(), moves: moves() };
      rmdirSync(lock);
      expect(await running).toBe(0);

      expect(whileLocked).toEqual({ stored: 'r-A', moves: [] });
      expect(stored()).toBe('r-A7');
      expect(moves()).toEqual([['A', 'B']]);
      expect(launches(log()).map((l) => l.marker)).toEqual(['A']);
    });

    it('waits for nothing when the account holds that very login, there being nothing to save', { timeout: 60_000 }, async () => {
      const { lock, running, moves, stored } = await held('same');
      mkdirSync(lock);
      try {
        await waitFor('the move', moves, (made) => made.length > 0);
        expect(existsSync(lock)).toBe(true);
      } finally {
        rmdirSync(lock);
      }
      expect(await running).toBe(0);

      expect(moves()).toEqual([['A', 'B']]);
      expect(stored()).toBe('r-A');
    });
  });
});
