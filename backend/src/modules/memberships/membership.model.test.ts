import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/database';
import { OrganizationMembership } from './membership.model';

useTestDatabase();

const membership = (userId: Types.ObjectId, organizationId: Types.ObjectId) => ({
  userId,
  organizationId,
  roleId: new Types.ObjectId(),
});

describe('OrganizationMembership', () => {
  it('lets one user belong to several Organizations', async () => {
    const userId = new Types.ObjectId();
    await OrganizationMembership.create(membership(userId, new Types.ObjectId()));
    await expect(
      OrganizationMembership.create(membership(userId, new Types.ObjectId())),
    ).resolves.toBeDefined();
  });

  it('allows at most one membership per user and Organization', async () => {
    const userId = new Types.ObjectId();
    const organizationId = new Types.ObjectId();
    await OrganizationMembership.create(membership(userId, organizationId));

    await expect(OrganizationMembership.create(membership(userId, organizationId))).rejects.toThrow(
      /duplicate key/,
    );
  });

  it('is not an owner and is active by default', async () => {
    const created = await OrganizationMembership.create(
      membership(new Types.ObjectId(), new Types.ObjectId()),
    );
    expect(created.isOrgOwner).toBe(false);
    expect(created.isActive).toBe(true);
  });
});
