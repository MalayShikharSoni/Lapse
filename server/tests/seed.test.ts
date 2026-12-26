import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getEnv, resetEnvCache } from '../src/config/env';
import { AuditEvent, User } from '../src/models';
import { DEMO_USERS, seedAdmin, seedDemoUsers } from '../src/services/seedService';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db';

describe('seeding', () => {
  beforeAll(async () => {
    await startTestDb();
    await User.init();
  });
  afterAll(stopTestDb);
  beforeEach(clearTestDb);

  it('creates the first admin with a hashed password', async () => {
    const result = await seedAdmin({ email: 'Boss@Example.com', password: 'a-long-admin-password', name: 'Boss' });
    expect(result).toBe('created');
    const admin = await User.findOne({ email: 'boss@example.com' });
    expect(admin?.role).toBe('admin');
    expect(admin?.isDisabled).toBe(false);
    expect(admin?.passwordHash).not.toContain('a-long-admin-password');
    expect(await bcrypt.compare('a-long-admin-password', admin?.passwordHash ?? '')).toBe(true);
  });

  const seedInput = { email: 'boss@example.com', password: 'a-long-admin-password', name: 'Changed' };

  it('is repeatable and leaves an existing user exactly as it is while an enabled admin exists', async () => {
    await User.create({ email: 'other@example.com', name: 'Other', passwordHash: 'x', role: 'admin' });
    await User.create({ email: 'boss@example.com', name: 'Original', passwordHash: 'keep', role: 'requester' });
    expect(await seedAdmin(seedInput)).toBe('exists');
    expect(await seedAdmin(seedInput)).toBe('exists');
    const user = await User.findOne({ email: 'boss@example.com' });
    expect(user).toMatchObject({ name: 'Original', passwordHash: 'keep', role: 'requester' });
    expect(await User.countDocuments()).toBe(2);
    expect(await AuditEvent.countDocuments({ action: 'admin_restored' })).toBe(0);
  });

  describe('when no enabled admin exists', () => {
    it('re-enables the ADMIN_EMAIL account if it is a disabled admin, without touching its password', async () => {
      await User.create({
        email: 'boss@example.com',
        name: 'Original Name',
        passwordHash: 'keep-this-hash',
        role: 'admin',
        isDisabled: true,
      });
      expect(await seedAdmin(seedInput)).toBe('restored');
      const user = await User.findOne({ email: 'boss@example.com' });
      expect(user).toMatchObject({
        role: 'admin',
        isDisabled: false,
        name: 'Original Name', // not replaced by the seed input
        passwordHash: 'keep-this-hash', // password untouched
      });
      const [event] = await AuditEvent.find({ action: 'admin_restored' });
      expect(event).toMatchObject({ entityId: user?.id, actor: { kind: 'system' } });
      expect(event?.meta).toMatchObject({ previousRole: 'admin', wasDisabled: true });
    });

    it('promotes the ADMIN_EMAIL account if it was demoted (the crashed-demotion case)', async () => {
      await User.create({ email: 'boss@example.com', name: 'Boss', passwordHash: 'keep-this-hash', role: 'requester' });
      expect(await seedAdmin(seedInput)).toBe('restored');
      expect(await User.findOne({ email: 'boss@example.com' })).toMatchObject({
        role: 'admin',
        isDisabled: false,
        passwordHash: 'keep-this-hash',
      });
    });

    it('can log in afterwards with the password it already had', async () => {
      const hash = await bcrypt.hash('the-original-password', 4);
      await User.create({ email: 'boss@example.com', name: 'Boss', passwordHash: hash, role: 'admin', isDisabled: true });
      await seedAdmin({ ...seedInput, password: 'a-different-env-password' });
      const user = await User.findOne({ email: 'boss@example.com' });
      expect(await bcrypt.compare('the-original-password', user?.passwordHash ?? '')).toBe(true);
      expect(await bcrypt.compare('a-different-env-password', user?.passwordHash ?? '')).toBe(false);
    });

    it('restores only the ADMIN_EMAIL account, not other disabled admins', async () => {
      await User.create({ email: 'old@example.com', name: 'Old', passwordHash: 'x', role: 'admin', isDisabled: true });
      await User.create({ email: 'boss@example.com', name: 'Boss', passwordHash: 'y', role: 'requester' });
      expect(await seedAdmin(seedInput)).toBe('restored');
      expect(await User.findOne({ email: 'old@example.com' })).toMatchObject({ isDisabled: true });
    });

    it('creates the account if it does not exist at all', async () => {
      await User.create({ email: 'old@example.com', name: 'Old', passwordHash: 'x', role: 'admin', isDisabled: true });
      expect(await seedAdmin(seedInput)).toBe('created');
      expect(await User.findOne({ email: 'boss@example.com' })).toMatchObject({ role: 'admin', isDisabled: false });
    });

    it('does nothing the second time', async () => {
      await User.create({ email: 'boss@example.com', name: 'Boss', passwordHash: 'y', role: 'admin', isDisabled: true });
      expect(await seedAdmin(seedInput)).toBe('restored');
      expect(await seedAdmin(seedInput)).toBe('exists');
      expect(await AuditEvent.countDocuments({ action: 'admin_restored' })).toBe(1);
    });
  });

  it('creates demo users and skips ones that exist', async () => {
    const first = await seedDemoUsers('demo-password');
    expect(Object.values(first).every((r) => r === 'created')).toBe(true);
    expect(await User.countDocuments()).toBe(DEMO_USERS.length);
    expect(await User.countDocuments({ role: 'admin' })).toBe(0);

    const second = await seedDemoUsers('demo-password');
    expect(Object.values(second).every((r) => r === 'exists')).toBe(true);
  });

  it('refuses to create demo users in production', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    resetEnvCache();
    try {
      await expect(seedDemoUsers('demo-password')).rejects.toThrow(/production/);
      expect(await User.countDocuments()).toBe(0);
    } finally {
      process.env.NODE_ENV = previous;
      resetEnvCache();
      expect(getEnv().NODE_ENV).toBe('test');
    }
  });
});
