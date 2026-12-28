/**
 * What was refused in one run: each account a turn was refused on for its
 * login, and the logins that says something about.
 *
 * One record, because every question about such a refusal is the same one:
 * is there anything here Claude has not been turned away with already? Asked
 * account by account, or of the login an account held some time ago, the
 * answers disagreed, and a session was passed back and forth between accounts
 * that each looked untried.
 *
 * A login counts as tried when Claude was refused with it here, and when this
 * run renewed it since: a renewal that works at the token endpoint says nothing
 * about whether Claude is served with what it brought. Any other login was
 * signed in with, or renewed by Claude or another session, and is news.
 */
export interface RefusedLogins {
  /**
   * A turn on `account` was refused while the session held `login`
   * (credentialFingerprint; null for none). True when it comes soon after the
   * session was told to carry on there, so what mended it did not.
   */
  refused(account: string, login: string | null): boolean;
  /** This run renewed the login of `account`, which now holds `login`. Nothing for an account not refused here. */
  renewed(account: string, login: string | null): void;
  /** The session carries on on `account`, on a login found working. */
  carriesOn(account: string): void;
  /** Anthropic answered a turn on `account`, if only with a limit: its login is served. */
  served(account: string): void;
  /** Whether `login` is one of `account`'s that Claude has not been turned away with here. */
  isNews(account: string, login: string | null): boolean;
  /** Whether a move leaves `account` out: it was refused here, and `stored`, what it holds now, is no news. */
  leavesOut(account: string, stored: () => string | null): boolean;
  /** Moves made for a refused login; `by` corrects it for one that is made, or was not needed after all. */
  moves(by?: 1 | -1): number;
}

/**
 * How long after a refused login was found working again a second refusal
 * counts as the same trouble: the prompt typed to carry on is refused after
 * the pickup wait and its answer, about a minute in production.
 */
const SAME_TROUBLE_MS = 10 * 60_000;

export function createRefusedLogins(now: () => number = Date.now): RefusedLogins {
  const record = new Map<string, { tried: Set<string>; carriedOnAt: number | null }>();
  let moves = 0;
  const isNews = (account: string, login: string | null): boolean =>
    login !== null && !record.get(account)?.tried.has(login);
  return {
    refused(account, login) {
      const entry = record.get(account) ?? { tried: new Set<string>(), carriedOnAt: null };
      record.set(account, entry);
      if (login !== null) entry.tried.add(login);
      const again = entry.carriedOnAt !== null && now() - entry.carriedOnAt < SAME_TROUBLE_MS;
      entry.carriedOnAt = null;
      return again;
    },
    renewed(account, login) {
      if (login !== null) record.get(account)?.tried.add(login);
    },
    carriesOn(account) {
      const entry = record.get(account);
      if (entry) entry.carriedOnAt = now();
    },
    served: (account) => void record.delete(account),
    isNews,
    leavesOut: (account, stored) => record.has(account) && !isNews(account, stored()),
    moves: (by) => (moves += by ?? 0),
  };
}
