import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** The folder whose next saves of A's renewed login fail, and how many of them; and what is asked as each one is made anywhere. */
const failing = vi.hoisted(() => ({ dir: '', times: 0, onSave: (_dir: string): void => undefined }));
vi.mock('../../src/accounts/credential-storage.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/accounts/credential-storage.js')>();
  return {
    ...real,
    *writeCredentialSteps(...[file, text, io]: Parameters<typeof real.writeCredentialSteps>) {
      const what = typeof text === 'string' ? text : text(null);
      if (what.includes('a-A3')) {
        failing.onSave(path.dirname(file));
        if (path.dirname(file) === failing.dir && failing.times > 0) {
          failing.times -= 1;
          throw new Error('the store refused the write');
        }
      }
      return yield* real.writeCredentialSteps(file, text, io);
    },
  };
});

import type { CliContext } from '../../src/context.js';
import { runCommand } from '../../src/commands/run.js';
import { readCredentialEvents } from '../../src/accounts/credential-log.js';
import { KEPT_RENEWAL_FILE } from '../../src/accounts/kept-renewal.js';
import { configHome } from '../../src/config/paths.js';
import { readEventRecords } from '../../src/events/log.js';
import { sessionDirFor } from '../../src/session/session-dir.js';
import { writeSwitchRequest } from '../../src/state/switch-request.js';
import { sha256Fingerprint } from '../../src/util/fingerprint.js';
import { forgetTheFake, loginIn, loginServer, onA, signIn, typeable } from './login-server.js';
import { PTY_AVAILABLE, launches, waitFor } from './typeable-claude.js';

/**
 * A renewal retires the login it renews, so what it brought back is the only
 * login of that account that works. Kept in the session's folder when its save
 * failed, or saved there and nowhere else, it has to be in its own account's
 * folder before another account's login takes its place.
 */
