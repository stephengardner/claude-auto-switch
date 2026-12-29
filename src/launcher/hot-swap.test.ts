import { describe, it, expect, vi } from 'vitest';
import {
  runHotSwapSession,
  type HotSwapDeps,
  type SessionOutcome,
} from './hot-swap.js';

function pool(names: string[]) {
  return names.map((n) => ({ name: n, dir: `/d/${n}` }));
}

describe('runHotSwapSession', () => {
  it('swaps to the next account on cap and resumes with --continue', async () => {
    const accounts = pool(['a', 'b']);
    const calls: Array<{ account: string; isContinue: boolean }> = [];
    const marked: string[] = [];
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((a) => !ex.has(a.name)) ?? null,
      resolveAccount: (name) => accounts.find((a) => a.name === name) ?? null,
      runSession: (account, isContinue) => {
        calls.push({ account: account.name, isContinue });
        const outcome: SessionOutcome =
          account.name === 'a'
            ? { kind: 'capped', exitCode: 1, reason: 'Usage limit reached' }
            : { kind: 'ok', exitCode: 0 };
        return Promise.resolve(outcome);
      },
      markCapped: (a) => marked.push(a),
      notify: () => {},
      report: () => {},
    };

    expect(await runHotSwapSession(deps)).toBe(0);
    expect(calls).toEqual([
      { account: 'a', isContinue: false },
      { account: 'b', isContinue: true },
    ]);
    expect(marked).toEqual(['a']);
  });

  it('returns 1 and reports when every account is capped', async () => {
    const accounts = pool(['a', 'b']);
    const notes: string[] = [];
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((a) => !ex.has(a.name)) ?? null,
      resolveAccount: (name) => accounts.find((a) => a.name === name) ?? null,
      runSession: () => Promise.resolve({ kind: 'capped', exitCode: 1 } as SessionOutcome),
      markCapped: () => {},
      notify: (m) => notes.push(m),
      report: (m) => notes.push(m),
    };
    expect(await runHotSwapSession(deps)).toBe(1);
    expect(notes.join(' ')).toContain('every account has hit its limit');
  });

  it('starts anyway when the limits are about ONE MODEL, rather than refusing', async () => {
    // Refusing here is what made an exhausted Fable window look like being
    // signed out, even though the session works fine on another model.
    const accounts = pool(['a']);
    const runs: Array<{ account: string; ignoreLimits?: boolean }> = [];
    const notes: string[] = [];
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((a) => !ex.has(a.name)) ?? null,
      resolveAccount: (name) => accounts.find((a) => a.name === name) ?? null,
      runSession: (account, _isContinue, options) => {
        runs.push({ account: account.name, ...(options?.ignoreLimits ? { ignoreLimits: true } : {}) });
        // The first run hits the model limit; the fallback run must not be
        // watched for limits, or it would be ended by the same one.
        return Promise.resolve(
          options?.ignoreLimits
            ? ({ kind: 'ok', exitCode: 0 } as SessionOutcome)
            : ({ kind: 'capped', exitCode: 1, reason: 'Fable limit' } as SessionOutcome),
        );
      },
      markCapped: () => {},
      notify: (m) => notes.push(m),
      report: (m) => notes.push(m),
      lastResort: () => ({ account: accounts[0]!, message: 'every account is out of Fable' }),
    };

    expect(await runHotSwapSession(deps)).toBe(0); // started, did not refuse
    expect(runs).toEqual([{ account: 'a' }, { account: 'a', ignoreLimits: true }]);
    expect(notes.join(' ')).toContain('out of Fable');
  });

  it('uses the fallback only once, then reports honestly', async () => {
    const accounts = pool(['a']);
    let fallbacks = 0;
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((a) => !ex.has(a.name)) ?? null,
      resolveAccount: () => null,
      runSession: () => Promise.resolve({ kind: 'capped', exitCode: 1 } as SessionOutcome),
      markCapped: () => {},
      notify: () => {},
      report: () => {},
      lastResort: () => {
        fallbacks += 1;
        return { account: accounts[0]!, message: 'model limit' };
      },
    };
    // The fallback run also reports capped; without the once-only guard this
    // would loop forever.
    expect(await runHotSwapSession(deps)).toBe(1);
    expect(fallbacks).toBe(1);
  });

  it('exits normally without swapping when the first account does not cap', async () => {
    const accounts = pool(['a', 'b']);
    let count = 0;
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((a) => !ex.has(a.name)) ?? null,
      resolveAccount: (name) => accounts.find((a) => a.name === name) ?? null,
      runSession: () => {
        count += 1;
        return Promise.resolve({ kind: 'ok', exitCode: 0 } as SessionOutcome);
      },
      markCapped: () => {},
      notify: () => {},
      report: () => {},
    };
    expect(await runHotSwapSession(deps)).toBe(0);
    expect(count).toBe(1);
  });

  it('switches to the operator-requested account in place, resuming with --continue', async () => {
    const accounts = pool(['a', 'b', 'c']);
    const calls: Array<{ account: string; isContinue: boolean }> = [];
    let step = 0;
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((a) => !ex.has(a.name)) ?? null,
      resolveAccount: (name) => accounts.find((a) => a.name === name) ?? null,
      runSession: (account, isContinue) => {
        calls.push({ account: account.name, isContinue });
        step += 1;
        // The session on 'a' gets a switch request to 'c'; then 'c' exits normally.
        const outcome: SessionOutcome =
          step === 1 ? { kind: 'switch', exitCode: 0, switchTo: 'c' } : { kind: 'ok', exitCode: 0 };
        return Promise.resolve(outcome);
      },
      markCapped: () => {},
      notify: () => {},
      report: () => {},
    };

    expect(await runHotSwapSession(deps)).toBe(0);
    expect(calls).toEqual([
      { account: 'a', isContinue: false },
      { account: 'c', isContinue: true },
    ]);
  });

  it('falls back to the current account when the requested one cannot be resolved', async () => {
    const accounts = pool(['a', 'b']);
    const calls: Array<{ account: string; isContinue: boolean }> = [];
    let step = 0;
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((a) => !ex.has(a.name)) ?? null,
      resolveAccount: () => null, // the requested account is not usable
      runSession: (account, isContinue) => {
        calls.push({ account: account.name, isContinue });
        step += 1;
        return Promise.resolve(
          step === 1
            ? ({ kind: 'switch', exitCode: 0, switchTo: 'ghost' } as SessionOutcome)
            : ({ kind: 'ok', exitCode: 0 } as SessionOutcome),
        );
      },
      markCapped: () => {},
      notify: () => {},
      report: () => {},
    };

    expect(await runHotSwapSession(deps)).toBe(0);
    // Ended 'a' for the switch, but 'ghost' didn't resolve, so we resumed 'a' with --continue.
    expect(calls).toEqual([
      { account: 'a', isContinue: false },
      { account: 'a', isContinue: true },
    ]);
  });

  it('ROTATES PAST an account whose login is dead, instead of blocking on it', async () => {
    // The reported failure. The first account's stored login could not be renewed
    // and the server rejects it, so starting there hands Claude a dead token and
    // shows "Login expired" with nothing to act on. Rotating past a broken
    // account is the whole point of the tool.
    const accounts = pool(['dead', 'good']);
    const calls: string[] = [];
    const marked: string[] = [];
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((a) => !ex.has(a.name)) ?? null,
      resolveAccount: (name) => accounts.find((a) => a.name === name) ?? null,
      runSession: (account) => {
        calls.push(account.name);
        return Promise.resolve(
          account.name === 'dead'
            ? ({ kind: 'needs-login', exitCode: 1 } as SessionOutcome)
            : ({ kind: 'ok', exitCode: 0 } as SessionOutcome),
        );
      },
      markCapped: (a) => marked.push(a),
      notify: () => {},
      report: () => {},
    };

    expect(await runHotSwapSession(deps)).toBe(0);
    expect(calls).toEqual(['dead', 'good']);
    // NOT recorded as capped: nothing is exhausted, and a cap would keep the
    // account out of rotation for hours over a problem a sign-in fixes.
    expect(marked).toEqual([]);
  });

  it('starts fresh on the next account, since the dead one never ran', async () => {
    // --continue on the second account would try to resume a conversation that
    // was never started, because the first account never got as far as running.
    const accounts = pool(['dead', 'good']);
    const continued: boolean[] = [];
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((a) => !ex.has(a.name)) ?? null,
      resolveAccount: (name) => accounts.find((a) => a.name === name) ?? null,
      runSession: (account, isContinue) => {
        continued.push(isContinue);
        return Promise.resolve(
          account.name === 'dead'
            ? ({ kind: 'needs-login', exitCode: 1 } as SessionOutcome)
            : ({ kind: 'ok', exitCode: 0 } as SessionOutcome),
        );
      },
      markCapped: () => {},
      notify: () => {},
      report: () => {},
    };

    await runHotSwapSession(deps);
    expect(continued).toEqual([false, false]);
  });

  it('says to sign in, not to wait, when every login is finished', async () => {
    // "try again after a reset" would send someone away to wait for something
    // that never happens on its own.
    const accounts = pool(['one', 'two']);
    const said: string[] = [];
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((a) => !ex.has(a.name)) ?? null,
      resolveAccount: (name) => accounts.find((a) => a.name === name) ?? null,
      runSession: () => Promise.resolve({ kind: 'needs-login', exitCode: 1 } as SessionOutcome),
      markCapped: () => {},
      notify: (m) => said.push(m),
      report: (m) => said.push(m),
    };

    expect(await runHotSwapSession(deps)).toBe(1);
    const all = said.join(' | ');
    expect(all).toContain('need signing in again');
    expect(all).toContain('ccx login');
    expect(all).not.toContain('after a reset');
  });

  it('handles a dead login on the LAST-RESORT account too', async () => {
    // The last resort is picked for having room, which says nothing about
    // whether its login still works. Returning its exit code straight out would
    // hand back the dead session's status and explain nothing.
    const accounts = pool(['a']);
    const said: string[] = [];
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((x) => !ex.has(x.name)) ?? null,
      resolveAccount: (name) => accounts.find((x) => x.name === name) ?? null,
      lastResort: () => ({ account: { name: 'fallback', dir: '/d/f' }, message: 'model window only' }),
      runSession: (account) =>
        Promise.resolve(
          account.name === 'a'
            ? ({ kind: 'capped', exitCode: 1, reason: 'usage cap' } as SessionOutcome)
            : ({ kind: 'needs-login', exitCode: 1 } as SessionOutcome),
        ),
      markCapped: () => {},
      notify: (m) => said.push(m),
      report: (m) => said.push(m),
    };

    expect(await runHotSwapSession(deps)).toBe(1);
    const all = said.join(' | ');
    expect(all).toContain('"fallback" needs signing in again');
  });
});

