// Runs before every test file. Real environment variables only: no .env file is read.
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/lapse-test-unused';
process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret-123456';
process.env.BCRYPT_ROUNDS = '4'; // fast hashing in tests
process.env.SESSION_HOURS ??= '8';
// A real GitHub credential on the developer's machine must never reach a test.
delete process.env.GITHUB_TOKEN;

// Tests never talk to the real GitHub (or anything else) through fetch. A test that wants to
// exercise the GitHub provider hands it a fake fetch; if one forgets, this fails loudly.
globalThis.fetch = (() => {
  throw new Error('A test tried to make a real network request with fetch. Inject a mock instead.');
}) as unknown as typeof fetch;
