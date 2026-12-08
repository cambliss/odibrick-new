import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Optional,
  Param,
  ParseIntPipe,
  PayloadTooLargeException,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request, Response } from 'express';
import * as path from 'path';
import { StorageService, DocumentCategory, detectFileSignature } from './storage.service';
import {
  AllowPartnerOnboardingWithoutContactOtp,
  CurrentUser,
  PartnerPortalSession,
  Public,
  RequirePermissions,
} from '../../common/auth/decorators';
import { AuthUser, STAFF_ROLES } from '../../common/auth/auth.types';
import { PartnerOnboardingAuthService } from '../../common/auth/partner-onboarding-auth.service';
import { PARTNER_MAX_PHOTO_BYTES } from '../../config/configuration';
import {
  AssignVerifierDto,
  CreateDocumentDto,
  RejectDocumentDto,
  RequestReplacementDto,
  VerifyDocumentDto,
} from './storage.dto';

const ALLOWED_UPLOAD_FOLDERS = new Set(['properties', 'documents', 'profiles', 'misc', 'inspections']);
const MAX_UPLOAD_SIZE_BYTES = 15_728_640; // 15 MB

const PRIVATE_STORAGE_SEGMENTS = new Set([
  'vault',
  'kyc',
  'agreements',
  'documents',
  'inspections',
  'misc',
  'legal',
  'contracts',
  'receipts',
  'disputes',
  'private',
  'private-kyc-applications',
]);

const LEGACY_PUBLIC_IMAGE_KEY = /^img_[a-zA-Z0-9_-]+$/;

/**
 * Validates and classifies a storage key requested via the public storage route.
 * Rejects traversal, double-encoding, null bytes, private namespaces, and any
 * key outside the conservative public allowlist.
 */
export function resolvePublicStorageKey(rawKey: string):
  | { ok: true; key: string; isPrivateNamespace?: boolean }
  | { ok: false; status: 400 | 403; message: string } {
  if (!rawKey || typeof rawKey !== 'string' || rawKey.includes('\0')) {
    return { ok: false, status: 400, message: 'Invalid storage key path.' };
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawKey);
  } catch {
    return { ok: false, status: 400, message: 'Invalid storage key path.' };
  }

  // Reject double-encoded traversal or separator smuggling (e.g. %252e%252e or %252f)
  if (/%2e|%2f|%5c|%00/i.test(decoded) || decoded.includes('\0') || decoded.includes('\\')) {
    return { ok: false, status: 400, message: 'Invalid storage key path.' };
  }

  const trimmed = decoded.replace(/^\/+/, '');
  if (!trimmed) {
    return { ok: false, status: 400, message: 'Invalid storage key path.' };
  }

  const segments = trimmed.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return { ok: false, status: 400, message: 'Invalid storage key path.' };
  }

  const lowerSegments = segments.map((s) => s.toLowerCase());
  if (lowerSegments.some((seg) => PRIVATE_STORAGE_SEGMENTS.has(seg))) {
    return { ok: false, status: 403, message: 'Direct access to protected storage files is prohibited.' };
  }

  const first = lowerSegments[0];
  if (first === 'private-properties') {
    return { ok: true, key: trimmed, isPrivateNamespace: true };
  }
  const isAllowedPublic =
    first === 'properties' ||
    first === 'profiles' ||
    first === 'prop' ||
    (first === 'demo' && lowerSegments[1] === 'properties') ||
    (segments.length === 1 && LEGACY_PUBLIC_IMAGE_KEY.test(segments[0]));

  if (!isAllowedPublic) {
    return { ok: false, status: 403, message: 'Direct access to protected storage files is prohibited.' };
  }

  return { ok: true, key: trimmed, isPrivateNamespace: false };
}

@Controller()
export class StorageController {
  constructor(
    private readonly storage: StorageService,
    @Optional() private readonly partnerAuth?: PartnerOnboardingAuthService,
  ) {}

