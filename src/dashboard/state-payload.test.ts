import { describe, it, expect } from 'vitest';
import { toStatePayload, STATE_SCHEMA_VERSION } from './state-payload.js';
import type { DashboardAccount, DashboardSnapshot } from './render.js';

const NOW = Date.UTC(2026, 7, 16, 12, 0);
const HOUR = 3600_000;

function account(over: Partial<DashboardAccount> = {}): DashboardAccount {
  return {
    name: 'work',
    loggedIn: true,
    active: false,
    enabled: true,
    priority: 0,
    ...over,
  };
}

function snapshot(accounts: DashboardAccount[], over: Partial<DashboardSnapshot> = {}): DashboardSnapshot {
  return { accounts, events: [], now: NOW, refreshMs: 3000, ...over };
}

describe('the state another program reads', () => {
  it('carries a schema version and the build that produced it', () => {
    // A reader has to be able to tell old data from new, and to tell whether
    // the shape it was written against is the shape it is holding.
    const payload = toStatePayload(snapshot([account()], { version: '1.46.0' }));
    expect(payload.schemaVersion).toBe(STATE_SCHEMA_VERSION);
    expect(payload.ccxVersion).toBe('1.46.0');
    expect(payload.now).toBe(NOW);
  });

  it('answers "can I use this account" rather than only handing over numbers', () => {
    // The point of shipping the derived status. A consumer re-deriving this
    // from the raw windows would be reimplementing a rule this codebase has
    // already got wrong once: the table printed "ready" beside a window at
    // 100% while rotation refused to touch that account.
    const payload = toStatePayload(
      snapshot(
        [
          account({
            name: 'spent',
            usage: {
              fiveHour: 1,
              sevenDay: 0.2,
              fiveHourReset: NOW + 3 * HOUR,
              sevenDayReset: NOW + 40 * HOUR,
            },
          }),
        ],
        { model: 'fable' },
      ),
    );
    const [a] = payload.accounts;
    expect(a?.status.state).toBe('blocked');
    expect(a?.status.label).toBe('5h');
    expect(a?.status.until).toBe(NOW + 3 * HOUR);
  });

  it('names the model and when it returns, the same as the screen does', () => {
    const payload = toStatePayload(
      snapshot(
        [
          account({
            name: 'maxed',
            usage: {
              fiveHour: 0.05,
              sevenDay: 0.8,
              fiveHourReset: NOW + HOUR,
              sevenDayReset: NOW + 40 * HOUR,
              models: [{ name: 'Fable', utilization: 1, resetsAt: NOW + 10 * HOUR }],
            },
          }),
        ],
        { model: 'fable' },
      ),
    );
    const [a] = payload.accounts;
    expect(a?.status.label).toBe('fable');
    expect(a?.status.until).toBe(NOW + 10 * HOUR);
  });

  it('matches a model by what it IS, not by how it is spelled', () => {
    // The API calls the window `Fable`; a session names the same model
    // `claude-fable-5[1m]`. Compared as text those are different, and a spent
    // model would read as ready, which is the exact failure this whole status
    // rule exists to prevent.
    for (const spelling of ['fable', 'Fable', 'claude-fable-5', 'claude-fable-5[1m]']) {
      const payload = toStatePayload(
        snapshot(
          [
            account({
              usage: {
                fiveHour: 0.1,
                sevenDay: 0.2,
                models: [{ name: 'Fable', utilization: 1, resetsAt: NOW + 10 * HOUR }],
              },
            }),
          ],
          { model: spelling },
        ),
      );
      const status = payload.accounts[0]?.status;
      expect(status?.state, `spelled ${spelling}`).toBe('blocked');
      expect(status?.label, `spelled ${spelling}`).toBe('fable');
      expect(status?.until, `spelled ${spelling}`).toBe(NOW + 10 * HOUR);
    }
  });

  it('does not confuse a DIFFERENT model for the one in use', () => {
    // Fable spent while running Opus says nothing about this session, and
    // calling that blocked would be the mirror image of the same mistake.
    const payload = toStatePayload(
      snapshot(
        [
          account({
            usage: {
              fiveHour: 0.1,
              sevenDay: 0.2,
              models: [{ name: 'Fable', utilization: 1, resetsAt: NOW + 10 * HOUR }],
            },
          }),
        ],
        { model: 'claude-opus-5[1m]' },
      ),
    );
    expect(payload.accounts[0]?.status.state).toBe('ready');
  });

  it('lists EVERYTHING blocking, not only the one it names', () => {
    // The name answers "when can I use this"; the list answers "why". A UI
    // that wants to explain the wait needs both.
    const payload = toStatePayload(
      snapshot(
        [
          account({
            cappedUntil: NOW + 2 * HOUR,
            usage: { fiveHour: 1, sevenDay: 1, fiveHourReset: NOW + HOUR, sevenDayReset: NOW + 50 * HOUR },
          }),
        ],
        { model: 'fable' },
      ),
    );
    const labels = payload.accounts[0]?.status.blockedBy.map((c) => c.label);
    expect(labels).toEqual(['capped', '5h', 'week']);
    // And the wait is until the LAST one lifts, not the first.
    expect(payload.accounts[0]?.status.until).toBe(NOW + 50 * HOUR);
  });

  it('says plainly when an account is ready, disabled or signed out', () => {
    const payload = toStatePayload(
      snapshot([
        account({ name: 'fine' }),
        account({ name: 'off', enabled: false }),
        account({ name: 'out', loggedIn: false }),
      ]),
    );
    expect(payload.accounts.map((a) => a.status.state)).toEqual(['ready', 'disabled', 'logged-out']);
    expect(payload.accounts[0]?.status.until).toBeNull();
  });

  it('names the active account and what happens next', () => {
    const payload = toStatePayload(
      snapshot([account({ name: 'a' }), account({ name: 'b', active: true })], {
        model: 'fable',
        nextUp: 'staying here, on fable (92% left)',
      }),
    );
    expect(payload.active).toBe('b');
    expect(payload.preferredModel).toBe('fable');
    expect(payload.nextUp).toBe('staying here, on fable (92% left)');
  });

  it('uses null rather than leaving a field out when there is no answer', () => {
    // A reader should never have to tell "absent" from "unknown" for the
    // fields it always looks at.
    const payload = toStatePayload(snapshot([account()]));
    expect(payload.active).toBeNull();
    expect(payload.preferredModel).toBeNull();
    expect(payload.nextUp).toBeNull();
  });

  it('keeps its shape and its order, whatever the screen draws from the same snapshot', () => {
    // The screen sorts its rows and words the next move its own way. A reader
    // of `ccx state` was promised these fields, in the order ccx keeps the
    // accounts, and nothing the screen needs is allowed to leak into them.
    const payload = toStatePayload(
      snapshot(
        [
          account({
            name: 'spent',
            email: 'e',
            plan: 'max',
            cappedUntil: NOW + HOUR,
            usage: { fiveHour: 0, sevenDay: 1, sevenDayReset: NOW + HOUR },
          }),
          account({ name: 'next', active: true, pick: { rank: 1, runway: 1, binding: 'none' } }),
        ],
        {
          version: '2.4.0',
          model: 'opus',
          nextUp: 'over on next, on opus',
          whenOut: { account: 'next', words: 'next (a full 5-hour window)' },
          settings: { model: 'Opus only', order: 'longest run first' },
          sessions: [{ number: 1, where: 'api', account: 'next' }],
          events: ['09:00  session on next'],
        },
      ),
    );
    expect(Object.keys(payload)).toEqual([
      'schemaVersion',
      'ccxVersion',
      'now',
      'active',
      'preferredModel',
      'nextUp',
      'whenOut',
      'settings',
      'accounts',
      'sessions',
      'events',
    ]);
    expect(payload.accounts.map((a) => a.name)).toEqual(['spent', 'next']);
    expect(Object.keys(payload.accounts[0] ?? {})).toEqual([
      'name',
      'email',
      'plan',
      'loggedIn',
      'onHold',
      'enabled',
      'active',
      'priority',
      'tags',
      'pool',
      'cappedUntil',
      'usage',
      'runway',
      'heldBack',
      'pick',
      'status',
    ]);
    expect(Object.keys(payload.accounts[0]?.status ?? {})).toEqual(['state', 'label', 'until', 'blockedBy']);
    expect(payload.nextUp).toBe('over on next, on opus');
    expect(payload.events).toEqual(['09:00  session on next']);
    // The screen's words stay on the screen: the move as values, the settings
    // only as values (none were given here), and a session only with its pid.
    expect(payload.whenOut).toEqual({ account: 'next', model: null, changesModel: false });
    expect(payload.settings).toBeNull();
    expect(payload.sessions).toEqual([]);
  });

  it('survives an account with no usage read yet', () => {
    // First run, or a probe that has not happened. Unmeasured is not spent.
    const payload = toStatePayload(snapshot([account({ name: 'fresh' })]));
    expect(payload.accounts[0]?.status.state).toBe('ready');
    expect(payload.accounts[0]?.usage).toBeUndefined();
  });
});