describe('accounts whose login is already known to be finished', () => {
  it('never launches one, and swaps straight to an account that works', async () => {
    const accounts = pool(['dead', 'good']);
    const launched: string[] = [];
    const deps: HotSwapDeps = {
      knownDeadAccounts: () => ['dead'],
      nextAccount: (ex) => accounts.find((a) => !ex.has(a.name)) ?? null,
      resolveAccount: (name) => accounts.find((a) => a.name === name) ?? null,
      runSession: (account) => {
        launched.push(account.name);
        return Promise.resolve({ kind: 'ok', exitCode: 0 } as SessionOutcome);
      },
      markCapped: () => {},
      notify: () => {},
      report: () => {},
    };

    expect(await runHotSwapSession(deps)).toBe(0);
    expect(launched).toEqual(['good']);
  });

  it('says to sign in rather than to wait for a reset when every login is finished', async () => {
    // The trap this design avoids. Skipping the dead accounts inside nextAccount
    // instead would leave the set empty, and the ending would then tell the
    // operator to wait for a reset, which never repairs a sign-in.
    const notes: string[] = [];
    const deps: HotSwapDeps = {
      knownDeadAccounts: () => ['one', 'two'],
      nextAccount: (ex) => pool(['one', 'two']).find((a) => !ex.has(a.name)) ?? null,
      resolveAccount: () => null,
      runSession: () => Promise.resolve({ kind: 'ok', exitCode: 0 } as SessionOutcome),
      markCapped: () => {},
      notify: (m) => notes.push(m),
      report: (m) => notes.push(m),
    };

    expect(await runHotSwapSession(deps)).toBe(1);
    expect(notes.join('\n')).toContain('one, two need signing in again');
    expect(notes.join('\n')).toContain('ccx login one');
    expect(notes.join('\n')).not.toContain('try again after a reset');
  });

  it('names both problems when some accounts are capped and others need signing in', async () => {
    const notes: string[] = [];
    const deps: HotSwapDeps = {
      knownDeadAccounts: () => ['dead'],
      nextAccount: (ex) => pool(['dead', 'capme']).find((a) => !ex.has(a.name)) ?? null,
      resolveAccount: () => null,
      runSession: () =>
        Promise.resolve({ kind: 'capped', exitCode: 1, reason: 'Usage limit reached' } as SessionOutcome),
      markCapped: () => {},
      notify: (m) => notes.push(m),
      report: (m) => notes.push(m),
    };

    expect(await runHotSwapSession(deps)).toBe(1);
    const all = notes.join('\n');
    expect(all).toContain('capme hit a limit');
    expect(all).toContain('dead needs signing in again');
    expect(all).toContain('A reset will not fix a sign-in');
  });
});