  /** Raw file upload: stores file and returns storageKey & checksum */
  @Post('uploads')
  @AllowPartnerOnboardingWithoutContactOtp()
  @PartnerPortalSession()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_SIZE_BYTES } }))
  async upload(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File,
    @Body('folder') folder = 'misc',
  ) {
    if (!file || !file.buffer) {
      throw new BadRequestException('A file is required for upload.');
    }

    const cleanFolder = (folder || 'misc').trim();
    if (
      cleanFolder.includes('..') ||
      cleanFolder.includes('/') ||
      cleanFolder.includes('\\') ||
      !ALLOWED_UPLOAD_FOLDERS.has(cleanFolder)
    ) {
      throw new BadRequestException(
        `Invalid upload folder "${folder}". Permitted folders: ${Array.from(ALLOWED_UPLOAD_FOLDERS).join(', ')}`,
      );
    }

    // Contact-unverified partners using the Phase 8B onboarding exception, and every account
    // inside the restricted partner portal (Phase 8C), may ONLY upload property photographs.
    const isStaff = user.roles?.some((r) => STAFF_ROLES.includes(r));
    const inPartnerPortal = user.partnerOnboarding?.accessMode === 'PARTNER_ONBOARDING';
    if (!isStaff && (inPartnerPortal || user.contactVerified === false) && cleanFolder !== 'properties') {
      throw new ForbiddenException(
        'Partner onboarding contact exception is limited to property photograph uploads.',
      );
    }

    // Phase 8G.3A.1 (FINDING-2): Enforce 4 MiB partner-mode photograph upload limit
    // (compatible with Netlify Functions) while preserving FULL-mode 10 MB uploads.
    if (inPartnerPortal && cleanFolder === 'properties') {
      const actualBytes = file.buffer?.length ?? file.size ?? 0;
      if (actualBytes > PARTNER_MAX_PHOTO_BYTES) {
        throw new PayloadTooLargeException(
          'Photograph exceeds the 4 MB maximum upload size for the partner portal. Please compress or resize the image and try again.',
        );
      }
    }

    // SEC-8F2-01: Store private partner onboarding uploads in an explicitly private
    // namespace (`private-properties/<publicId>/...`) that can NEVER be served anonymously
    // even if APP_ACCESS_MODE=FULL or a mismatched database is accidentally configured.
    const targetPrefix =
      inPartnerPortal && cleanFolder === 'properties'
        ? `private-properties/${user.publicId}`
        : `${cleanFolder}/${user.publicId}`;
    const stored = await this.storage.store(file, targetPrefix);
    if (
      targetPrefix.startsWith('private-properties/') &&
      typeof this.storage.registerPartnerUpload === 'function'
    ) {
      try {
        await this.storage.registerPartnerUpload(user.id, stored.storageKey, stored.sizeBytes, stored.checksum);
      } catch {
        // SEC-8F3D-01: Inspect whether the DB write actually committed before compensating.
        // Only remove the physical object if DB positively confirms it is absent (never delete
        // an object whose DB commit succeeded despite a transport error). Even if compensation
        // fails, unregistered `private-properties/` keys remain inaccessible (fail-closed).
        const dbState =
          typeof this.storage.inspectUploadRegistrationState === 'function'
            ? await this.storage.inspectUploadRegistrationState(stored.storageKey)
            : 'UNKNOWN';
        let compensated = false;
        if (dbState === 'ABSENT' && typeof this.storage.remove === 'function') {
          try {
            await this.storage.remove(stored.storageKey);
            compensated = true;
          } catch {
            compensated = false;
          }
        }
        if (typeof this.storage.recordUploadRegistrationFailure === 'function') {
          await this.storage.recordUploadRegistrationFailure(user, stored.storageKey, compensated, dbState);
        }
        throw new ServiceUnavailableException('Failed to register uploaded photograph. Please try again.');
      }
    }
    return {
      storageKey: stored.storageKey,
      sizeBytes: stored.sizeBytes,
      checksum: stored.checksum,
    };
  }

  /** Create/register document in the governance vault */
  @Post('documents')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_SIZE_BYTES } }))
  async createDocument(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File,
    @Body() body: CreateDocumentDto,
    @Req() req: Request,
  ) {
    if (!file || !file.buffer) {
      throw new BadRequestException('A file is required to create a document.');
    }

    const category = (body.category || 'OTHER') as DocumentCategory;
    const stored = await this.storage.store(
      file,
      `vault/${user.publicId}/${category.toLowerCase()}`,
    );
    return this.storage.registerDocument(
      {
        user,
        file: stored,
        category,
        documentType: body.documentType,
        title: body.title ?? file.originalname,
        contextType: body.contextType,
        contextId: body.contextId ? Number(body.contextId) : undefined,
        visibility: body.visibility,
        expiryDate: body.expiryDate,
      },
      req,
    );
  }

  /** List documents with full contextual filters and pagination */
  @Get('documents')
  vault(
    @CurrentUser() user: AuthUser,
    @Query('category') category?: string,
    @Query('documentType') documentType?: string,
    @Query('contextType') contextType?: string,
    @Query('contextId') contextId?: string,
    @Query('status') status?: string,
    @Query('verificationStatus') verificationStatus?: string,
    @Query('ownerUserId') ownerUserId?: string,
    @Query('search') search?: string,
    @Query('onlyActive') onlyActive?: string,
    @Query('page') page?: string,
    @Query('perPage') perPage?: string,
  ) {
    return this.storage.listVault(user, {
      category,
      documentType,
      contextType,
      contextId: contextId ? Number(contextId) : undefined,
      verificationStatus: verificationStatus || status,
      ownerUserId: ownerUserId ? Number(ownerUserId) : undefined,
      search,
      onlyActive: onlyActive !== undefined ? onlyActive === 'true' || onlyActive === '1' : true,
      page: page ? Number(page) : undefined,
      perPage: perPage ? Number(perPage) : undefined,
    });
  }

  /** Retrieve single document with RBAC sanitization */
  @Get('documents/:id')
  async getDocument(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.storage.getDocument(user, id);
  }

  /** Get short-lived HMAC signed link for secure viewing */
  @Get('documents/:id/link')
  link(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.storage.signedLink(user, id);
  }

  /** Replace document by uploading a new version */
  @Post('documents/:id/replace')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 25_000_000 } }))
  async replaceDocument(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @UploadedFile() file: Express.Multer.File,
    @Body('title') title?: string,
    @Body('expiryDate') expiryDate?: string,
    @Req() req?: Request,
  ) {
    return this.storage.createVersion(user, id, file, { title, expiryDate }, req);
  }

  /** Submit document for verification review */
  @Post('documents/:id/submit-review')
  async submitReview(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Req() req: Request,
  ) {
    return this.storage.submitForReview(user, id, req);
  }

  /** Verify document (Staff / Verifier only) */
  @Post('documents/:id/verify')
  @RequirePermissions('document.verify')
  async verifyDocument(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VerifyDocumentDto,
    @Req() req: Request,
  ) {
    return this.storage.verifyDocument(user, id, dto, req);
  }

  /** Reject document (Staff / Verifier only) */
  @Post('documents/:id/reject')
  @RequirePermissions('document.verify')
  async rejectDocument(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RejectDocumentDto,
    @Req() req: Request,
  ) {
    return this.storage.rejectDocument(user, id, dto, req);
  }

  /** Request replacement for document (Staff / Verifier only) */
  @Post('documents/:id/request-replacement')
  @RequirePermissions('document.verify')
  async requestReplacement(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RequestReplacementDto,
    @Req() req: Request,
  ) {
    return this.storage.requestReplacement(user, id, dto, req);
  }

  /** Archive document */
  @Post('documents/:id/archive')
  async archiveDocument(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Req() req: Request,
  ) {
    return this.storage.archiveDocument(user, id, req);
  }

  /** Assign verifier to document */
  @Post('documents/:id/assign')
  @RequirePermissions('document.assign')
  async assignVerifier(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AssignVerifierDto,
    @Req() req: Request,
  ) {
    return this.storage.assignVerifier(user, id, dto.verifierId, req);
  }

  /**
   * Secure document download / stream endpoint.
   * If query parameters u, exp, sig are present, validates signed token.
   * Otherwise checks caller's authenticated session.
   */
  @Public()
  @Get('documents/:id/download')
  async download(
    @Param('id', ParseIntPipe) id: number,
    @Query('u') u: string,
    @Query('exp') exp: string,
    @Query('sig') sig: string,
    @CurrentUser() user: AuthUser,
    @Res() res: Response,
  ) {
    let file: { buffer: Buffer; mimeType: string; filename: string };
    if (exp && sig && u) {
      file = await this.storage.readSigned(id, Number(u), Number(exp), sig);
    } else if (user) {
      file = await this.storage.streamAuthenticated(user, id);
    } else {
      res.status(401).json({ statusCode: 401, message: 'Unauthorized access to document.' });
      return;
    }

    res.setHeader('Content-Type', file.mimeType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${encodeURIComponent(file.filename)}"`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(file.buffer);
  }

  /**
   * Media/storage file serving endpoint for property photos.
   * - In FULL mode: serves public property/profile/demo assets with public caching.
   * - In PARTNER_ONBOARDING mode (Phase 8D.2): requires a live, re-validated partner session
   *   (@PartnerPortalSession) AND enforces authoritative per-object ownership BEFORE touching R2.
   *   Served strictly with `Cache-Control: private, no-store`, `Vary: Cookie`, `X-Content-Type-Options: nosniff`.
   */
  @Public()
  @PartnerPortalSession()
  @Get('storage/:key(*)')
  async servePublicStorage(@Param('key') key: string, @Res() res: Response, @Req() req?: Request) {
    const resolved = resolvePublicStorageKey(key);
    if (!resolved.ok) {
      res.status(resolved.status).json({ statusCode: resolved.status, message: resolved.message });
      return;
    }

    const normalizedKey = resolved.key;
    const isPrivateNamespace = resolved.isPrivateNamespace === true;
    const partnerPortal =
      this.partnerAuth?.isPartnerOnboardingMode() === true ||
      (req as any)?.user?.partnerOnboarding?.accessMode === 'PARTNER_ONBOARDING';

    let serveAsPrivate = partnerPortal || isPrivateNamespace;

    if (partnerPortal || isPrivateNamespace) {
      const user = (req as any)?.user as AuthUser | undefined;
      if (!user) {
        res.status(401).json({ statusCode: 401, message: 'Sign in to continue.' });
        return;
      }
      if (partnerPortal && this.partnerAuth) {
        const eligibility = await this.partnerAuth.evaluatePortalEligibility(user.id, {
          sessionVersion: user.sessionVersion,
          requireSessionVersion: true,
          tokenIssuedAtSec: user.tokenIssuedAt,
        });
        if (!eligibility.allowed) {
          res.status(401).json({ statusCode: 401, message: 'Session is not authorized.' });
          return;
        }
      }
      try {
        await this.storage.assertPartnerCanReadPropertyImage(user, normalizedKey);
      } catch (err: any) {
        const status = err instanceof UnauthorizedException ? 401 : err instanceof ForbiddenException ? 403 : 404;
        res.status(status).json({
          statusCode: status,
          message: status === 401 ? 'Sign in to continue.' : 'Access denied.',
        });
        return;
      }
    } else if (
      normalizedKey.startsWith('properties/') &&
      typeof this.storage.assertFullModePropertyMediaAccess === 'function'
    ) {
      // SEC-8F2-01: Defense-in-depth in FULL mode — never serve DRAFT, LISTED_PRIVATELY,
      // ARCHIVED, or unattached `properties/*` uploads anonymously.
      try {
        const access = await this.storage.assertFullModePropertyMediaAccess(
          normalizedKey,
          (req as any)?.user as AuthUser | undefined,
        );
        if (access.isPrivate) {
          serveAsPrivate = true;
        }
      } catch (err: any) {
        const status = err instanceof UnauthorizedException ? 401 : err instanceof ForbiddenException ? 403 : 404;
        res.status(status).json({
          statusCode: status,
          message: status === 401 ? 'Sign in to continue.' : 'Access denied.',
        });
        return;
      }
    }

    try {
      const result = serveAsPrivate
        ? await (async () => {
            const buffer = await this.storage.readRaw(normalizedKey);
            const detected = detectFileSignature(buffer);
            if (!detected || !detected.mime.startsWith('image/')) {
              throw new ForbiddenException('Access denied.');
            }
            return {
              buffer,
              isFallback: false,
              isSvgPlaceholder: false,
              etag: '',
              mimeType: detected.mime,
            };
          })()
        : this.storage.readPublicObject
          ? await this.storage.readPublicObject(normalizedKey)
          : await (async () => {
              const buffer = await this.storage.readRaw(normalizedKey);
              const ext = path.extname(normalizedKey).toLowerCase();
              const detected = detectFileSignature(buffer);
              let mimeType = 'application/octet-stream';
              if (detected) mimeType = detected.mime;
              else if (buffer.slice(0, 200).toString('utf8').includes('<svg')) mimeType = 'image/svg+xml';
              else if (['.jpg', '.jpeg', '.jfif', '.jfi'].includes(ext)) mimeType = 'image/jpeg';
              else if (ext === '.png') mimeType = 'image/png';
              else if (ext === '.webp') mimeType = 'image/webp';
              else if (ext === '.avif') mimeType = 'image/avif';
              else if (['.heic', '.heif'].includes(ext)) mimeType = 'image/heic';
              else if (ext === '.gif') mimeType = 'image/gif';
              else if (ext === '.svg') mimeType = 'image/svg+xml';
              else if (ext === '.pdf') mimeType = 'application/pdf';
              return {
                buffer,
                isFallback: false,
                isSvgPlaceholder: mimeType === 'image/svg+xml',
                etag: `"len-${buffer.length}"`,
                mimeType,
              };
            })();

      if (serveAsPrivate) {
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Vary', 'Cookie');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        res.setHeader('Content-Type', result.mimeType);
        res.setHeader('Content-Length', result.buffer.length);
        res.send(result.buffer);
        return;
      }

      const mediaStatus = result.isFallback
        ? 'missing-fallback'
        : result.isSvgPlaceholder
          ? 'placeholder'
          : 'stored';
      const cacheControl = result.isFallback
        ? 'public, max-age=60, must-revalidate'
        : 'public, max-age=86400, stale-while-revalidate=604800';

      res.setHeader('ETag', result.etag);
      res.setHeader('Cache-Control', cacheControl);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Odibrick-Media-Status', mediaStatus);

      const ifNoneMatch = req?.headers?.['if-none-match'];
      if (ifNoneMatch && ifNoneMatch === result.etag) {
        res.status(304).end();
        return;
      }

      res.setHeader('Content-Type', result.mimeType);
      res.setHeader('Content-Length', result.buffer.length);
      res.send(result.buffer);
    } catch (err: any) {
      if (err instanceof UnauthorizedException) {
        res.status(401).json({ statusCode: 401, message: 'Sign in to continue.' });
        return;
      }
      if (err instanceof ForbiddenException) {
        res.status(403).json({ statusCode: 403, message: 'Access denied.' });
        return;
      }
      if (err?.status === 503) {
        res.status(503).json({ statusCode: 503, message: 'Storage temporarily unavailable.' });
        return;
      }
      res.status(404).json({ statusCode: 404, message: 'File not found in storage.' });
    }
  }
}