describe('what the screen works out, as values', () => {
  const standing = {
    runway: 0.4,
    binding: 'weekly' as const,
    weeklyWindowsLeft: 0.4,
    weekLeft: 0.06,
    heldBack: true,
    worthMoving: true,
  };

  it('gives every account its folder, its runway, whether it is held back, and its place in the pick order', () => {
    const payload = toStatePayload(
      snapshot([
        account({
          name: 'tired',
          configDir: '/p/tired',
          loginCheckedAt: NOW - 1000,
          standing,
          pick: { rank: 2, runway: 0.4, binding: 'weekly', heldBack: { weekLeft: 0.06 } },
        }),
        account({ name: 'off', enabled: false, configDir: '/p/off', standing: { ...standing, heldBack: false } }),
      ]),
    );
    const [tired, off] = payload.accounts;
    expect(tired?.configDir).toBe('/p/tired');
    expect(tired?.loginCheckedAt).toBe(NOW - 1000);
    expect(tired?.runway).toEqual({
      windows: 0.4,
      binding: 'weekly',
      weeklyWindowsLeft: 0.4,
      weekLeft: 0.06,
      worthMoving: true,
    });
    expect(tired?.heldBack).toBe(true);
    expect(tired?.pick).toEqual({ rank: 2, binding: 'weekly' });
    // Not picked, but it still has a runway: a reader can see where it stands.
    expect(off?.pick).toBeNull();
    expect(off?.runway?.windows).toBe(0.4);
    expect(off?.heldBack).toBe(false);
  });

  it('says plainly when nothing was worked out for an account', () => {
    const [a] = toStatePayload(snapshot([account()])).accounts;
    expect(a?.runway).toBeNull();
    expect(a?.heldBack).toBe(false);
    expect(a?.pick).toBeNull();
    expect(a?.onHold).toBe(false);
    expect(a).not.toHaveProperty('configDir');
    expect(a).not.toHaveProperty('loginCheckedAt');
  });

  it('marks an account on hold as such', () => {
    const [a] = toStatePayload(snapshot([account({ loggedIn: false, onHold: true })])).accounts;
    expect(a?.onHold).toBe(true);
    expect(a?.status.state).toBe('on-hold');
  });

  it('carries the usage read time beside the numbers', () => {
    const [a] = toStatePayload(
      snapshot([account({ usage: { fiveHour: 0.2, sevenDay: 0.3, readAt: NOW - 60_000, windowCost: 0.2 } })]),
    ).accounts;
    expect(a?.usage?.readAt).toBe(NOW - 60_000);
    expect(a?.usage?.windowCost).toBe(0.2);
  });

  it('gives the move when one runs out as values, and none when there is nowhere to go', () => {
    const moving = toStatePayload(
      snapshot([account()], { whenOut: { account: 'solo', model: 'opus', changesModel: true, words: 'solo, on Opus instead' } }),
    );
    expect(moving.whenOut).toEqual({ account: 'solo', model: 'opus', changesModel: true });
    const stuck = toStatePayload(snapshot([account()], { whenOut: { words: 'every account is out of Fable' } }));
    expect(stuck.whenOut).toEqual({ account: null, model: null, changesModel: false });
    expect(toStatePayload(snapshot([account()])).whenOut).toBeNull();
  });

  it('gives the settings as values', () => {
    const settings = {
      accountOrder: 'smart' as const,
      modelPreference: ['opus', 'fable'],
      modelStrategy: 'model-first' as const,
      preferSameModel: true,
      holdBackAtPercent: 80,
      proactivePercent: null,
    };
    expect(toStatePayload(snapshot([account()], { rotation: settings })).settings).toEqual(settings);
  });

  it('lists the sessions running with what their leases say, one per process', () => {
    const payload = toStatePayload(
      snapshot([account()], {
        sessions: [
          { number: 1, where: 'api', account: 'work', pid: 120, cwd: '/w/api', configDir: '/s/120', lastSeen: NOW - 5 },
          { number: 2, where: '900', account: 'work', pid: 900, configDir: '/s/900' },
          // A session the snapshot cannot name by process is not one a reader can act on.
          { number: 3, where: 'x', account: 'work' },
        ],
      }),
    );
    expect(payload.sessions).toEqual([
      { pid: 120, account: 'work', cwd: '/w/api', configDir: '/s/120', lastSeen: NOW - 5 },
      { pid: 900, account: 'work', configDir: '/s/900' },
    ]);
  });
});

describe('the address in the state', () => {
  it('publishes an unchecked claim apart from `email`, beside it in order, and only where there is one', () => {
    const payload = toStatePayload(
      snapshot([
        account({ name: 'out', loggedIn: false, claimedEmail: 'claimed@x' }),
        account({ name: 'in', email: 'live@x' }),
      ]),
    );
    const [out, signedIn] = payload.accounts;
    expect(out).not.toHaveProperty('email');
    expect(out?.claimedEmail).toBe('claimed@x');
    expect(Object.keys(out ?? {}).slice(0, 3)).toEqual(['name', 'claimedEmail', 'loggedIn']);
    expect(signedIn?.email).toBe('live@x');
    expect(signedIn).not.toHaveProperty('claimedEmail');
  });
});

describe('tags in the state', () => {
  it('gives every account its tags, an empty list for one without', () => {
    const payload = toStatePayload(snapshot([account({ name: 'lent', tags: ['pat'] }), account({ name: 'plain' })]));
    expect(payload.accounts.map((a) => [a.name, a.tags])).toEqual([
      ['lent', ['pat']],
      ['plain', []],
    ]);
  });
});
