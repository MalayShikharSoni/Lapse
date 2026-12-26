/** GitHub permission levels, in words people use. The raw GitHub names are shown alongside, never alone. */
export const PERMISSIONS = [
  { value: 'pull', words: 'Read only', detail: 'can view and clone the code' },
  { value: 'triage', words: 'Triage', detail: 'can manage issues and pull requests, but not change code' },
  { value: 'push', words: 'Read and write', detail: 'can change code and push to the repository' },
  { value: 'maintain', words: 'Maintain', detail: 'can manage the repository without sensitive or destructive settings' },
  { value: 'admin', words: 'Full admin', detail: 'full control of the repository, including its settings' },
] as const;

export function permissionInfo(permission: string | undefined) {
  return PERMISSIONS.find((p) => p.value === permission);
}

/** "Read and write (push)". Unknown values are shown as they are rather than hidden. */
export function permissionLabel(permission: string | undefined): string {
  const info = permissionInfo(permission);
  return info ? `${info.words} (${info.value})` : (permission ?? 'Unknown permission');
}

export const GITHUB_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
