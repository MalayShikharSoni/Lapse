# Lapse
Lapse is a small MERN app for temporary access. Requesters ask for access to a resource with a reason and duration. Approvers approve or reject. Access expires automatically, and every step is logged.

## Features

- Requesters ask for access to a resource, with a reason and a duration, and can cancel or end it early.
- Approvers and admins approve or reject. Nobody can decide their own request.
- A background worker turns access on, removes it when the time is up and retries a failed removal until it works.
- Two kinds of resource: a practice (simulated) one, and a real GitHub repository (collaborator access).
- Admins manage resources, roles and accounts. Disabling an account ends all its access.
- A history on every request, and an audit log for changes to people and resources.

## Screenshots

All people and resources shown are made-up demo data.

### Asking for access

![New request form](docs/screenshots/02-new-request-filled.png)
![My requests, in several statuses](docs/screenshots/03-my-requests.png)

### Approving, and access that ends by itself

![Requests waiting for approval](docs/screenshots/06-approvals-waiting.png)
![Active access with a countdown](docs/screenshots/04-active-countdown.png)
![Expired request with its full history](docs/screenshots/05-finished-timeline.png)

### When removal fails

![A failed removal at the top of approvals](docs/screenshots/07-approvals-failed-removal.png)

### Admin

![Resources](docs/screenshots/08-admin-resources.png)
![Disabling a user](docs/screenshots/09-admin-users-disable-confirm.png)
![Audit log](docs/screenshots/10-audit-log.png)

## Technologies

- **Client:** React 18, React Router, TypeScript, Vite, CSS modules
- **Server:** Node.js, Express 4, TypeScript, Zod, JSON Web Tokens in an httpOnly cookie, bcrypt
- **Database:** MongoDB with Mongoose
- **Tests:** Vitest, Supertest, mongodb-memory-server

## Architecture

```
React client ──/api──> Express routes ──> services ──> MongoDB
                                                         ^
                       worker (same process) ────────────┘
                          └──> GrantProvider: simulated | GitHub
```

| Folder | |
|---|---|
| `server/src/domain` | The request state machine, as plain data with no database or web code |
| `server/src/services` | Business rules. Every status change goes through `requestTransition.ts` |
| `server/src/worker` | Grants, expiry, removal retries and invitation checks, using leases so a crash is recovered from |
| `server/src/providers` | How access is given and removed in an outside system |
| `client/src` | Pages, components and the API client |

A request normally goes `pending` → `provisioning` → `active` → `revoking` → `expired`. A GitHub invitation waits in
`awaiting_acceptance`, and the time starts when it is accepted. A removal that fails waits in
`revocation_failed` and is retried. A request only counts as ended once the provider confirms it.

## Development

Requires Node 20.6+ and a MongoDB instance.

```
npm install
cp .env.example .env     # then edit MONGODB_URI and JWT_SECRET
npm run dev              # server on :4000, client on :5173 (proxies /api)
```

First run, in a second terminal. New sign-ups are always requesters, so create the first admin:

```
npm --prefix server run seed:admin    # uses ADMIN_EMAIL and ADMIN_PASSWORD (12+ characters) from .env
npm --prefix server run seed:demo     # optional: demo requesters and an approver, password DEMO_PASSWORD
```

Open http://localhost:5173, sign in as the admin and add a resource under **Resources**. Nothing can be
requested until there is one. For a GitHub resource, set `GITHUB_TOKEN` as described in `.env.example`.

Checks:

```
npm run typecheck
npm test                      # server tests (the first run downloads a MongoDB binary)
npm --prefix client test      # client tests
npm --prefix client run build
```

`.env` is git-ignored. Production reads real environment variables and does not need a `.env` file.

## Production

Build once, then start. Express serves the built React app and the API from one port.

```
npm ci --include=dev    # the build tools are dev dependencies, which NODE_ENV=production would skip
npm run build
npm start
```

Set these as real environment variables on the host (no `.env` file is read):

| Variable | |
|---|---|
| `NODE_ENV=production` | Required. Turns on Secure cookies and serving the web app. |
| `MONGODB_URI`, `JWT_SECRET` | Required. The secret must be 32+ characters. |
| `PORT` | Usually set by the host. Default 4000. |
| `TRUST_PROXY_HOPS` | Proxies in front of the server. Default 1 in production. Used for the visitor's real address (login throttle). |
| `GITHUB_TOKEN` | Only for GitHub resources. |

First admin, and optional demo logins (run once, from the project folder on the host):

```
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD=a-long-password npm --prefix server run seed:admin:prod
ALLOW_DEMO_SEED_IN_PRODUCTION=true DEMO_PASSWORD=a-demo-password npm --prefix server run seed:demo:prod
```

The demo seed refuses in production without the flag. With it, it creates `requester@lapse.test` and `approver@lapse.test` (never an admin) and two simulated resources. Running it again changes nothing.

The expiry worker runs inside the server process. The login throttle is kept in memory, so it is per instance and resets on restart.

## Known limitations

- Expiry pauses while the server is down and catches up when it starts. The same delays the start of an
  invitation's clock, which begins when Lapse notices the acceptance.
- One worker handles requests one at a time, so a slow GitHub delays other removals.
- The GitHub provider has been tested against a fake GitHub only, not the real API.
- GitHub usernames are not verified. A requester can type someone else's, so approvers must check it.
- Access that comes from a GitHub team or organisation cannot be removed by Lapse.
- If a repository is renamed or transferred, or the person deletes their GitHub account, removal keeps
  failing and the request stays flagged. There is no way yet to close it by hand.
- If a grant fails and someone then adds that person by hand, Lapse may remove them. If GitHub applies a
  grant very late, after Lapse has already cleaned up, it stays until the request is closed.
- Sign-up is open, and anyone signed in can see the active resources, including repository names.
- The login throttle is in memory, per instance, and resets on restart.

## How Code0 was used

Code0 was used to plan and build the app. Five of the tasks, with what was checked afterwards
(the full notes are in [CODE0_LOG.md](CODE0_LOG.md)):

| Task | How Code0 helped | Checked by | Outcome |
|---|---|---|---|
| Planning the architecture | Proposed a state machine where access only ends once the provider confirms it | Reviewing the status transitions and failure cases | Third version of the plan approved |
| State machine and models | Put every rule in one table and tested each combination | Running the tests | Rules independent of Express and the database |
| Login, roles and disabling users | Built the API and tests | Signing up with role "admin" and getting requester; disabling the last admin and getting 409 | Role read from the database on every request |
| Resources and approval | Sent every status change through one helper, enforced by a test | Running the checks | One winner when two people approve together |
| Automatic expiry worker | Built the worker and tested a crash at every point of a grant | Approving a 1 minute grant, restarting the server after expiry and seeing it end | Access still ends after a crash or restart |
