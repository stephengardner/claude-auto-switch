import { describe, it, expect, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { statusCommand } from './status.js';
import { listCommand } from './list.js';
import { dashboardCommand } from './dashboard.js';
import { addCommand } from './add.js';
import { removeCommand } from './remove.js';
import { renameAccount } from '../accounts/rename.js';
import { loadConfig } from '../config/config.js';
import type { CliContext } from '../context.js';
import type { StatePayload } from '../dashboard/state-payload.js';

// Never the machine's real Keychain, which a purge deletes a login from.
vi.mock('../accounts/keychain.js', () => ({
  readKeychainCredential: () => null,
  writeKeychainCredential: () => {
    throw new Error('no Keychain in tests');
  },
  deleteKeychainCredential: () => {},
  readKeychainCredentialAsync: async () => null,
  writeKeychainCredentialAsync: async () => {
    throw new Error('no Keychain in tests');
  },
  deleteKeychainCredentialAsync: async () => {},
}));

const fakeClaude = fileURLToPath(
  new URL('../../test/fake-claude/fake-claude.mjs', import.meta.url),
);

/**
 * The checks `ccx status` and `ccx list` make are the ones a cheap `ccx state`
 * then uses, so a program that reads the state between them asks Claude about
 * no account at all. Without login files, so no usage is read over the network.
 */
function setup() {
  const home = mkdtempSync(path.join(tmpdir(), 'cas-remember-checks-'));
  const accounts = ['a', 'b'].map((name, priority) => {
    const dir = path.join(home, 'profiles', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'fake-scenario.json'),
      JSON.stringify({ authStatus: { loggedIn: true } }),
      'utf8',
    );
    return { name, dir, priority, enabled: true };
  });
  writeFileSync(path.join(home, 'accounts.json'), JSON.stringify({ accounts }), 'utf8');
  const ctx = { env: { CLAUDE_AUTO_SWITCH_HOME: home, HOME: home, USERPROFILE: home } };
  const lines: string[] = [];
  const context: CliContext = {
    ctx,
    config: loadConfig(ctx),
    out: (m: string) => lines.push(m),
    json: true,
    quiet: false,
    claude: { bin: process.execPath, prefixArgs: [fakeClaude] },
  };
  const said = (): unknown => {
    const text = lines.join('\n');
    lines.length = 0;
    return JSON.parse(text);
  };
  const remembered = (): Record<string, { checkedAt: number }> =>
    (
      JSON.parse(readFileSync(path.join(home, 'login-checks.json'), 'utf8')) as {
        checks: Record<string, { checkedAt: number }>;
      }
    ).checks;
  const dirOf = (name: string): string => path.join(home, 'profiles', name);
  return { context, said, remembered, dirOf };
}

async function cheapState(context: CliContext): Promise<StatePayload> {
  const lines: string[] = [];
  const reading = { ...context, out: (m: string) => lines.push(m) };
  expect(await dashboardCommand(reading, { json: true, cachedLogins: '600' })).toBe(0);
  return JSON.parse(lines.join('\n')) as StatePayload;
}

describe('the login checks other commands make', () => {
  it('from `ccx status` are the ones a cheap `ccx state` uses', async () => {
    const { context, said } = setup();
    expect(await statusCommand(context)).toBe(0);
    const status = said() as { accounts: Array<{ name: string; checkedAt: number }> };
    expect(await dashboardCommand(context, { json: true, cachedLogins: '600' })).toBe(0);
    const state = said() as StatePayload;
    expect(state.accounts.map((a) => [a.name, a.loginCheckedAt])).toEqual(
      status.accounts.map((a) => [a.name, a.checkedAt]),
    );
  });

  it('from `ccx list` are remembered too', async () => {
    const { context, said, remembered } = setup();
    expect(await listCommand(context, {}, { tagged: [] })).toBe(0);
    said();
    expect(Object.keys(remembered()).sort()).toEqual(['a', 'b']);
  });

  // These accounts hold no login file, as every account whose login is in the
  // macOS Keychain: nothing in the folder says the login went.
  it('go with an account that is purged, so one added again under its name is asked about', async () => {
    const { context, dirOf, remembered } = setup();
    const quiet = { ...context, json: false, out: () => {} };
    expect(await statusCommand(quiet)).toBe(0);
    expect(removeCommand(quiet, 'a', { purge: true })).toBe(0);
    expect(existsSync(dirOf('a'))).toBe(false);
    expect(Object.keys(remembered())).toEqual(['b']);

    expect(await addCommand(quiet, 'a', { login: false })).toBe(0);
    const added = await cheapState(context);
    // Same name, same folder, no login: only the other account's check stands.
    expect(added.accounts.map((a) => [a.name, a.loggedIn])).toEqual([
      ['b', true],
      ['a', false],
    ]);
  });

  it('under a name an account was renamed from are not a new account of that name', async () => {
    const { context } = setup();
    const quiet = { ...context, json: false, out: () => {} };
    expect(await statusCommand(quiet)).toBe(0);
    expect(renameAccount('a', 'c', context.config, context.ctx).folderMoved).toBe(true);
    expect(await addCommand(quiet, 'a', { login: false })).toBe(0);
    const state = await cheapState(context);
    expect(state.accounts.find((a) => a.name === 'a')?.loggedIn).toBe(false);
    expect(state.accounts.find((a) => a.name === 'c')?.loggedIn).toBe(true);
  });
});
