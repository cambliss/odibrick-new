import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { StorageController } from './storage.controller';
import { LocalDriver, S3Driver, StorageService, validateSafeStorageKey } from './storage.service';
import { resolveAppAccessMode } from '../../config/access-mode';
import { PropertiesService } from '../properties/properties.service';
import { DatabaseService } from '../../common/database/database.service';
import { AuditService } from '../../common/audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PartnerOnboardingAuthService } from '../../common/auth/partner-onboarding-auth.service';
import { AuthUser } from '../../common/auth/auth.types';

const VALID_JPEG_BUFFER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const SVG_BUFFER = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

const partnerA: AuthUser = {
  id: 101,
  publicId: '01JPARTNERA000000000000101',
  email: 'partnera@odibrick.test',
  fullName: 'Partner A',
  emailVerified: false,
  phoneVerified: false,
  contactVerified: false,
  roles: ['AGENT'],
  permissions: ['property.create', 'property.update.own'],
  sessionVersion: 1,
  partnerOnboarding: {
    accessMode: 'PARTNER_ONBOARDING',
    authorized: true,
    role: 'AGENT',
    canBypassKycForListing: true,
    canBypassContactOtpForListing: true,
    directPrivateListing: true,
  },
};

const partnerB: AuthUser = {
  id: 102,
  publicId: '01JPARTNERB000000000000102',
  email: 'partnerb@odibrick.test',
  fullName: 'Partner B',
  emailVerified: false,
  phoneVerified: false,
  contactVerified: false,
  roles: ['BUILDER'],
  permissions: ['property.create', 'property.update.own'],
  sessionVersion: 1,
  partnerOnboarding: {
    accessMode: 'PARTNER_ONBOARDING',
    authorized: true,
    role: 'BUILDER',
    canBypassKycForListing: true,
    canBypassContactOtpForListing: true,
    directPrivateListing: true,
  },
};

function makeMockRes() {
  const headers: Record<string, string> = {};
  const res: any = {
    statusCode: 200,
    headers,
    body: undefined as unknown,
    setHeader: jest.fn((k: string, v: string) => {
      headers[k.toLowerCase()] = String(v);
    }),
    status: jest.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    json: jest.fn((payload: unknown) => {
      res.body = payload;
      return res;
    }),
    send: jest.fn((payload: unknown) => {
      res.body = payload;
      return res;
    }),
    end: jest.fn(() => res),
  };
  return res;
}

