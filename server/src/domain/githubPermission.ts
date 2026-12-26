/**
 * What GitHub really grants a collaborator, so Lapse never displays one permission and gives another.
 *
 * On a repository owned by a PERSONAL account, GitHub ignores the permission asked for: every
 * collaborator gets write access. So the only honest setting there is `push`. Organisation
 * repositories honour all five levels.
 *
 * Pure: no network, no database. The lookup of the owner's type lives in the GitHub provider.
 */
export type GitHubOwnerType = 'personal' | 'organization';

export const GITHUB_PERMISSIONS = ['pull', 'triage', 'push', 'maintain', 'admin'] as const;

/** Why this permission cannot be offered on this kind of owner, or undefined if it can. */
export function permissionProblem(ownerType: GitHubOwnerType, permission: string): string | undefined {
  if (ownerType === 'personal' && permission !== 'push') {
    return (
      `The repository belongs to a personal GitHub account, where GitHub ignores the permission and gives every ` +
      `collaborator write access. "${permission}" would be shown but not enforced, so only "push" is allowed.`
    );
  }
  return undefined;
}
