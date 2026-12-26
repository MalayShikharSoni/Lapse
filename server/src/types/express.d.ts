import type { Role } from '../domain/roles';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  githubUsername?: string | undefined;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by the authenticate middleware from the database, never from the token. */
      user?: AuthUser;
    }
  }
}
