import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readReferenceConfig } from './reference-config.js';

function withUserConfig(text: string | null): { env: NodeJS.ProcessEnv } {
  const home = mkdtempSync(path.join(tmpdir(), 'cas-reference-config-'));
  if (text !== null) writeFileSync(path.join(home, '.claude.json'), text, 'utf8');
  return { env: { HOME: home, USERPROFILE: home } };
}

describe("the user's own Claude config, as ccx inherits it", () => {
  it('is read as the object it holds', () => {
    expect(readReferenceConfig(withUserConfig('{"theme":"dark"}'))).toEqual({ theme: 'dark' });
  });

  for (const [what, text] of [
    ['missing', null],
    ['not JSON', '{ not json'],
    ['null', 'null'],
    ['a list', '[1, 2]'],
    ['a number', '7'],
  ] as const) {
    it(`is empty when the file is ${what}`, () => {
      expect(readReferenceConfig(withUserConfig(text))).toEqual({});
    });
  }
});