describe('Phase 8D.2 — Private Property Photograph Ownership & Media Security', () => {
  let db: jest.Mocked<Partial<DatabaseService>>;
  let audit: { record: jest.Mock };
  let storageService: StorageService;
  let storageController: StorageController;
  let partnerAuth: PartnerOnboardingAuthService;

  const makeConfig = (mode: 'FULL' | 'PARTNER_ONBOARDING') =>
    ({
      get: jest.fn((key: string) => {
        const map: Record<string, unknown> = {
          'app.accessMode': mode,
          'app.env': 'test',
          'app.partnerAllowedCities': ['Bengaluru', 'Bhubaneswar'],
          'storage.driver': 'LOCAL',
          'storage.localRoot': '/tmp/odibrick-test-8d2',
          'storage.signedUrlTtl': 300,
          'auth.accessSecret': 'test-secret-1234567890123456',
        };
        return map[key];
      }),
    }) as unknown as ConfigService;

  const initStorage = (mode: 'FULL' | 'PARTNER_ONBOARDING') => {
    const config = makeConfig(mode);
    partnerAuth = new PartnerOnboardingAuthService(db as DatabaseService, config);
    storageService = new StorageService(
      config,
      db as DatabaseService,
      audit as unknown as AuditService,
      { send: jest.fn(), sendMany: jest.fn() } as unknown as NotificationsService,
    );
    jest.spyOn(storageService, 'readRaw').mockResolvedValue(VALID_JPEG_BUFFER);
    jest.spyOn(storageService, 'readPublicObject').mockResolvedValue({
      buffer: VALID_JPEG_BUFFER,
      isFallback: false,
      isSvgPlaceholder: false,
      etag: '"pub-etag"',
      mimeType: 'image/jpeg',
    });
    storageController = new StorageController(storageService, partnerAuth);
  };

  beforeEach(() => {
    db = {
      one: jest.fn(),
      query: jest.fn().mockResolvedValue([]),
      insert: jest.fn().mockResolvedValue(1),
      update: jest.fn().mockResolvedValue(1),
      execute: jest.fn().mockResolvedValue({ affectedRows: 1 } as any),
    };
    audit = { record: jest.fn() };
    initStorage('PARTNER_ONBOARDING');
  });

  it('allows an authorized partner to retrieve their own attached photograph with private no-store headers', async () => {
    const key = `properties/${partnerA.publicId}/2026-12/photo1.jpg`;
    // evaluatePortalEligibility (evaluateUser + roles)
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ user_status: 'ACTIVE', grant_status: 'ACTIVE', grant_role_code: 'AGENT' })
      .mockResolvedValueOnce({ id: 10 }) // agents lookup
      .mockResolvedValueOnce(null); // builders lookup
    (db.query as jest.Mock)
      .mockResolvedValueOnce([{ code: 'AGENT' }]) // eligibility roles
      .mockResolvedValueOnce([
        { property_id: 500, listed_by_user_id: partnerA.id, agent_id: 10, builder_id: null, deleted_at: null },
      ]); // property_images join

    const res = makeMockRes();
    await storageController.servePublicStorage(key, res, { user: partnerA, headers: {} } as any);

    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['pragma']).toBe('no-cache');
    expect(res.headers['vary']).toBe('Cookie');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['etag']).toBeUndefined();
    expect(storageService.readRaw).toHaveBeenCalledWith(key);
  });

  it('allows an authorized partner to retrieve their own unattached recent upload', async () => {
    const key = `properties/${partnerA.publicId}/2026-12/fresh-upload.jpg`;
    (db.one as jest.Mock).mockResolvedValueOnce({
      user_status: 'ACTIVE',
      grant_status: 'ACTIVE',
      grant_role_code: 'AGENT',
    });
    (db.query as jest.Mock)
      .mockResolvedValueOnce([{ code: 'AGENT' }])
      .mockResolvedValueOnce([]); // not yet attached

    const res = makeMockRes();
    await storageController.servePublicStorage(key, res, { user: partnerA, headers: {} } as any);
    expect(res.statusCode).toBe(200);
    expect(storageService.readRaw).toHaveBeenCalledWith(key);
  });

  it('rejects unauthenticated retrieval and revoked/suspended partner retrieval BEFORE reading R2', async () => {
    const key = `properties/${partnerA.publicId}/2026-12/photo1.jpg`;

    // Unauthenticated
    const res1 = makeMockRes();
    await storageController.servePublicStorage(key, res1, { headers: {} } as any);
    expect(res1.statusCode).toBe(401);
    expect(storageService.readRaw).not.toHaveBeenCalled();

    // Revoked / suspended partner
    (db.one as jest.Mock).mockResolvedValueOnce(null);
    const res2 = makeMockRes();
    await storageController.servePublicStorage(key, res2, { user: partnerA, headers: {} } as any);
    expect(res2.statusCode).toBe(401);
    expect(storageService.readRaw).not.toHaveBeenCalled();
  });

  it('blocks Partner A from retrieving Partner B attached or unattached photographs BEFORE reading R2', async () => {
    const partnerBKey = `properties/${partnerB.publicId}/2026-12/secret.jpg`;

    // Attached to Partner B's property (even if key prefix matched Partner A!)
    const spoofedPrefixKey = `properties/${partnerA.publicId}/2026-12/attached-to-b.jpg`;
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ user_status: 'ACTIVE', grant_status: 'ACTIVE', grant_role_code: 'AGENT' })
      .mockResolvedValueOnce({ id: 10 })
      .mockResolvedValueOnce(null);
    (db.query as jest.Mock)
      .mockResolvedValueOnce([{ code: 'AGENT' }])
      .mockResolvedValueOnce([
        { property_id: 501, listed_by_user_id: partnerB.id, agent_id: null, builder_id: 22, deleted_at: null },
      ]);

    const resAttached = makeMockRes();
    await storageController.servePublicStorage(spoofedPrefixKey, resAttached, { user: partnerA, headers: {} } as any);
    expect(resAttached.statusCode).toBe(403);
    expect(storageService.readRaw).not.toHaveBeenCalled();

    // Unattached upload belonging to Partner B
    (db.one as jest.Mock).mockResolvedValueOnce({
      user_status: 'ACTIVE',
      grant_status: 'ACTIVE',
      grant_role_code: 'AGENT',
    });
    (db.query as jest.Mock)
      .mockResolvedValueOnce([{ code: 'AGENT' }])
      .mockResolvedValueOnce([]);

    const resUnattached = makeMockRes();
    await storageController.servePublicStorage(partnerBKey, resUnattached, { user: partnerA, headers: {} } as any);
    expect(resUnattached.statusCode).toBe(403);
    expect(storageService.readRaw).not.toHaveBeenCalled();
  });

  it('rejects malformed keys, encoded path traversal, private namespaces, and non-properties keys', async () => {
    const badKeys = [
      '../etc/passwd',
      'properties/%252e%252e/vault/doc.pdf',
      'vault/01J/kyc/passport.pdf',
      'documents/01J/file.pdf',
      'profiles/01J/avatar.jpg',
      'demo/properties/sample.jpg',
    ];
    for (const bad of badKeys) {
      (db.one as jest.Mock).mockResolvedValueOnce({
        user_status: 'ACTIVE',
        grant_status: 'ACTIVE',
        grant_role_code: 'AGENT',
      });
      (db.query as jest.Mock).mockResolvedValueOnce([{ code: 'AGENT' }]);
      const res = makeMockRes();
      await storageController.servePublicStorage(bad, res, { user: partnerA, headers: {} } as any);
      expect([400, 403]).toContain(res.statusCode);
      expect(storageService.readRaw).not.toHaveBeenCalled();
    }
  });

  it('rejects unauthorized upload folders and SVG/non-image uploads for partners', async () => {
    await expect(
      storageController.upload(
        partnerA,
        { originalname: 'doc.pdf', mimetype: 'application/pdf', buffer: Buffer.from('%PDF-1.4'), size: 8 } as any,
        'documents',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      storageService.store(
        { originalname: 'xss.svg', mimetype: 'image/svg+xml', buffer: SVG_BUFFER, size: SVG_BUFFER.length } as any,
        `properties/${partnerA.publicId}`,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('enforces cross-partner attachment blocks, cross-property cover/reorder/remove blocks, archived immutability, and city/state consistency', async () => {
    const config = makeConfig('PARTNER_ONBOARDING');
    const pAuth = new PartnerOnboardingAuthService(db as DatabaseService, config);
    const storageStub = { exists: jest.fn().mockResolvedValue(true) };
    const moduleRef = await Test.createTestingModule({
      providers: [
        PropertiesService,
        { provide: DatabaseService, useValue: db },
        { provide: AuditService, useValue: audit },
        { provide: NotificationsService, useValue: { send: jest.fn(), sendMany: jest.fn() } },
        { provide: StorageService, useValue: storageStub },
        { provide: PartnerOnboardingAuthService, useValue: pAuth },
      ],
    }).compile();
    const props = moduleRef.get(PropertiesService);

    // 1. Cross-partner image attachment rejected
    (db.one as jest.Mock).mockResolvedValueOnce({ id: 500, listed_by_user_id: partnerA.id, status: 'DRAFT' });
    await expect(
      props.attachImage(partnerA, 500, `properties/${partnerB.publicId}/2026-12/b.jpg`),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 2. Cross-property image reorder rejected
    (db.one as jest.Mock).mockResolvedValueOnce({ id: 500, listed_by_user_id: partnerA.id, status: 'DRAFT' });
    (db.query as jest.Mock).mockResolvedValueOnce([{ id: 1 }, { id: 2 }]);
    await expect(props.reorderImages(partnerA, 500, [1, 999])).rejects.toBeInstanceOf(ForbiddenException);

    // 3. Cross-property cover selection & removal rejected
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ id: 500, listed_by_user_id: partnerA.id, status: 'DRAFT' })
      .mockResolvedValueOnce(null);
    await expect(props.setCoverImage(partnerA, 500, 999)).rejects.toBeInstanceOf(NotFoundException);

    (db.one as jest.Mock)
      .mockResolvedValueOnce({ id: 500, listed_by_user_id: partnerA.id, status: 'DRAFT' })
      .mockResolvedValueOnce(null);
    await expect(props.removeImage(partnerA, 500, 999)).rejects.toBeInstanceOf(NotFoundException);

    // 4. Archived property media & field mutations rejected in PARTNER_ONBOARDING mode
    (db.one as jest.Mock).mockResolvedValueOnce({ id: 500, listed_by_user_id: partnerA.id, status: 'ARCHIVED' });
    await expect(
      props.attachImage(partnerA, 500, `properties/${partnerA.publicId}/2026-12/a.jpg`),
    ).rejects.toThrow(/Archived or inactive properties cannot be modified/i);

    (db.one as jest.Mock).mockResolvedValueOnce({ id: 500, listed_by_user_id: partnerA.id, status: 'ARCHIVED' });
    await expect(props.update(partnerA, 500, { title: 'Edit archived' } as any)).rejects.toThrow(
      /Archived or inactive properties cannot be modified/i,
    );

    // 5. Invalid city/state combination rejected in PARTNER_ONBOARDING mode
    (db.one as jest.Mock).mockResolvedValueOnce({ id: 500, listed_by_user_id: partnerA.id, status: 'DRAFT' });
    await expect(
      props.update(partnerA, 500, { city: 'Bengaluru', state: 'Maharashtra' } as any),
    ).rejects.toThrow(/does not match city/i);

    // 6. Duplicate photograph attachment on the same property is rejected (Phase 8F.1C fix)
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ id: 500, listed_by_user_id: partnerA.id, status: 'DRAFT' })
      .mockResolvedValueOnce({ property_id: 500 });
    await expect(
      props.attachImage(partnerA, 500, `properties/${partnerA.publicId}/2026-12/a.jpg`),
    ).rejects.toThrow(/already attached to this listing/i);
  });

  it('preserves public photograph retrieval with public Cache-Control and ETag for ACTIVE properties in FULL mode while denying anonymous access to private, draft, archived, and unattached photographs (SEC-8F2-01)', async () => {
    initStorage('FULL');

    // 1. Legitimate ACTIVE public property image succeeds anonymously with public Cache-Control
    (db.query as jest.Mock).mockResolvedValueOnce([{ status: 'ACTIVE', deleted_at: null }]);
    const res = makeMockRes();
    await storageController.servePublicStorage('properties/01JOWNER/2026-12/public.jpg', res, { headers: {} } as any);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toContain('public');
    expect(res.headers['etag']).toBe('"pub-etag"');
    expect(storageService.readPublicObject).toHaveBeenCalledTimes(1);

    // 2. Anonymous request for private-properties/* fails closed (401) in FULL mode before touching storage
    const resPrivNs = makeMockRes();
    await storageController.servePublicStorage(
      `private-properties/${partnerA.publicId}/2026-12/secret.png`,
      resPrivNs,
      { headers: {} } as any,
    );
    expect(resPrivNs.statusCode).toBe(401);
    expect(storageService.readPublicObject).toHaveBeenCalledTimes(1);

    // 3. Anonymous request for LISTED_PRIVATELY / DRAFT / ARCHIVED / unattached properties/* fails closed (401) in FULL mode
    for (const rows of [
      [{ status: 'LISTED_PRIVATELY', deleted_at: null }],
      [{ status: 'DRAFT', deleted_at: null }],
      [{ status: 'ARCHIVED', deleted_at: null }],
      [], // unattached upload
    ]) {
      (db.query as jest.Mock).mockResolvedValueOnce(rows);
      const r = makeMockRes();
      await storageController.servePublicStorage(
        `properties/${partnerA.publicId}/2026-12/priv.png`,
        r,
        { headers: {} } as any,
      );
      expect(r.statusCode).toBe(401);
    }
    expect(storageService.readPublicObject).toHaveBeenCalledTimes(1);
  });

  it('enforces SEC-8F2-02 projectId ownership in PARTNER_ONBOARDING and FULL modes and SEC-8F2-03 ER_DUP_ENTRY mapping on concurrent attachImage', async () => {
    // 1. PARTNER_ONBOARDING mode rejects non-null projectId
    initStorage('PARTNER_ONBOARDING');
    const partnerProps = new PropertiesService(
      db as DatabaseService,
      audit as unknown as AuditService,
      { send: jest.fn() } as unknown as NotificationsService,
      storageService,
      partnerAuth,
    );
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ user_status: 'ACTIVE', grant_status: 'ACTIVE', grant_role_code: 'AGENT', session_version: 1 }) // partnerAuth.evaluateUser
      .mockResolvedValueOnce({ id: 1 }) // owners
      .mockResolvedValueOnce({ id: 10 }) // agents
      .mockResolvedValueOnce(null); // builders
    await expect(
      partnerProps.create(partnerA, {
        title: 'Partner Project Injection Attempt',
        listingType: 'RENT',
        propertyType: 'APARTMENT',
        city: 'Bengaluru',
        state: 'Karnataka',
        projectId: 77,
      } as any),
    ).rejects.toThrow(/Builder project association is not available/i);

    // 2. FULL mode rejects Agent or foreign Builder projectId and allows owning Builder projectId
    initStorage('FULL');
    const fullProps = new PropertiesService(
      db as DatabaseService,
      audit as unknown as AuditService,
      { send: jest.fn() } as unknown as NotificationsService,
      storageService,
      partnerAuth,
    );
    const verifiedAgent: AuthUser = { ...partnerA, emailVerified: true, phoneVerified: true, contactVerified: true };
    const verifiedBuilder: AuthUser = { ...partnerB, emailVerified: true, phoneVerified: true, contactVerified: true };

    (db.one as jest.Mock).mockReset();
    (db.one as jest.Mock)
      .mockResolvedValueOnce(null) // owners
      .mockResolvedValueOnce({ id: 10 }) // agents
      .mockResolvedValueOnce(null); // builders
    await expect(
      fullProps.create(verifiedAgent, {
        title: 'Full Mode Agent Project Hijack',
        listingType: 'RENT',
        propertyType: 'APARTMENT',
        projectId: 77,
      } as any),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Builder attempting another builder's projectId -> ForbiddenException
    (db.one as jest.Mock).mockReset();
    (db.one as jest.Mock)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 20 }) // builderId = 20
      .mockResolvedValueOnce(null); // builder_projects WHERE id = 99 AND builder_id = 20 -> not found
    await expect(
      fullProps.create(verifiedBuilder, {
        title: 'Full Mode Foreign Builder Project',
        listingType: 'SALE',
        propertyType: 'VILLA',
        projectId: 99,
      } as any),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 3. SEC-8F2-03: ER_DUP_ENTRY during concurrent attachImage maps safely to 409 (same property) or 403 (different property)
    initStorage('PARTNER_ONBOARDING');
    (db.one as jest.Mock).mockReset();
    jest.spyOn(storageService, 'exists').mockResolvedValue(true);
    const dupErr: any = new Error('Duplicate entry');
    dupErr.code = 'ER_DUP_ENTRY';
    dupErr.errno = 1062;
    (db as any).insert = jest.fn().mockRejectedValueOnce(dupErr);
    const raceProps = new PropertiesService(
      db as DatabaseService,
      audit as unknown as AuditService,
      { send: jest.fn() } as unknown as NotificationsService,
      storageService,
      partnerAuth,
    );
    (db.one as jest.Mock)
      .mockResolvedValueOnce({ id: 500, listed_by_user_id: partnerA.id, status: 'DRAFT' }) // assertCanEdit
      .mockResolvedValueOnce(null) // pre-check SELECT missed due to race
      .mockResolvedValueOnce({ c: 0 }) // count
      .mockResolvedValueOnce({ property_id: 500 }); // post-ER_DUP_ENTRY lookup -> same property
    await expect(
      raceProps.attachImage(partnerA, 500, `private-properties/${partnerA.publicId}/2026-12/race.png`),
    ).rejects.toThrow(/already attached to this listing/i);
  });

  it('enforces SEC-8F2-09 LocalDriver filesystem containment, SEC-8F2-10 missing-image 404/503 without SVG fallback, and SEC-8F2-11 EXPECTED_APP_ACCESS_MODE', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'odibrick-8f3c-root-'));
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odibrick-8f3c-out-'));
    try {
      const driver = new LocalDriver(tmpRoot, { strictSingleRoot: true });
      const validKey = 'private-properties/01PARTNER/2026-12/ok.png';
      await driver.put(validKey, VALID_JPEG_BUFFER);
      expect(await driver.exists(validKey)).toBe(true);
      expect((await driver.getRaw(validKey)).equals(VALID_JPEG_BUFFER)).toBe(true);

      // Unsafe paths, traversal, Windows drive/ADS/reserved names rejected
      for (const badKey of [
        '../outside.png',
        '/etc/passwd',
        'C:\\Windows\\win.ini',
        'private-properties/a/file.png:ads',
        'private-properties/a/CON.png',
        'private-properties/%2e%2e/secret.png',
      ]) {
        expect(() => validateSafeStorageKey(badKey)).toThrow(BadRequestException);
      }

      // Missing private object throws NotFoundException (404), NEVER returns fallback SVG
      await expect(driver.getRaw('private-properties/01PARTNER/2026-12/missing.png')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(driver.getWithMeta('private-properties/01PARTNER/2026-12/missing.png')).rejects.toBeInstanceOf(
        NotFoundException,
      );

      // Symlink/junction escape check (best-effort where OS permits symlinks/junctions)
      const outsideFile = path.join(outsideDir, 'secret.txt');
      fs.writeFileSync(outsideFile, 'top-secret');
      const linkDir = path.join(tmpRoot, 'private-properties', '01PARTNER', 'link-escape');
      fs.mkdirSync(path.dirname(linkDir), { recursive: true });
      let linkCreated = false;
      try {
        fs.symlinkSync(outsideDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
        linkCreated = true;
      } catch {
        // Ignore if unprivileged environment disallows symlinks/junctions
      }
      if (linkCreated) {
        await expect(driver.getRaw('private-properties/01PARTNER/link-escape/secret.txt')).rejects.toBeInstanceOf(
          BadRequestException,
        );
      }

      // Mocked S3Driver.getRaw distinguishes NoSuchKey (404) vs outage (503) without SVG fallback
      const s3 = new S3Driver({ bucket: 'test-private-bucket', region: 'auto' });
      const sendSpy = jest.spyOn((s3 as any).client, 'send');
      const noSuchKeyErr: any = new Error('The specified key does not exist.');
      noSuchKeyErr.name = 'NoSuchKey';
      sendSpy.mockRejectedValueOnce(noSuchKeyErr);
      await expect(s3.getRaw('private-properties/a/missing.png')).rejects.toBeInstanceOf(NotFoundException);

      sendSpy.mockRejectedValueOnce(new Error('ECONNRESET socket hang up'));
      await expect(s3.getRaw('private-properties/a/outage.png')).rejects.toBeInstanceOf(ServiceUnavailableException);

      // SEC-8F2-11: EXPECTED_APP_ACCESS_MODE fails closed on missing or conflicting mode
      expect(
        resolveAppAccessMode({
          rawMode: 'PARTNER_ONBOARDING',
          requireExplicitMode: true,
          expectedMode: 'PARTNER_ONBOARDING',
        }),
      ).toBe('PARTNER_ONBOARDING');
      expect(() =>
        resolveAppAccessMode({
          rawMode: 'FULL',
          requireExplicitMode: true,
          expectedMode: 'PARTNER_ONBOARDING',
        }),
      ).toThrow(/Deployment mode mismatch/i);
      expect(() =>
        resolveAppAccessMode({
          rawMode: '',
          requireExplicitMode: false,
          expectedMode: 'PARTNER_ONBOARDING',
        }),
      ).toThrow(/must be explicitly set/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('enforces SEC-8F3D-01 unregistered private-properties fail-closed + safe upload compensation and SEC-8F3D-03 cleanup target verification', async () => {
    initStorage('PARTNER_ONBOARDING');
    const { verifyCleanupTarget } = require('../../cli/storage-cleanup-cli');

    // 1. Unregistered private-properties/<publicId>/... MUST fail closed (403) even when uploader prefix matches
    (db.query as jest.Mock).mockResolvedValueOnce([]); // not attached in property_images
    (db.one as jest.Mock).mockResolvedValueOnce(null); // no row in partner_media_uploads
    await expect(
      storageService.assertPartnerCanReadPropertyImage(
        partnerA,
        `private-properties/${partnerA.publicId}/2026-12/unregistered.png`,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 2. Upload registration failure with confirmed ABSENT DB state triggers compensating remove() + 503
    const removeSpy = jest.spyOn(storageService, 'remove').mockResolvedValueOnce(undefined);
    jest.spyOn(storageService, 'store').mockResolvedValueOnce({
      storageKey: `private-properties/${partnerA.publicId}/2026-12/comp.png`,
      sizeBytes: 128,
      checksum: 'a'.repeat(64),
      mimeType: 'image/png',
    });
    jest.spyOn(storageService, 'registerPartnerUpload').mockRejectedValueOnce(new Error('DB write failed'));
    jest.spyOn(storageService, 'inspectUploadRegistrationState').mockResolvedValueOnce('ABSENT');
    const auditFailSpy = jest
      .spyOn(storageService, 'recordUploadRegistrationFailure')
      .mockResolvedValueOnce(undefined);

    await expect(
      storageController.upload(
        partnerA,
        { buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), originalname: 'a.png' } as any,
        'properties',
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(removeSpy).toHaveBeenCalledWith(`private-properties/${partnerA.publicId}/2026-12/comp.png`);
    expect(auditFailSpy).toHaveBeenCalledWith(
      partnerA,
      `private-properties/${partnerA.publicId}/2026-12/comp.png`,
      true,
      'ABSENT',
    );

    // 3. Uncertain DB commit outcome ('UNKNOWN') does NOT delete physical object
    const removeSpy2 = jest.spyOn(storageService, 'remove').mockResolvedValueOnce(undefined);
    jest.spyOn(storageService, 'store').mockResolvedValueOnce({
      storageKey: `private-properties/${partnerA.publicId}/2026-12/uncertain.png`,
      sizeBytes: 128,
      checksum: 'b'.repeat(64),
      mimeType: 'image/png',
    });
    jest.spyOn(storageService, 'registerPartnerUpload').mockRejectedValueOnce(new Error('ETIMEDOUT'));
    jest.spyOn(storageService, 'inspectUploadRegistrationState').mockResolvedValueOnce('UNKNOWN');
    jest.spyOn(storageService, 'recordUploadRegistrationFailure').mockResolvedValueOnce(undefined);

    await expect(
      storageController.upload(
        partnerA,
        { buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), originalname: 'b.png' } as any,
        'properties',
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(removeSpy2).not.toHaveBeenCalledWith(`private-properties/${partnerA.publicId}/2026-12/uncertain.png`);

    // 4. SEC-8F3D-03 / SEC-8F3F-04 verifyCleanupTarget rejects missing or mismatched DB host/port/name & storage driver/bucket/endpoint
    const baseS3Target = {
      configuredDbHost: 'prod-db.aivencloud.example',
      configuredDbPort: 25060,
      configuredDbName: 'odibrick_prod',
      liveDbName: 'odibrick_prod',
      liveDbHostname: 'mysql-internal-node-1',
      driverName: 'S3' as const,
      configuredStorageTarget: 'odibrick-prod-r2',
      configuredS3Endpoint: 'https://acct123.r2.cloudflarestorage.com',
      expectedDbHost: 'prod-db.aivencloud.example',
      expectedDbPort: 25060,
      expectedDb: 'odibrick_prod',
      expectedStorageDriver: 'S3',
      expectedStorage: 'odibrick-prod-r2',
      expectedS3Endpoint: 'https://acct123.r2.cloudflarestorage.com',
    };

    expect(() => verifyCleanupTarget({ ...baseS3Target, expectedDbHost: '' })).toThrow(/expected-db-host/i);
    expect(() => verifyCleanupTarget({ ...baseS3Target, expectedDbHost: 'wrong-host.example' })).toThrow(/Database host mismatch/i);
    expect(() => verifyCleanupTarget({ ...baseS3Target, expectedDbPort: 3306 })).toThrow(/Database port mismatch/i);
    expect(() => verifyCleanupTarget({ ...baseS3Target, expectedDb: '' })).toThrow(/expected-db=/i);
    expect(() => verifyCleanupTarget({ ...baseS3Target, expectedDb: 'wrong_db' })).toThrow(/Database target mismatch/i);
    expect(() => verifyCleanupTarget({ ...baseS3Target, expectedStorageDriver: 'LOCAL' })).toThrow(/Storage driver mismatch/i);
    expect(() => verifyCleanupTarget({ ...baseS3Target, expectedStorage: 'wrong-bucket' })).toThrow(/S3 bucket mismatch/i);
    expect(() => verifyCleanupTarget({ ...baseS3Target, expectedS3Endpoint: '' })).toThrow(/expected-s3-endpoint/i);
    expect(() => verifyCleanupTarget({ ...baseS3Target, expectedS3Endpoint: 'https://other.r2.cloudflarestorage.com' })).toThrow(/S3 endpoint mismatch/i);
    expect(() => verifyCleanupTarget(baseS3Target)).not.toThrow();

    // LOCAL canonical root check
    expect(() =>
      verifyCleanupTarget({
        configuredDbHost: '127.0.0.1',
        configuredDbPort: 13307,
        configuredDbName: 'odibrick_phase8_test',
        liveDbName: 'odibrick_phase8_test',
        driverName: 'LOCAL',
        configuredStorageTarget: '/tmp/odibrick-test',
        expectedDbHost: '127.0.0.1',
        expectedDbPort: 13307,
        expectedDb: 'odibrick_phase8_test',
        expectedStorageDriver: 'LOCAL',
        expectedStorage: '/tmp/other-root',
      }),
    ).toThrow(/Local storage root mismatch/i);
  });

  it('Phase 8G.3A.1 (FINDING-2): enforces 4 MiB partner photo limit with 413 and no storage/DB writes, while preserving FULL 10 MB', async () => {
    const { PayloadTooLargeException } = await import('@nestjs/common');
    const { PARTNER_MAX_PHOTO_BYTES } = await import('../../config/configuration');

    const storageMock: any = {
      store: jest.fn().mockResolvedValue({
        storageKey: 'private-properties/01PARTNER/2026-12/ok.png',
        sizeBytes: PARTNER_MAX_PHOTO_BYTES,
        checksum: 'abc',
        mimeType: 'image/png',
      }),
      registerPartnerUpload: jest.fn().mockResolvedValue(undefined),
    };
    const ctrl = new StorageController(storageMock);
    const partnerUser: any = {
      id: 77,
      publicId: '01PARTNER',
      roles: ['AGENT'],
      partnerOnboarding: { accessMode: 'PARTNER_ONBOARDING', authorized: true, directPrivateListing: true },
    };
    const fullUser: any = {
      id: 78,
      publicId: '01FULL',
      roles: ['OWNER'],
      contactVerified: true,
    };

    // 1 byte over 4 MiB in PARTNER_ONBOARDING -> 413 PayloadTooLargeException, zero store/DB calls
    const overFile: any = {
      originalname: 'over.png',
      mimetype: 'image/png',
      size: PARTNER_MAX_PHOTO_BYTES + 1,
      buffer: Buffer.alloc(PARTNER_MAX_PHOTO_BYTES + 1),
    };
    await expect(ctrl.upload(partnerUser, overFile, 'properties')).rejects.toThrow(PayloadTooLargeException);
    expect(storageMock.store).not.toHaveBeenCalled();
    expect(storageMock.registerPartnerUpload).not.toHaveBeenCalled();

    // Exactly 4 MiB in PARTNER_ONBOARDING -> accepted
    const exactFile: any = {
      originalname: 'exact.png',
      mimetype: 'image/png',
      size: PARTNER_MAX_PHOTO_BYTES,
      buffer: Buffer.alloc(PARTNER_MAX_PHOTO_BYTES),
    };
    const res = await ctrl.upload(partnerUser, exactFile, 'properties');
    expect(res.storageKey).toContain('private-properties/01PARTNER/');
    expect(storageMock.store).toHaveBeenCalledTimes(1);
    expect(storageMock.registerPartnerUpload).toHaveBeenCalledTimes(1);

    // 5 MiB in FULL mode -> still accepted (10 MB FULL limit preserved)
    storageMock.store.mockClear();
    const fullFile: any = {
      originalname: 'full5mb.png',
      mimetype: 'image/png',
      size: 5 * 1024 * 1024,
      buffer: Buffer.alloc(5 * 1024 * 1024),
    };
    await ctrl.upload(fullUser, fullFile, 'properties');
    expect(storageMock.store).toHaveBeenCalledTimes(1);
  });
});
