import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

let mongod: MongoMemoryServer | undefined;

/** Starts an in-memory MongoDB and connects mongoose to it. */
export async function startTestDb(): Promise<void> {
  // mongodb-memory-server gives up after a hard-coded 10 s, which a busy machine (many test files
  // starting a mongod at once) can exceed. That failed whole suites, with their tests skipped.
  mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  await mongoose.connect(mongod.getUri());
}

/** Removes every document, keeping collections and indexes. */
export async function clearTestDb(): Promise<void> {
  const collections = await mongoose.connection.db?.collections();
  await Promise.all((collections ?? []).map((collection) => collection.deleteMany({})));
}

export async function stopTestDb(): Promise<void> {
  await mongoose.disconnect();
  await mongod?.stop();
  mongod = undefined;
}
