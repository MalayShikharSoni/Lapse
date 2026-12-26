# Code0 development log

Notes on where I used Code0 while building Lapse, what I checked myself and what I changed.
I also used another AI assistant for planning, reviewing Code0's output and drafting some prompts and notes.

## 1. Planning the architecture

**What I asked:** Plan the folder structure, data models, status transitions and API routes for a temporary access app, without writing any code.

**How Code0 helped:** It asked about providers, resources, approval rules and user roles before planning. It then proposed a state machine where access only counts as ended once the provider confirms it.

**What was wrong or missing:** The first plan had cases where access could stay forever:
- If the server crashed right after GitHub granted access, a retry would treat that access as someone else's.
- Failed revocations stopped retrying after a fixed number of attempts.
- Two requests could point to the same repo, so ending one would break the other.

The second plan fixed these but added a new problem. Closing a failed request could remove access the person had before Lapse.

**How I verified it:** I went through the plan's status transitions and failure cases, with help from the other AI assistant, and sent back changes twice before approving.

**Outcome:** Approved the third version. Lapse only calls revoke if it had tried to grant the access itself.

## 2. Setting up the project

**What I asked:** Build only the scaffold, then stop for review.

**How Code0 helped:** It set up the client and server workspaces, environment validation, a health route and the test setup.

**What went wrong:** The server typecheck failed on `vitest.config.ts` because the server compiles as CommonJS. Code0 renamed it to `vitest.config.mts`, which fixed it.

**How I verified it:** [Only what you ran yourself, e.g. ran the typecheck and tests, opened localhost:5173 and saw "API: ok", checked that .env is ignored]

**Outcome:** Scaffold working and committed in `fbffcbc`.

## 3. State machine and models

**What I asked:** Build the request state machine as pure logic, plus the database models, and test both allowed and refused transitions.

**How Code0 helped:** It put every rule in one table and tested each status, action and actor combination.

**What was wrong or missing:** Nothing major

**How I verified it:** ran the tests

**Outcome:** 113 tests passing. The rules don't depend on Express or the database.

## 4. Login, roles and disabling users

**What I asked:** Add auth and roles, with the role read from the database on every request and the last admin protected.

**How Code0 helped:** It built the API and tests, and made the server refuse to start if the database indexes are missing.

**What was wrong or missing:** The last-admin check changed the user first and undid it afterwards, so a crash in between could leave no admin. I asked for a check before the change and a way to recover.

**How I verified it:** signed up with role "admin" and got requester, tried to disable the last admin and got 409

**Outcome:** tests passing.

## 5. Resources and request approval

**What I asked:** Build the resource catalog and request workflow, with only one winner when two people approve together.

**How Code0 helped:** It made every status change go through one helper, enforced by the model and a test.

**What was wrong or missing:** It marked the resource task complete before its tests existed, then reported that itself. The tests were added and run afterwards.

**How I verified it:** ran and checked

**Outcome:** tests passing.

## 6. Automatic expiry worker

**What I asked:** Build the worker so access still ends after a crash, a restart or a failed revocation.

**How Code0 helped:** It built the worker and tested a crash at every point of a grant.

**What was wrong or missing:** An old retry time could delay a revocation. A test caught it, and Code0 fixed it.

**How I verified it:** approved a 1 minute grant, stopped the server, restarted it after expiry and saw it end.

**Outcome:** tests passing.