describe('accounts that have never been signed in', () => {
  it('names one instead of telling the operator to wait for a reset', async () => {
    // The gap: these accounts are invisible to selection, so nothing recorded
    // them and the ending fell through to the limit message. A reset cannot
    // produce a login that has never existed.
    const notes: string[] = [];
    const deps: HotSwapDeps = {
      accountsNeverSignedIn: () => ['fresh'],
      nextAccount: () => null, // nothing selectable: the only account has no login
      resolveAccount: () => null,
      runSession: () => Promise.resolve({ kind: 'ok', exitCode: 0 } as SessionOutcome),
      markCapped: () => {},
      notify: (m) => notes.push(m),
      report: (m) => notes.push(m),
    };

    expect(await runHotSwapSession(deps)).toBe(1);
    const all = notes.join('\n');
    expect(all).toContain('fresh is not signed in yet');
    expect(all).toContain('ccx login fresh');
    expect(all).not.toContain('try again after a reset');
    // "again" would send someone looking for a login they never had.
    expect(all).not.toContain('signing in again');
  });

  it('says both when one account is out of room and another was never set up', async () => {
    const notes: string[] = [];
    const deps: HotSwapDeps = {
      accountsNeverSignedIn: () => ['fresh'],
      nextAccount: (ex) => (ex.has('busy') ? null : { name: 'busy', dir: '/d/busy' }),
      resolveAccount: () => null,
      runSession: () =>
        Promise.resolve({ kind: 'capped', exitCode: 1, reason: 'Usage limit reached' } as SessionOutcome),
      markCapped: () => {},
      notify: (m) => notes.push(m),
      report: (m) => notes.push(m),
    };

    expect(await runHotSwapSession(deps)).toBe(1);
    const all = notes.join('\n');
    expect(all).toContain('busy hit a limit');
    expect(all).toContain('fresh is not signed in yet');
    expect(all).toContain('A reset will not fix a sign-in');
  });

  it('does not name an account twice when it is both refused and unreadable', async () => {
    // Both lists are derived from the same accounts, so an account could appear
    // in each. It is a refused login, which is the more specific truth.
    const notes: string[] = [];
    const deps: HotSwapDeps = {
      knownDeadAccounts: () => ['same'],
      accountsNeverSignedIn: () => ['same'],
      nextAccount: () => null,
      resolveAccount: () => null,
      runSession: () => Promise.resolve({ kind: 'ok', exitCode: 0 } as SessionOutcome),
      markCapped: () => {},
      notify: (m) => notes.push(m),
      report: (m) => notes.push(m),
    };

    expect(await runHotSwapSession(deps)).toBe(1);
    const all = notes.join('\n');
    expect(all).toContain('same needs signing in again');
    expect(all).not.toContain('is not signed in yet');
  });

  it('says why it gave up on the channel that DRAWS, not the silent one', async () => {
    // The bug this pins: the ending went out through `notify`, which draws
    // nothing on purpose because Claude owns the screen mid-session. Nothing
    // owns the screen once there is nothing left to run, so the operator got a
    // blank prompt and ran the same command three times, while the explanation
    // went only to the event log.
    const accounts = pool(['one', 'two']);
    const quiet: string[] = [];
    const shown: string[] = [];
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((a) => !ex.has(a.name)) ?? null,
      resolveAccount: (name) => accounts.find((a) => a.name === name) ?? null,
      runSession: () => Promise.resolve({ kind: 'needs-login', exitCode: 1 } as SessionOutcome),
      markCapped: () => {},
      notify: (m) => quiet.push(m),
      report: (m) => shown.push(m),
    };

    expect(await runHotSwapSession(deps)).toBe(1);
    expect(shown.join('\n')).toContain('need signing in again');
    expect(quiet.join('\n')).not.toContain('need signing in again');
  });

  it('names the accounts that were ALREADY capped before the run started', async () => {
    // The running set only collects accounts that cap during this session, so
    // an operator whose other accounts were capped hours ago was told only
    // about the sign-ins. That reads as "two accounts are fine", when in fact
    // there was nothing left to run on at all.
    const accounts = pool(['main', 'maxed']);
    const shown: string[] = [];
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((a) => !ex.has(a.name)) ?? null,
      resolveAccount: (name) => accounts.find((a) => a.name === name) ?? null,
      runSession: () => Promise.resolve({ kind: 'needs-login', exitCode: 1 } as SessionOutcome),
      markCapped: () => {},
      notify: () => {},
      report: (m) => shown.push(m),
      knownCappedAccounts: () => ['second', 'phx'],
    };

    expect(await runHotSwapSession(deps)).toBe(1);
    const said = shown.join('\n');
    expect(said).toContain('second, phx hit a limit');
    expect(said).toContain('main, maxed need signing in again');
    expect(said).toContain('A reset will not fix a sign-in');
  });
});

