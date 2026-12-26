import { getEnv } from '../config/env';
import type { GrantProvider, ProviderName } from './GrantProvider';
import { GitHubProvider } from './githubProvider';
import { SimulatedProvider } from './simulatedProvider';

let simulated: SimulatedProvider | undefined;
let github: GitHubProvider | undefined;

/** For tests that change the environment. */
export function resetProviders(): void {
  simulated = undefined;
  github = undefined;
}

export function getProvider(name: ProviderName): GrantProvider {
  if (name === 'simulated') {
    const env = getEnv();
    // The demo switch is honoured outside production only (the env check also refuses to start).
    simulated ??= new SimulatedProvider({ revokeFails: env.SIMULATED_REVOKE_FAILS && env.NODE_ENV !== 'production' });
    return simulated;
  }
  return getGitHubProvider();
}

export function getGitHubProvider(): GitHubProvider {
  if (!github) {
    const env = getEnv();
    // Leave a margin under the worker's own timeout so this reports the failure first.
    github = new GitHubProvider({
      getToken: () => getEnv().GITHUB_TOKEN,
      timeoutMs: Math.max(1000, Math.floor(env.PROVIDER_TIMEOUT_SECONDS * 1000 * 0.8)),
    });
  }
  return github;
}
