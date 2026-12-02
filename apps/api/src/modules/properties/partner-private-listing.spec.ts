import { Test } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PropertiesService } from './properties.service';
import { DatabaseService } from '../../common/database/database.service';
import { AuditService } from '../../common/audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StorageService } from '../storage/storage.service';
import { PartnerOnboardingAuthService } from '../../common/auth/partner-onboarding-auth.service';
import { AuthUser } from '../../common/auth/auth.types';

const partnerBuilder: AuthUser = {
  id: 50,
  publicId: '01JPARTNERBUILDER000000050',
  email: 'builder@partner.test',
  fullName: 'Trusted Builder',
  emailVerified: false,
  phoneVerified: false,
  contactVerified: false,
  roles: ['BUILDER'],
  permissions: ['property.create', 'property.update.own'],
};

const otherPartner: AuthUser = {
  id: 51,
  publicId: '01JPARTNERAGENT00000000051',
  email: 'other@partner.test',
  fullName: 'Other Agent',
  emailVerified: false,
  phoneVerified: false,
  contactVerified: false,
  roles: ['AGENT'],
  permissions: ['property.create', 'property.update.own'],
};

const completeDraftRow = {
  id: 901,
  public_id: '01JPROP0000000000000000901',
  slug: 'bengaluru-indiranagar-3bhk-apartment-01jprop901',
  listed_by_user_id: 50,
  listed_by_role: 'BUILDER',
  status: 'DRAFT',
  title: '3BHK Corner Residence in Indiranagar',
  listing_type: 'RENT',
  property_type: 'APARTMENT',
  address_line1: '100 Feet Road, Indiranagar',
  locality: 'Indiranagar',
  city: 'Bengaluru',
  state: 'Karnataka',
  pincode: '560038',
  rent_amount: 65000,
  sale_price: null,
  description: 'Spacious east-facing apartment with dedicated covered parking, power backup, and balcony.',
  published_at: null,
};

