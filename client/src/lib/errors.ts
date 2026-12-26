import { ApiError } from '../api/client';

/** What the person reads when something goes wrong: plain words, and what they can do about it. */
const MESSAGES: Record<string, string> = {
  network: 'We could not reach Lapse. Check your internet connection and try again.',
  invalid_credentials: 'That email and password do not match. Check them and try again.',
  too_many_attempts: 'Too many unsuccessful tries. Wait a few minutes, then try again.',
  account_disabled: 'This account has been turned off. Ask an administrator if you think that is a mistake.',
  email_taken: 'There is already an account with that email. Try signing in instead.',
  unauthenticated: 'Your session has ended. Please sign in again.',
  forbidden: 'You are not allowed to do that.',
  not_found: 'We could not find that. It may have been removed, or the link may be wrong.',
  resource_not_found: 'That resource no longer exists. Pick another one.',
  resource_inactive: 'That resource is not available for new requests right now.',
  duplicate_open_request: 'You already have an open request for this. Open it from your requests instead of making another.',
  github_username_required: 'Add your GitHub username so we know who to invite.',
  github_username_is_owner: 'Your GitHub account owns this repository, so you already have full access. There is nothing to request.',
  requester_disabled: 'The person who made this request has been turned off, so it cannot be approved.',
  state_changed: 'This request just changed while you were looking at it. We have refreshed it. Please check and try again.',
  duration_too_long: 'That is longer than this resource allows. Pick a shorter time.',
  last_admin: 'There must always be at least one enabled admin, so this change is not allowed. Make someone else an admin first.',
  name_taken: 'A resource with that name already exists. Choose a different name.',
  github_unverified:
    'We could not check this repository with GitHub, so we cannot be sure the permission would really be enforced. Check the owner and repository name, and that the GitHub access token Lapse uses can see this repository, then try again.',
};

export function friendlyError(err: unknown, fallback = 'Something went wrong on our side. Please try again in a moment.'): string {
  if (err instanceof ApiError) {
    if (err.code === 'validation_error') return validationMessage(err) ?? 'Some of what you entered is not valid. Check it and try again.';
    if (err.code === 'duration_too_long') {
      const max = (err.details as { maxDurationMinutes?: number } | undefined)?.maxDurationMinutes;
      return max ? `The longest you can ask for here is ${formatMinutes(max)}.` : (MESSAGES.duration_too_long as string);
    }
    const known = MESSAGES[err.code];
    if (known) return known;
    if (err.status >= 500) return fallback;
    if (err.status >= 400 && err.message) return err.message;
  }
  return fallback;
}

function validationMessage(err: ApiError): string | undefined {
  const issues = (err.details as { issues?: Array<{ path: string; message: string }> } | undefined)?.issues;
  const first = issues?.[0];
  if (!first) return undefined;
  const where = first.path.replace(/^body\./, '');
  const label = FIELD_LABELS[where] ?? '';
  return label ? `${label}: ${first.message}` : first.message;
}

const FIELD_LABELS: Record<string, string> = {
  email: 'Email',
  password: 'Password',
  name: 'Name',
  reason: 'Reason',
  durationMinutes: 'Time needed',
  githubUsername: 'GitHub username',
};

export function formatMinutes(minutes: number): string {
  if (minutes % (60 * 24) === 0) {
    const days = minutes / (60 * 24);
    return `${days} ${days === 1 ? 'day' : 'days'}`;
  }
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  }
  if (minutes > 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}