describe('a limit about ONE MODEL', () => {
  it('keeps the account in rotation, so the model can change instead', async () => {
    // The account still runs on every other model. Setting it aside empties the
    // candidate list, and the Opus switch lives in nextAccount, which only runs
    // when that list is NOT empty. So evicting here is what removed the very
    // fallback it was supposed to reach, and the run ended on "every account has
    // hit its limit" while sitting on an account with most of its week free.
    const accounts = pool(['a', 'b']);
    const seen: string[] = [];
    const excluded: Array<string[]> = [];
    let call = 0;
    const deps: HotSwapDeps = {
      nextAccount: (ex) => {
        excluded.push([...ex]);
        return accounts.find((x) => !ex.has(x.name)) ?? null;
      },
      resolveAccount: (name) => accounts.find((x) => x.name === name) ?? null,
      runSession: (account) => {
        seen.push(account.name);
        call += 1;
        // Out of Fable the first time, fine on the next model after that.
        return Promise.resolve(
          call === 1
            ? ({ kind: 'capped', exitCode: 1, cappedModel: 'Fable' } as SessionOutcome)
            : ({ kind: 'ok', exitCode: 0 } as SessionOutcome),
        );
      },
      markCapped: () => {},
      notify: () => {},
      report: () => {},
    };

    expect(await runHotSwapSession(deps)).toBe(0);
    // Stayed on "a" rather than rotating away from it.
    expect(seen).toEqual(['a', 'a']);
    expect(excluded[1]).toEqual([]);
  });

  it('gives up on the account once the SAME model runs out there twice', async () => {
    // Otherwise nothing bounds the retry and the run spins on one account.
    const accounts = pool(['a', 'b']);
    const seen: string[] = [];
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((x) => !ex.has(x.name)) ?? null,
      resolveAccount: (name) => accounts.find((x) => x.name === name) ?? null,
      runSession: (account) => {
        seen.push(account.name);
        return Promise.resolve(
          account.name === 'a'
            ? ({ kind: 'capped', exitCode: 1, cappedModel: 'Fable' } as SessionOutcome)
            : ({ kind: 'ok', exitCode: 0 } as SessionOutcome),
        );
      },
      markCapped: () => {},
      notify: () => {},
      report: () => {},
    };

    expect(await runHotSwapSession(deps)).toBe(0);
    expect(seen).toEqual(['a', 'a', 'b']);
  });
});

