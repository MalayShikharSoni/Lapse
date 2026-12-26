import { getEnv } from '../config/env';
import type { AccessState, GrantProvider, GrantTarget, ProviderName } from './GrantProvider';
import { SimulatedProvider } from './simulatedProvider';

/** Placeholder until the GitHub provider is built: every call fails clearly. */
class UnavailableProvider implements GrantProvider {
  constructor(private readonly name: string) {}

  private fail(): never {
    throw new Error(`The ${this.name} provider is not available yet`);
  }
  check(_target: GrantTarget): Promise<AccessState> {
    return Promise.resolve().then(() => this.fail());
  }
  grant(_target: GrantTarget): Promise<Exclude<AccessState, { state: 'none' }>> {
    return Promise.resolve().then(() => this.fail());
  }
  revoke(_target: GrantTarget): Promise<void> {
    return Promise.resolve().then(() => this.fail());
  }
}

let simulated: SimulatedProvider | undefined;
let github: GrantProvider | undefined;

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
  github ??= new UnavailableProvider('github');
  return github;
}
