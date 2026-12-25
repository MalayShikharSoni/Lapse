import { describe, expect, it } from 'vitest';
import { buildTargetKey } from '../../src/domain/targetKey';

describe('buildTargetKey', () => {
  it('builds a lowercased github key', () => {
    expect(
      buildTargetKey({
        provider: 'github',
        providerConfig: { owner: 'Acme', repo: 'Secret-Repo' },
        githubUsername: 'Octo-Cat',
      }),
    ).toBe('github:acme/secret-repo/octo-cat');
  });

  it('collapses username case differences to one key', () => {
    const base = { provider: 'github', providerConfig: { owner: 'acme', repo: 'r' } } as const;
    expect(buildTargetKey({ ...base, githubUsername: 'Alice' })).toBe(
      buildTargetKey({ ...base, githubUsername: 'aLICE' }),
    );
  });

  it('builds a simulated key from resource and user', () => {
    expect(buildTargetKey({ provider: 'simulated', resourceId: 'r1', userId: 'u1' })).toBe('simulated:r1/u1');
  });
});
