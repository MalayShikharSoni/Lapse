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
