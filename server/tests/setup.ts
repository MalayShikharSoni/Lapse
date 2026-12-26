// Runs before every test file. Real environment variables only: no .env file is read.
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/lapse-test-unused';
process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret-123456';
process.env.BCRYPT_ROUNDS = '4'; // fast hashing in tests
process.env.SESSION_HOURS ??= '8';