describe('when every account looks spent', () => {
  it('tries another last resort after one turns out to need a login', async () => {
    // A one-shot flag meant the first dead login ended the run by refusing to
    // start anything, which is the outcome this path exists to prevent.
    const offered: string[] = [];
    const ran: string[] = [];
    const notes: string[] = [];
    const pool = ['a', 'b'];
    const deps: HotSwapDeps = {
      nextAccount: () => null, // everything looks capped
      resolveAccount: () => null,
      lastResort: (excluding) => {
        const pick = pool.find((n) => !excluding.has(n));
        if (!pick) return null;
        offered.push(pick);
        return { account: { name: pick, dir: '/d/' + pick }, message: 'starting on ' + pick };
      },
      runSession: (account) => {
        ran.push(account.name);
        return Promise.resolve(
          account.name === 'a'
            ? ({ kind: 'needs-login', exitCode: 1 } as SessionOutcome)
            : ({ kind: 'ok', exitCode: 0 } as SessionOutcome),
        );
      },
      markCapped: () => {},
      notify: (m) => notes.push(m),
      report: (m) => notes.push(m),
    };

    expect(await runHotSwapSession(deps)).toBe(0);
    expect(offered).toEqual(['a', 'b']);
    expect(ran).toEqual(['a', 'b']);
    expect(notes.join(' ')).not.toContain('every account has hit its limit');
  });
});