describe('Phase 8B — Direct Private Listing Lifecycle & Archive-Only Enforcement', () => {
  let db: jest.Mocked<Partial<DatabaseService>>;
  let audit: { record: jest.Mock };
  let notifications: { send: jest.Mock; sendMany: jest.Mock };
  let storage: jest.Mocked<Partial<StorageService>>;

  const buildService = async (mode: 'FULL' | 'PARTNER_ONBOARDING') => {
    const config = {
      get: jest.fn((key: string) => (key === 'app.accessMode' ? mode : undefined)),
    } as unknown as ConfigService;
    const partnerAuth = new PartnerOnboardingAuthService(db as DatabaseService, config);

    const moduleRef = await Test.createTestingModule({
      providers: [
        PropertiesService,
        { provide: DatabaseService, useValue: db },
        { provide: AuditService, useValue: audit },
        { provide: NotificationsService, useValue: notifications },
        { provide: StorageService, useValue: storage },
        { provide: PartnerOnboardingAuthService, useValue: partnerAuth },
      ],
    }).compile();

    return moduleRef.get(PropertiesService);
  };

  beforeEach(() => {
    db = {
      one: jest.fn(),
      query: jest.fn().mockResolvedValue([]),
      insert: jest.fn().mockResolvedValue(901),
      update: jest.fn().mockResolvedValue(1),
      execute: jest.fn().mockResolvedValue({ affectedRows: 1, insertId: 1 } as any),
    };
    audit = { record: jest.fn() };
    notifications = { send: jest.fn(), sendMany: jest.fn() };
    storage = { exists: jest.fn().mockResolvedValue(true), remove: jest.fn() };
  });

  it('allows an authorized contact-unverified BUILDER to create a draft in PARTNER_ONBOARDING mode', async () => {
    const service = await buildService('PARTNER_ONBOARDING');
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ user_status: 'ACTIVE', grant_status: 'ACTIVE', grant_role_code: 'BUILDER' }) // partnerAuth
      .mockResolvedValueOnce(null) // owner
      .mockResolvedValueOnce(null) // agent
      .mockResolvedValueOnce({ id: 7 }) // builder
      .mockResolvedValueOnce({ ...completeDraftRow }) // recalculateQuality
      .mockResolvedValueOnce({ images: 0, videos: 0, amenities: 0 })
      .mockResolvedValueOnce({ ...completeDraftRow }); // findOwned

    const created = await service.create(partnerBuilder, {
      listingType: 'RENT',
      propertyType: 'APARTMENT',
      title: 'Draft Flat',
      city: 'Bengaluru',
    } as any);

    expect(created.status).toBe('DRAFT');
    expect(db.insert).toHaveBeenCalledWith(
      'properties',
      expect.objectContaining({ status: 'DRAFT', listed_by_role: 'BUILDER', builder_id: 7 }),
    );
  });

  it('completes an owned draft directly to LISTED_PRIVATELY without admin approval, verification, or notifications', async () => {
    const service = await buildService('PARTNER_ONBOARDING');
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ user_status: 'ACTIVE', grant_status: 'ACTIVE', grant_role_code: 'BUILDER' }) // partnerAuth
      .mockResolvedValueOnce(completeDraftRow) // assertCanEdit
      .mockResolvedValueOnce({ c: 4 }); // property_images count

    const res = await service.completePrivateListing(partnerBuilder, 901);

    expect(res).toMatchObject({
      id: 901,
      status: 'LISTED_PRIVATELY',
      isPublic: false,
      verified: false,
    });
    expect(db.update).toHaveBeenCalledWith('properties', 901, {
      status: 'LISTED_PRIVATELY',
      published_at: null,
      rejection_reason: null,
    });
    // Never inserts or marks property_verifications as VERIFIED, never sends notifications
    expect(db.execute).not.toHaveBeenCalled();
    expect(notifications.send).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'property.listed_privately', objectId: 901 }),
    );
  });

  it('rejects private listing completion when required fields or photos are missing', async () => {
    const service = await buildService('PARTNER_ONBOARDING');
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ user_status: 'ACTIVE', grant_status: 'ACTIVE', grant_role_code: 'BUILDER' })
      .mockResolvedValueOnce({ ...completeDraftRow, title: '', description: 'too short' });

    await expect(service.completePrivateListing(partnerBuilder, 901)).rejects.toBeInstanceOf(
      BadRequestException,
    );

    (db.one as jest.Mock)
      .mockResolvedValueOnce({ user_status: 'ACTIVE', grant_status: 'ACTIVE', grant_role_code: 'BUILDER' })
      .mockResolvedValueOnce(completeDraftRow)
      .mockResolvedValueOnce({ c: 2 }); // fewer than 4 photos

    await expect(service.completePrivateListing(partnerBuilder, 901)).rejects.toThrow(
      /at least 4 photographs/i,
    );
  });

  it('blocks another partner from completing, editing, or viewing a private listing', async () => {
    const service = await buildService('PARTNER_ONBOARDING');

    // Complete another partner's listing -> Forbidden
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ user_status: 'ACTIVE', grant_status: 'ACTIVE', grant_role_code: 'AGENT' })
      .mockResolvedValueOnce(completeDraftRow)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    await expect(service.completePrivateListing(otherPartner, 901)).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    // Edit another partner's private listing -> Forbidden
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ ...completeDraftRow, status: 'LISTED_PRIVATELY' })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    await expect(service.update(otherPartner, 901, { title: 'Hijack' } as any)).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    // View another partner's private listing via public detail -> NotFound
    (db.one as jest.Mock).mockResolvedValueOnce({ ...completeDraftRow, status: 'LISTED_PRIVATELY' });
    await expect(service.findBySlugOrPublicId(completeDraftRow.slug, otherPartner)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('keeps LISTED_PRIVATELY excluded from public search, detail, sitemap, and facets', async () => {
    const service = await buildService('PARTNER_ONBOARDING');

    // Public search strictly filters p.status = 'ACTIVE'
    (db.query as jest.Mock).mockResolvedValueOnce([]);
    (db.one as jest.Mock).mockResolvedValueOnce({ total: 0 });
    await service.search({} as any);
    const searchSql = (db.query as jest.Mock).mock.calls[0][0] as string;
    const searchParams = (db.query as jest.Mock).mock.calls[0][1] as unknown[];
    expect(searchSql).toContain('p.status = ?');
    expect(searchParams[0]).toBe('ACTIVE');

    // Public detail hides LISTED_PRIVATELY from anonymous viewers
    (db.one as jest.Mock).mockResolvedValueOnce({ ...completeDraftRow, status: 'LISTED_PRIVATELY' });
    await expect(service.findBySlugOrPublicId(completeDraftRow.slug)).rejects.toBeInstanceOf(
      NotFoundException,
    );

    // Owning partner CAN view their own LISTED_PRIVATELY listing
    (db.one as jest.Mock).mockResolvedValueOnce({ ...completeDraftRow, status: 'LISTED_PRIVATELY' });
    const owned = await service.findBySlugOrPublicId(completeDraftRow.slug, partnerBuilder);
    expect(owned.status).toBe('LISTED_PRIVATELY');
    expect(owned.addressLine1).toBe(completeDraftRow.address_line1);

    // Sitemap & facets strictly filter status = 'ACTIVE' AND deleted_at IS NULL
    (db.query as jest.Mock).mockClear();
    (db.query as jest.Mock).mockResolvedValueOnce([]);
    await service.sitemapEntries();
    expect((db.query as jest.Mock).mock.calls[0][0]).toContain("status = 'ACTIVE' AND deleted_at IS NULL");

    (db.query as jest.Mock).mockClear();
    (db.query as jest.Mock).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    (db.one as jest.Mock).mockResolvedValueOnce({ min_rent: null, max_rent: null });
    await service.facets('Bengaluru');
    expect((db.query as jest.Mock).mock.calls[0][0]).toContain("status = 'ACTIVE' AND deleted_at IS NULL");
    expect((db.query as jest.Mock).mock.calls[1][0]).toContain("status = 'ACTIVE' AND deleted_at IS NULL");
  });

  it('allows the owning partner to edit and archive their own LISTED_PRIVATELY property', async () => {
    const service = await buildService('PARTNER_ONBOARDING');

    // Edit own LISTED_PRIVATELY listing
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ ...completeDraftRow, status: 'LISTED_PRIVATELY' }) // assertCanEdit
      .mockResolvedValueOnce({ ...completeDraftRow, status: 'LISTED_PRIVATELY' }) // recalculateQuality
      .mockResolvedValueOnce({ images: 4, videos: 0, amenities: 0 })
      .mockResolvedValueOnce({ ...completeDraftRow, status: 'LISTED_PRIVATELY', rent_amount: 70000 }); // findOwned
    const updated = await service.update(partnerBuilder, 901, { rentAmount: 70000 } as any);
    expect(updated.status).toBe('LISTED_PRIVATELY');

    // Archive own LISTED_PRIVATELY listing (without deleting R2 objects or DB rows)
    (db.one as jest.Mock).mockResolvedValueOnce({ ...completeDraftRow, status: 'LISTED_PRIVATELY' });
    const archived = await service.archiveProperty(partnerBuilder, 901, 'Unit no longer available');
    expect(archived).toMatchObject({ success: true, status: 'ARCHIVED', action: 'ARCHIVE' });
    expect(db.update).toHaveBeenCalledWith('properties', 901, { status: 'ARCHIVED' });
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it('blocks permanent deletion and hard-delete removal in PARTNER_ONBOARDING mode', async () => {
    const service = await buildService('PARTNER_ONBOARDING');

    await expect(service.deleteProperty(partnerBuilder, 901)).rejects.toThrow(
      /Permanent property deletion is disabled in partner onboarding mode/i,
    );
    await expect(service.removeProperty(partnerBuilder, 901, 'cleanup')).rejects.toThrow(
      /Permanent property removal is disabled in partner onboarding mode/i,
    );

    // Eligibility endpoint also reports archive-only
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ ...completeDraftRow, status: 'LISTED_PRIVATELY' })
      .mockResolvedValue({ total: 0 });
    const eligibility = await service.getPropertyDeletionEligibility(partnerBuilder, 901);
    expect(eligibility.canHardDelete).toBe(false);
    expect(eligibility.canArchive).toBe(true);
    expect(eligibility.action).toBe('ARCHIVE');
  });

  it('preserves FULL mode behavior (blocks completePrivateListing, allows hard delete when eligible)', async () => {
    const service = await buildService('FULL');

    await expect(service.completePrivateListing(partnerBuilder, 901)).rejects.toThrow(
      /only available in partner onboarding mode/i,
    );

    const verifiedOwner: AuthUser = {
      id: 50,
      publicId: '01JOWNER50',
      email: 'owner@example.com',
      fullName: 'Verified Owner',
      emailVerified: true,
      phoneVerified: true,
      contactVerified: true,
      roles: ['OWNER'],
      permissions: ['property.create', 'property.update.own'],
    };
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ ...completeDraftRow, status: 'DRAFT' })
      .mockResolvedValue({ total: 0 });
    const deleted = await service.deleteProperty(verifiedOwner, 901);
    expect(deleted).toMatchObject({ success: true, action: 'DELETE' });
  });
});
