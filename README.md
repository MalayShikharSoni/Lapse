# Lapse
Lapse is a small MERN app for temporary access. Requesters ask for access to a resource with a reason and duration. Approvers approve or reject. Access expires automatically, and every step is logged.

## Development

Requires Node 20.6+ and a MongoDB instance.

```
npm install
cp .env.example .env     # then edit MONGODB_URI and JWT_SECRET
npm run dev              # server on :4000, client on :5173 (proxies /api)
```

Checks:

```
npm run typecheck
npm test
npm --prefix client run build
```

`.env` is git-ignored. Production reads real environment variables and does not need a `.env` file.

## Production

Build once, then start. Express serves the built React app and the API from one port.

```
npm ci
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