describe('a login refused under a last resort', () => {
  // Every account looks out of room, so 'a' is started anyway; then its login is refused.
  const run = async (first: SessionOutcome) => {
    const ran: Array<{ account: string; isContinue: boolean }> = [];
    const deps: HotSwapDeps = {
      nextAccount: (excluding) => (ran.length > 0 && !excluding.has('b') ? { name: 'b', dir: '/d/b' } : null),
      resolveAccount: (name) => ({ name, dir: `/d/${name}` }),
      lastResort: (excluding) =>
        excluding.has('a') ? null : { account: { name: 'a', dir: '/d/a' }, message: 'starting on a' },
      runSession: (account, isContinue) => {
        ran.push({ account: account.name, isContinue });
        return Promise.resolve(ran.length === 1 ? first : { kind: 'ok', exitCode: 0 });
      },
      markCapped: () => {},
      notify: () => {},
      report: () => {},
    };
    return { code: await runHotSwapSession(deps), ran };
  };

  it('carries the conversation on elsewhere when nothing could be learned about it, rather than ending the run', async () => {
    const { code, ran } = await run({ kind: 'capped', exitCode: 1, unproven: true });
    expect(code).toBe(0);
    expect(ran).toEqual([
      { account: 'a', isContinue: false },
      { account: 'b', isContinue: true },
    ]);
  });

  it('carries it on on the same account when that login works again', async () => {
    const { code, ran } = await run({ kind: 'switch', exitCode: 0, switchTo: 'a' });
    expect(code).toBe(0);
    expect(ran).toEqual([
      { account: 'a', isContinue: false },
      { account: 'a', isContinue: true },
    ]);
  });

  it('resumes the conversation, not a new one, when it was found finished in the middle of it', async () => {
    const { ran } = await run({ kind: 'needs-login', exitCode: 1, midSession: true });
    expect(ran[1]).toEqual({ account: 'b', isContinue: true });
  });
});

