import { describe, it, expect } from 'vitest';
import { createRefusedLogins } from './refused-logins.js';

describe('what was refused for its login in one run', () => {
  it('leaves an account out until it holds a login Claude was not turned away with here', () => {
    const refused = createRefusedLogins();
    expect(refused.leavesOut('work', () => 'first')).toBe(false);
    refused.refused('work', 'first');
    expect(refused.leavesOut('work', () => 'first')).toBe(true);
    // Signed out altogether is nothing to go back to either.
    expect(refused.leavesOut('work', () => null)).toBe(true);
    // Signed in again, or renewed by Claude or another session.
    expect(refused.leavesOut('work', () => 'second')).toBe(false);
    expect(refused.leavesOut('home', () => 'first')).toBe(false);
  });

  it('does not take a renewal this run made for a login that is news', () => {
    const refused = createRefusedLogins();
    // Before anything was refused, a renewal says nothing about the account.
    refused.renewed('work', 'zero');
    expect(refused.isNews('work', 'zero')).toBe(true);
    refused.refused('work', 'first');
    refused.renewed('work', 'second');
    expect(refused.leavesOut('work', () => 'second')).toBe(true);
    // Nor is what was refused before it forgotten.
    refused.refused('work', 'second');
    expect(refused.leavesOut('work', () => 'first')).toBe(true);
  });

  it('knows a refusal soon after the session was told to carry on for the same trouble, once', () => {
    let now = 1_000;
    const refused = createRefusedLogins(() => now);
    expect(refused.refused('work', 'first')).toBe(false);
    refused.carriesOn('work');
    now += 60_000;
    expect(refused.refused('work', 'second')).toBe(true);
    expect(refused.refused('work', 'second')).toBe(false);
    refused.carriesOn('work');
    now += 60 * 60_000;
    expect(refused.refused('work', 'third')).toBe(false);
  });

  it('believes once that a refusal is about the login before the mending', () => {
    const refused = createRefusedLogins();
    refused.refused('work', 'first');
    refused.carriesOn('work');
    expect(refused.refused('work', 'second', true)).toBe(false);
    refused.carriesOn('work');
    expect(refused.refused('work', 'second', true)).toBe(true);
  });

  it('forgets every account and every move once a turn is answered', () => {
    const refused = createRefusedLogins();
    for (const account of ['work', 'home']) refused.refused(account, 'first');
    refused.carriesOn('work');
    expect(refused.moves(1)).toBe(1);
    expect(refused.moves(1)).toBe(2);
    expect(refused.moves(-1)).toBe(1);
    refused.answered();
    expect(refused.leavesOut('work', () => 'first')).toBe(false);
    expect(refused.leavesOut('home', () => 'first')).toBe(false);
    expect(refused.moves()).toBe(0);
    expect(refused.refused('work', 'first')).toBe(false);
  });
});
