import { Test } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PropertiesService } from './properties.service';
import { CreatePropertyDto } from './properties.dto';
import { DatabaseService } from '../../common/database/database.service';
import { AuditService } from '../../common/audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StorageService } from '../storage/storage.service';
import { PartnerOnboardingAuthService } from '../../common/auth/partner-onboarding-auth.service';
import { AuthUser } from '../../common/auth/auth.types';
import { resolvePartnerAllowedCities, validatePartnerCity } from '../../config/partner-cities';

const partnerAgent: AuthUser = {
  id: 61,
  publicId: '01JAGENT61',
  email: 'agent61@partner.test',
  fullName: 'Bengaluru Agent',
  emailVerified: false,
  phoneVerified: false,
  contactVerified: false,
  roles: ['AGENT'],
  permissions: ['property.create', 'property.update.own'],
};

const otherPartner: AuthUser = {
  id: 62,
  publicId: '01JAGENT62',
  email: 'agent62@partner.test',
  fullName: 'Other Agent',
  emailVerified: false,
  phoneVerified: false,
  contactVerified: false,
  roles: ['AGENT'],
  permissions: ['property.create', 'property.update.own'],
};

describe('Phase 8D.1 — Partner City Allowlist, Listing Type/Property Type & Draft Resume', () => {
  let db: jest.Mocked<Partial<DatabaseService>>;
  let audit: { record: jest.Mock };
  let notifications: { send: jest.Mock; sendMany: jest.Mock };
  let storage: jest.Mocked<Partial<StorageService>>;

  const buildService = async (mode: 'FULL' | 'PARTNER_ONBOARDING') => {
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'app.accessMode') return mode;
        if (key === 'app.partnerAllowedCities') return ['Bengaluru', 'Bhubaneswar'];
        return undefined;
      }),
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
      insert: jest.fn().mockResolvedValue(401),
      update: jest.fn().mockResolvedValue(1),
      execute: jest.fn().mockResolvedValue({ affectedRows: 1, insertId: 1 } as any),
    };
    audit = { record: jest.fn() };
    notifications = { send: jest.fn(), sendMany: jest.fn() };
    storage = { exists: jest.fn().mockResolvedValue(true) };
  });

  it('normalizes Bengaluru and Bhubaneswar aliases and rejects unsupported cities', () => {
    expect(resolvePartnerAllowedCities()).toEqual(['Bengaluru', 'Bhubaneswar']);
    expect(validatePartnerCity('Bengaluru')).toEqual({ ok: true, city: 'Bengaluru', defaultState: 'Karnataka' });
    expect(validatePartnerCity('  Bangalore  ')).toEqual({ ok: true, city: 'Bengaluru', defaultState: 'Karnataka' });
    expect(validatePartnerCity('BLR')).toEqual({ ok: true, city: 'Bengaluru', defaultState: 'Karnataka' });
    expect(validatePartnerCity('Bhubaneswar')).toEqual({ ok: true, city: 'Bhubaneswar', defaultState: 'Odisha' });
    expect(validatePartnerCity('Bhubaneshwar')).toEqual({ ok: true, city: 'Bhubaneswar', defaultState: 'Odisha' });
    expect(validatePartnerCity('BBSR')).toEqual({ ok: true, city: 'Bhubaneswar', defaultState: 'Odisha' });

    expect(validatePartnerCity('Hyderabad').ok).toBe(false);
    expect(validatePartnerCity('Mumbai').ok).toBe(false);
    expect(validatePartnerCity('').ok).toBe(false);
  });

  it('enforces city allowlist and alias normalization on create, update, and completePrivateListing in PARTNER_ONBOARDING mode', async () => {
    const service = await buildService('PARTNER_ONBOARDING');

    // Direct API create with unsupported city -> rejected
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ user_status: 'ACTIVE', grant_status: 'ACTIVE', grant_role_code: 'AGENT' })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 9 })
      .mockResolvedValueOnce(null);
    await expect(
      service.create(partnerAgent, {
        listingType: 'RENT',
        propertyType: 'APARTMENT',
        city: 'Hyderabad',
      } as any),
    ).rejects.toThrow(/not supported in partner onboarding mode/i);

    // Create with alias 'Bangalore' -> stored as canonical 'Bengaluru' + state 'Karnataka'
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ user_status: 'ACTIVE', grant_status: 'ACTIVE', grant_role_code: 'AGENT' })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 9 })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 401, listed_by_user_id: 61, status: 'DRAFT', city: 'Bengaluru', state: 'Karnataka' })
      .mockResolvedValueOnce({ images: 0, videos: 0, amenities: 0 })
      .mockResolvedValueOnce({ id: 401, listed_by_user_id: 61, status: 'DRAFT', city: 'Bengaluru', state: 'Karnataka' });

    await service.create(partnerAgent, {
      listingType: 'RENT',
      propertyType: 'PG',
      city: 'Bangalore',
    } as any);
    expect(db.insert).toHaveBeenCalledWith(
      'properties',
      expect.objectContaining({
        listing_type: 'RENT',
        property_type: 'PG',
        city: 'Bengaluru',
        state: 'Karnataka',
      }),
    );

    // Update with unsupported city -> rejected
    (db.one as jest.Mock).mockResolvedValueOnce({
      id: 401,
      listed_by_user_id: 61,
      status: 'DRAFT',
      city: 'Bengaluru',
    });
    await expect(service.update(partnerAgent, 401, { city: 'Mumbai' } as any)).rejects.toThrow(
      /not supported in partner onboarding mode/i,
    );

    // Existing draft with unsupported city cannot be completed privately
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ user_status: 'ACTIVE', grant_status: 'ACTIVE', grant_role_code: 'AGENT' })
      .mockResolvedValueOnce({
        id: 402,
        listed_by_user_id: 61,
        status: 'DRAFT',
        title: 'Legacy Draft',
        listing_type: 'RENT',
        property_type: 'APARTMENT',
        address_line1: 'Road 12',
        locality: 'Banjara Hills',
        city: 'Hyderabad',
        state: 'Telangana',
        pincode: '500034',
        rent_amount: 45000,
        description: 'A spacious legacy draft property description over forty characters long.',
      });
    await expect(service.completePrivateListing(partnerAgent, 402)).rejects.toThrow(
      /not supported in partner onboarding mode/i,
    );
  });

  it('retains unrestricted cities in FULL mode', async () => {
    const service = await buildService('FULL');
    const verifiedOwner: AuthUser = {
      id: 61,
      publicId: '01JOWNER61',
      email: 'owner@example.com',
      fullName: 'Full Owner',
      emailVerified: true,
      phoneVerified: true,
      contactVerified: true,
      roles: ['OWNER'],
      permissions: ['property.create', 'property.update.own'],
    };

    (db.one as jest.Mock)
      .mockResolvedValueOnce({ id: 5 })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 401, listed_by_user_id: 61, status: 'DRAFT', city: 'Hyderabad' })
      .mockResolvedValueOnce({ images: 0, videos: 0, amenities: 0 })
      .mockResolvedValueOnce({ id: 401, listed_by_user_id: 61, status: 'DRAFT', city: 'Hyderabad' });

    const created = await service.create(verifiedOwner, {
      listingType: 'RENT',
      propertyType: 'APARTMENT',
      city: 'Hyderabad',
    } as any);
    expect(created.city).toBe('Hyderabad');
  });

  it('validates RENT, SALE, PG/Co-living and commercial DTO payloads and rejects legacy invalid values', async () => {
    const validCases = [
      { listingType: 'RENT', propertyType: 'APARTMENT' },
      { listingType: 'SALE', propertyType: 'VILLA' },
      { listingType: 'RENT', propertyType: 'PG' },
      { listingType: 'SALE', propertyType: 'OFFICE' },
      { listingType: 'RENT', propertyType: 'SHOP' },
      { listingType: 'RENT', propertyType: 'WAREHOUSE' },
    ];
    for (const payload of validCases) {
      const errors = await validate(plainToInstance(CreatePropertyDto, payload));
      expect(errors).toHaveLength(0);
    }

    const invalidPgPurpose = await validate(
      plainToInstance(CreatePropertyDto, { listingType: 'PG', propertyType: 'APARTMENT' }),
    );
    expect(invalidPgPurpose.length).toBeGreaterThan(0);

    const invalidCommercial = await validate(
      plainToInstance(CreatePropertyDto, { listingType: 'RENT', propertyType: 'COMMERCIAL' }),
    );
    expect(invalidCommercial.length).toBeGreaterThan(0);
  });

  it('rejects unauthorized cross-partner or nonexistent property resume via findOwned', async () => {
    const service = await buildService('PARTNER_ONBOARDING');

    // Another partner's draft -> ForbiddenException
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ id: 401, listed_by_user_id: 61, status: 'DRAFT' })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 99 })
      .mockResolvedValueOnce(null);
    await expect(service.findOwned(otherPartner, 401)).rejects.toBeInstanceOf(ForbiddenException);

    // Nonexistent draft -> NotFoundException
    (db.one as jest.Mock).mockResolvedValueOnce(null);
    await expect(service.findOwned(partnerAgent, 99999)).rejects.toBeInstanceOf(NotFoundException);
  });
});
