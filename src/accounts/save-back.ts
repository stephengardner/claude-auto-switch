/**
 * Deciding whether a session's login may be written back to a profile.
 *
 * A session's login is saved back so a token renewed mid-session is not lost.
 * That write is only safe when the session is still the SAME account as the
 * profile: otherwise it puts one account's login into another profile, which is
 * how profiles end up scrambled, or two of them end up sharing one login.
 *
 * Pure and separate from the session command so it can be tested directly. It
 * was a closure with no tests, and a gap in it (a session with an address and a
 * profile without one satisfied neither check, so nothing was verified) survived
 * exactly because there was nothing to write a test against.
 */

export interface SaveBackInput {
  /**
   * Who the session's credential ACTUALLY belongs to, confirmed against the API.
   *
   * The decisive input when present, because it is the only one that cannot lag.
   * Everything else here is read from files Claude writes, and after a mid-session
   * /login the credential changes BEFORE the identity file beside it does, so the
   * stale identity still matches the old account and a wrong write sails through.
   */
  confirmedOwner?: string | null;
  /** The account the session is logged in as right now, per its config. */
  sessionEmail: string | null;
  /** The address recorded for this profile when it was registered. */
  accountEmail?: string;
  /** Fuller identity of the session (uuid + email + org), when available. */
  sessionIdentity: string | null;
  /** Fuller identity recorded in the profile's own config. */
  accountIdentity: string | null;
  accountName: string;
}

export type SaveBackDecision = { save: true } | { save: false; reason: string };

/**
 * May this session's login be written into the profile?
 *
 * Two comparisons, in order of trust. The registered address is preferred
 * because it does not drift; the profile's own config can already be wrong by
 * the time it is read. Falls through to the fuller identity comparison whenever
 * the address comparison could not be made, rather than only when the session
 * has no address.
 *
 * Unknown REFUSES. This used to allow the write, on the reasoning that refusing
 * would throw away renewed tokens. That reasoning was wrong, and the operator
 * paid for it: running /login inside a session writes the new credential into the
 * shared session folder, and the identity file Claude keeps beside it is not
 * updated at the same instant. The copy back therefore compared a stale identity,
 * found nothing to disagree with, and wrote the NEW account's login into the OLD
 * account's profile. Two profiles ended up holding one account, their stored
 * limits were then read from the wrong place, and the operator was capped out of
 * accounts that had room.
 *
 * The trade is not symmetric. Refusing loses a refreshed token, which the next
 * sign-in restores. Allowing overwrites a login with someone else's, which
 * silently corrupts the account map and cannot be undone from local state. So
 * anything short of a positive match is refused.
 */
export function decideSaveBack(input: SaveBackInput): SaveBackDecision {
  const { sessionEmail, accountEmail, sessionIdentity, accountIdentity, accountName } = input;

  // Settled here when we know it, whatever the local files claim.
  if (input.confirmedOwner !== undefined) {
    if (!input.confirmedOwner) {
      return {
        save: false,
        reason:
          `could not confirm who this login belongs to, so "${accountName}" is left alone`,
      };
    }
    if (!accountEmail) {
      // We know whose login this is and nothing to compare it against. Falling
      // through to the stale file comparisons here would defeat the whole point
      // of having asked.
      return {
        save: false,
        reason:
          `this login belongs to ${input.confirmedOwner} and "${accountName}" has no recorded ` +
          'account to check it against, so it is left alone',
      };
    }
    return input.confirmedOwner.toLowerCase() === accountEmail.toLowerCase()
      ? { save: true }
      : {
          save: false,
          reason:
            `this login belongs to ${input.confirmedOwner}, not "${accountName}" ` +
            `(${accountEmail}); leaving that account's stored login untouched`,
        };
  }

  if (sessionEmail && accountEmail) {
    if (sessionEmail.toLowerCase() !== accountEmail.toLowerCase()) {
      return {
        save: false,
        reason:
          `this session is signed in as ${sessionEmail}, not "${accountName}" (${accountEmail}); ` +
          "leaving that account's stored login untouched",
      };
    }
    return { save: true };
  }

  if (sessionIdentity && accountIdentity) {
    return sessionIdentity === accountIdentity
      ? { save: true }
      : {
          save: false,
          reason: `session is now a different account than "${accountName}"; not overwriting its login`,
        };
  }

  return {
    save: false,
    reason:
      `cannot confirm this session is still "${accountName}", so its stored login is left ` +
      'alone. Signing in as a different account mid-session is exactly when this matters',
  };
}

/**
 * Whether the login a session is leaving is written home at all, before who
 * it belongs to is even asked.
 *
 * A session leaving an account for good always offers its copy: it may hold a
 * renewal the profile never got. A session on an account only for the length
 * of one Artifact call leaves it again on every page it publishes, and its
 * copy is the newer one only when its own Claude renewed it there. Otherwise
 * the stored copy is as new, or newer because another session on that account
 * renewed it meanwhile, and writing the older one over it would hand the next
 * session a login the server has already retired.
 */
export function savesOnLeaving(
  how: { temporary: boolean },
  /** When each copy's access token expires, read only when it matters; 0 when unknown. */
  sessionExpiresAt: () => number,
  storedExpiresAt: () => number,
): boolean {
  return !how.temporary || sessionExpiresAt() > storedExpiresAt();
}

export interface SaveOverEvidence {
  /** The token endpoint has refused the session's copy. */
  sessionRefused: boolean;
  /** Same refresh-token lineage on both sides? */
  sameLineage: boolean;
  /** The token endpoint has refused the account's stored login. */
  storedRefused: boolean;
  /** When each copy's access token expires; 0 when unknown. */
  sessionExpiresAt: number;
  storedExpiresAt: number;
}

/**
 * Why the session's copy may not be written over the login its account holds,
 * or null when it may.
 *
 * Whose login it is was decided above; this is about which of the two works.
 * An account's stored login changes while a session is on it: another session
 * renews it, or somebody signs in again. Writing the copy that was refused, or
 * the one that renewal retired, over it takes a login that works away from
 * every session after this one. Not saving costs nothing then, since what the
 * account holds is the login to have. A stored login known to be refused is
 * never worth keeping over one that is not.
 */
export function saveWouldLoseLogin(e: SaveOverEvidence): string | null {
  if (e.sessionRefused) return "the token endpoint refused this session's copy of the login";
  if (e.sameLineage || e.storedRefused) return null;
  return e.storedExpiresAt > e.sessionExpiresAt && e.sessionExpiresAt > 0
    ? "the account's stored login is newer than this session's copy"
    : null;
}