describe.skipIf(!PTY_AVAILABLE && !process.env.CI)('a renewed login only the session holds, when the session moves', () => {
  let end: () => Promise<unknown> = async () => undefined;
  afterEach(async () => {
    Object.assign(failing, { times: 0, onSave: () => undefined });
    await end();
    forgetTheFake();
  }, 60_000);

  /** A session on A whose login was renewed: A3 is what works, in the kept file or in the session's own login. */
  const renewed = async (where: 'kept' | 'saved', hours = 9) => {
    let dir = '';
    const s = await onA('kept-move', ['A', 'B'], loginServer(), (runsLog) => {
      dir = path.dirname(runsLog);
      return {
        ...typeable(runsLog, ''),
        FAKE_CLAUDE_REFUSE_AFTER_MS: '',
        FAKE_CLAUDE_EXIT_WHEN: path.join(dir, 'end-now'),
        FAKE_CLAUDE_IDLE_MS: '60000',
      };
    }, { moveLockWaitMs: 1_000 });
    const running = runCommand(s.context, []);
    end = () => {
      writeFileSync(path.join(dir, 'end-now'), '');
      return running;
    };
    await waitFor('the launch', s.log, (log) => launches(log).length === 1);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const session = sessionDirFor(process.pid, s.context.ctx);
    signIn(s.dirs.B!, 'B', { hours: 2 });
    const login = JSON.stringify({
      account: 'A',
      claudeAiOauth: { accessToken: 'a-A3', refreshToken: 'r-A3', expiresAt: Date.now() + hours * 3_600_000 },
    });
    if (where === 'saved') writeFileSync(path.join(session, '.credentials.json'), login);
    else writeFileSync(path.join(session, KEPT_RENEWAL_FILE), JSON.stringify({ retired: sha256Fingerprint('r-A'), login }));
    const move = (how: 'seamless' | 'restart'): void => writeSwitchRequest('B', Date.now(), how, s.context.ctx, process.pid);
    const moved = (): Promise<unknown> =>
      waitFor('the move', () => loginIn(session).claudeAiOauth.accessToken, (token) => token === 'a-B', 15_000);
    return { ...s, session, move, moved };
  };
  const logged = (context: CliContext): string[] => readEventRecords(configHome(context.ctx)).map((e) => e.msg);
  /** What the event log says of a login that could not be taken home, each time it was said. */
  const notHome = (context: CliContext): string[] =>
    logged(context).filter((msg) => msg.includes('could not be taken home to "A"'));
  /** Whether `dir` holds A's renewed login, as its login or kept beside it. */
  const holdsIt = (dir: string): boolean =>
    [KEPT_RENEWAL_FILE, '.credentials.json'].some((name) => {
      const file = path.join(dir, name);
      return existsSync(file) && readFileSync(file, 'utf8').includes('a-A3');
    });

  for (const [where, into, times, how] of [
    ['kept', 'session', 1, 'seamless'],
    ['kept', 'session', 1, 'restart'],
    ['kept', 'session', Infinity, 'restart'],
    ['kept', 'home', 1, 'seamless'],
    ['kept', 'home', 1, 'restart'],
    ['kept', 'home', Infinity, 'restart'],
    ['saved', 'home', 1, 'seamless'],
    ['saved', 'home', 1, 'restart'],
    ['saved', 'home', Infinity, 'restart'],
  ] as const) {
    const fails = `${into === 'home' ? "A's own folder" : "the session's folder"} refuses it ${times === 1 ? 'once' : 'for good'}`;
    it(`goes home from ${where === 'kept' ? 'its kept file' : 'its login'} when ${fails}, moved ${how === 'restart' ? 'by a relaunch' : 'in place'}`, { timeout: 60_000 }, async () => {
      const s = await renewed(where);
      Object.assign(failing, { dir: into === 'home' ? s.dirs.A! : s.session, times });
      s.move(how);
      await s.moved();
      // Nothing of A's is left where B's login is.
      expect(existsSync(path.join(s.session, KEPT_RENEWAL_FILE))).toBe(false);
      expect(holdsIt(s.dirs.A!)).toBe(true);
      if (into === 'home') expect(notHome(s.context)).toHaveLength(1);
      await end();
      expect(holdsIt(s.dirs.A!)).toBe(true);
      expect(loginIn(s.dirs.B!).claudeAiOauth.accessToken).toBe('a-B');
    });
  }

  for (const where of ['kept', 'saved'] as const) {
    it(`holds up a move in place from ${where === 'kept' ? 'its kept file' : 'its login'} for as long as A's own folder refuses it, and is kept there`, { timeout: 60_000 }, async () => {
      const s = await renewed(where);
      Object.assign(failing, { dir: s.dirs.A!, times: Infinity });
      s.move('seamless');
      await waitFor('the word of it', () => notHome(s.context), (all) => all.length > 0);
      expect(holdsIt(s.dirs.A!)).toBe(true);
      const waiting = () =>
        logged(s.context).filter((msg) => msg.startsWith('the move to "B" is waiting: "A" did not take this session\'s login,'));
      await waitFor('why it waits', waiting, (all) => all.length > 0);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      // Each said once, however often it is tried.
      expect([notHome(s.context).length, waiting().length]).toEqual([1, 1]);
      expect(loginIn(s.session).claudeAiOauth.accessToken).toBe('a-A3');
      // Moved as soon as it is taken.
      failing.times = 0;
      await s.moved();
      expect(loginIn(s.dirs.A!).claudeAiOauth.accessToken).toBe('a-A3');
      await end();
      expect(loginIn(s.dirs.B!).claudeAiOauth.accessToken).toBe('a-B');
    });
  }

  const atHome = (dir: string) => waitFor('it to be home', () => loginIn(dir).claudeAiOauth.accessToken, (token) => token === 'a-A3', 15_000);

  it("goes home from its kept file while the session's folder refuses it, and the move in place waits for that", { timeout: 60_000 }, async () => {
    const s = await renewed('kept');
    Object.assign(failing, { dir: s.session, times: Infinity });
    s.move('seamless');
    await atHome(s.dirs.A!);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    // Not moved: a folder that takes no login would be left with none.
    expect(loginIn(s.session).claudeAiOauth.accessToken).toBe('a-A');
    // Nor is the login it retired offered to its account at every try.
    expect(readCredentialEvents(300, s.context.ctx).filter((e) => e.kind === 'refused')).toEqual([]);
    failing.times = 0;
    await s.moved();
    expect(existsSync(path.join(s.session, KEPT_RENEWAL_FILE))).toBe(false);
    await end();
    expect(loginIn(s.dirs.A!).claudeAiOauth.accessToken).toBe('a-A3');
    expect(loginIn(s.dirs.B!).claudeAiOauth.accessToken).toBe('a-B');
  });

  it('goes home, and stays there, though the login it retired says it has longer left', { timeout: 60_000 }, async () => {
    const s = await renewed('kept', 4);
    Object.assign(failing, { dir: s.session, times: Infinity });
    s.move('seamless');
    await atHome(s.dirs.A!);
    await end();
    expect(loginIn(s.dirs.A!).claudeAiOauth.accessToken).toBe('a-A3');
  });

  it("keeps its file until A's own folder has taken it", { timeout: 60_000 }, async () => {
    const s = await renewed('kept');
    const stillKept: boolean[] = [];
    failing.onSave = (dir) => {
      if (dir === s.dirs.A) stillKept.push(existsSync(path.join(s.session, KEPT_RENEWAL_FILE)));
    };
    s.move('restart');
    await s.moved();
    expect(stillKept).toEqual([true]);
    expect(loginIn(s.dirs.A!).claudeAiOauth.accessToken).toBe('a-A3');
  });

  it('is not put in the folder of an account the session is not signed in as', { timeout: 60_000 }, async () => {
    const s = await renewed('kept');
    writeFileSync(
      path.join(s.session, '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: 'c@example.com', accountUuid: 'uuid-C' }, userID: 'user-C' }),
    );
    s.move('restart');
    await s.moved();
    expect(holdsIt(s.dirs.A!)).toBe(false);
    expect(existsSync(path.join(s.session, KEPT_RENEWAL_FILE))).toBe(false);
  });

  it("is kept in A's own folder when the session ends and that refuses it", { timeout: 60_000 }, async () => {
    const s = await renewed('saved');
    Object.assign(failing, { dir: s.dirs.A!, times: Infinity });
    await end();
    expect(holdsIt(s.dirs.A!)).toBe(true);
    expect(notHome(s.context)).toHaveLength(1);
  });

  it("is said to be lost when A's own folder takes it in no way, and still never goes in as B's", { timeout: 60_000 }, async () => {
    const s = await renewed('kept');
    Object.assign(failing, { dir: s.dirs.A!, times: Infinity });
    // Nor can anything be written under that name.
    mkdirSync(path.join(s.dirs.A!, KEPT_RENEWAL_FILE));
    s.move('restart');
    await s.moved();
    expect(notHome(s.context)).toEqual([expect.stringMatching(/took no file either/)]);
    expect(existsSync(path.join(s.session, KEPT_RENEWAL_FILE))).toBe(false);
    await end();
    expect(loginIn(s.dirs.B!).claudeAiOauth.accessToken).toBe('a-B');
  });
});
