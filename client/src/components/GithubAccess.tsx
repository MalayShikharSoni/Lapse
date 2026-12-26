import type { ProviderConfig } from '../api/types';
import { permissionInfo, permissionLabel } from '../lib/github';
import styles from './GithubAccess.module.css';

interface Props {
  repo: ProviderConfig;
  /** Whose GitHub account gets it. Leave out when there is no account (a resource, not a request). */
  account?: string | null;
}

/**
 * The three facts that matter when giving someone GitHub access, always together and always spelled
 * out: which account, which repository, and what the account will be able to do there.
 */
export function GithubAccess({ repo, account }: Props) {
  const info = permissionInfo(repo.permission);
  return (
    <dl className={styles.box} aria-label="GitHub access">
      {account !== undefined ? (
        <div>
          <dt>GitHub account</dt>
          <dd className={styles.strong}>{account ? account : <span className={styles.missing}>not set</span>}</dd>
        </div>
      ) : null}
      <div>
        <dt>Repository</dt>
        <dd className={styles.strong}>
          {repo.owner}/{repo.repo}
        </dd>
      </div>
      <div>
        <dt>Permission</dt>
        <dd>
          <span className={styles.strong}>{permissionLabel(repo.permission)}</span>
          {info ? <span className={styles.detail}> – {info.detail}</span> : null}
        </dd>
      </div>
    </dl>
  );
}
