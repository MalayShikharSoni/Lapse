/**
 * The key that says "what access is being asked for": one open request may
 * exist per key (enforced by a partial unique index on AccessRequest).
 *
 * - github:    github:<owner>/<repo>/<githubUsername>, all lowercased
 * - simulated: simulated:<resourceId>/<userId>
 */
export type TargetKeyInput =
  | {
      provider: 'github';
      providerConfig: { owner: string; repo: string };
      githubUsername: string;
    }
  | { provider: 'simulated'; resourceId: string; userId: string };

export function buildTargetKey(input: TargetKeyInput): string {
  if (input.provider === 'github') {
    const { owner, repo } = input.providerConfig;
    return `github:${owner}/${repo}/${input.githubUsername}`.toLowerCase();
  }
  return `simulated:${input.resourceId}/${input.userId}`;
}