describe('an unproven hold, which is a nudge rather than a verdict', () => {
  it('lets the account back in once the hold has lifted', async () => {
    // A hold lasts two minutes. Putting it in the permanent set excluded the
    // account for the whole run, turning a short nudge into a session-long ban
    // on an account that was very likely fine.
    const accounts = pool(['a', 'b']);
    const seen: string[] = [];
    const excluded: string[][] = [];
    let call = 0;
    const deps: HotSwapDeps = {
      nextAccount: (ex) => {
        excluded.push([...ex]);
        return accounts.find((x) => !ex.has(x.name)) ?? null;
      },
      resolveAccount: (name) => accounts.find((x) => x.name === name) ?? null,
      runSession: (account) => {
        seen.push(account.name);
        call += 1;
        // 'a' is held (already expired), then 'b' caps for real, so selection
        // has to come back round to 'a'.
        if (call === 1) {
          return Promise.resolve({
            kind: 'capped',
            exitCode: 1,
            unproven: true,
            resetAt: Date.now() - 1, // lifted already
          } as SessionOutcome);
        }
        if (call === 2) return Promise.resolve({ kind: 'capped', exitCode: 1 } as SessionOutcome);
        return Promise.resolve({ kind: 'ok', exitCode: 0 } as SessionOutcome);
      },
      markCapped: () => {},
      notify: () => {},
      report: () => {},
    };

    expect(await runHotSwapSession(deps)).toBe(0);
    // 'a' is picked again immediately, because the hold had already lifted:
    // that is the whole point, and under the old permanent set it could never
    // have been chosen a second time in this run.
    expect(seen).toEqual(['a', 'a', 'b']);
    // Its second run capped for real, and THAT exclusion does persist.
    expect(excluded[2]).toEqual(['a']);
  });

  it('leaves neither a ledger entry nor a model pairing behind', async () => {
    // The ledger is the shared record other sessions read and avoid accounts
    // over. A two-minute guess has no business in it, and neither does a model
    // pairing attributed on the same absent evidence.
    const accounts = pool(['a', 'b']);
    const marked: string[] = [];
    const notes: string[] = [];
    const seen: string[] = [];
    let call = 0;
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((x) => !ex.has(x.name)) ?? null,
      resolveAccount: (name) => accounts.find((x) => x.name === name) ?? null,
      runSession: (account) => {
        seen.push(account.name);
        call += 1;
        if (call === 1) {
          return Promise.resolve({
            kind: 'capped',
            exitCode: 1,
            unproven: true,
            cappedModel: 'Fable', // must NOT be recorded either
            resetAt: Date.now() - 1, // already lifted, so 'a' is selectable again
          } as SessionOutcome);
        }
        if (call === 2) {
          // A REAL Fable limit now. First time for this pairing, so it should
          // change model and stay here rather than give the account up.
          return Promise.resolve({
            kind: 'capped',
            exitCode: 1,
            cappedModel: 'Fable',
          } as SessionOutcome);
        }
        return Promise.resolve({ kind: 'ok', exitCode: 0 } as SessionOutcome);
      },
      markCapped: (a) => marked.push(a),
      notify: (m) => notes.push(m),
      report: () => {},
    };

    expect(await runHotSwapSession(deps)).toBe(0);
    // Exactly ONE write, from the confirmed cap below. Two would mean the hold
    // reached the ledger as well.
    expect(marked).toEqual(['a']);
    // The ledger is only half of it. A hold must not leave a model pairing in
    // the run's own state either, and that is invisible until something later
    // depends on it: the confirmed Fable cap below is the FIRST time this
    // account and model have run out, so it must take the model-scoped path
    // and stay put. If the hold had leaked the pairing, that budget would
    // already be spent and the account would be evicted instead.
    expect(notes.join(' ')).toContain('staying here on another model');
    expect(seen).toEqual(['a', 'a', 'a']);
  });
  it('keeps the account out while the hold is still in force', async () => {
    const accounts = pool(['a', 'b']);
    const seen: string[] = [];
    let call = 0;
    const deps: HotSwapDeps = {
      nextAccount: (ex) => accounts.find((x) => !ex.has(x.name)) ?? null,
      resolveAccount: (name) => accounts.find((x) => x.name === name) ?? null,
      runSession: (account) => {
        seen.push(account.name);
        call += 1;
        if (call === 1) {
          return Promise.resolve({
            kind: 'capped',
            exitCode: 1,
            unproven: true,
            resetAt: Date.now() + 60_000, // still held
          } as SessionOutcome);
        }
        return Promise.resolve({ kind: 'ok', exitCode: 0 } as SessionOutcome);
      },
      markCapped: () => {},
      notify: () => {},
      report: () => {},
    };

    expect(await runHotSwapSession(deps)).toBe(0);
    expect(seen).toEqual(['a', 'b']); // moved on, did not come straight back
  });

  it('says what it sets aside at the moment it is asked, so a hold that has lifted no longer counts', async () => {
    // On a clock the test moves: the hold is still on at the first look
    // however slowly the machine gets there, and over at the second.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const accounts = pool(['a', 'b']);
      let setAside: (() => Set<string>) | null = null;
      const seen: Array<string[]> = [];
      const deps: HotSwapDeps = {
        nextAccount: (ex) => accounts.find((a) => !ex.has(a.name)) ?? null,
        resolveAccount: (name) => accounts.find((a) => a.name === name) ?? null,
        setAsideNow: (read) => {
          setAside = read;
        },
        runSession: async (account) => {
          if (account.name === 'a') {
            // Held off for a moment only: nothing confirmed a limit.
            return { kind: 'capped', exitCode: 1, unproven: true, resetAt: Date.now() + 100 } as SessionOutcome;
          }
          seen.push([...(setAside?.() ?? [])]);
          vi.setSystemTime(Date.now() + 200);
          seen.push([...(setAside?.() ?? [])]);
          return { kind: 'ok', exitCode: 0 } as SessionOutcome;
        },
        markCapped: () => {},
        notify: () => {},
        report: () => {},
      };

      expect(await runHotSwapSession(deps)).toBe(0);
      expect(seen).toEqual([['a'], []]);
    } finally {
      vi.useRealTimers();
    }
  });
});
