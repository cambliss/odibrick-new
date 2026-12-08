import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { StorageModule } from '../storage/storage.module';
import { KycModule } from '../kyc/kyc.module';
import {
  BrevoEmailAdapter,
  DisabledEmailAdapter,
  MockTestEmailAdapter,
} from '../notifications/brevo-email.adapter';
import {
  DisabledMobileVerificationProvider,
  FirebaseMobileVerificationProvider,
} from './mobile-verification.provider';
import {
  ClamAvMalwareScanner,
  FailClosedQuarantineScanner,
} from './partner-document-scanner';
import { PartnerOnboardingController } from './partner-onboarding.controller';
import { PartnerOpsController } from './partner-ops.controller';
import { PartnerOpsReviewService } from './partner-ops-review.service';
import { PartnerTransactionalEmailService } from './partner-transactional-email.service';
import { ScanWorkerController } from './scan-worker.controller';
import { ScanWorkerService } from './scan-worker.service';
import { StaffMfaCryptoService } from './staff-mfa-crypto.service';
import { StaffMfaGuard } from './staff-mfa.guard';
import { StaffMfaService } from './staff-mfa.service';
import { StaffMfaController } from './staff-mfa.controller';
import {
  PARTNER_EMAIL_PROVIDER_TOKEN,
  PARTNER_MALWARE_SCANNER_TOKEN,
  PARTNER_MOBILE_PROVIDER_TOKEN,
  PartnerOnboardingService,
} from './partner-onboarding.service';

@Module({
  imports: [StorageModule, KycModule, JwtModule.register({})],
  controllers: [PartnerOnboardingController, PartnerOpsController, StaffMfaController, ScanWorkerController],
  providers: [
    PartnerOnboardingService,
    PartnerOpsReviewService,
    PartnerTransactionalEmailService,
    ScanWorkerService,
    StaffMfaCryptoService,
    StaffMfaGuard,
    StaffMfaService,
    {
      provide: PARTNER_EMAIL_PROVIDER_TOKEN,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const provider = (config.get<string>('providers.email') ?? 'log').trim().toLowerCase();
        const nodeEnv = config.get<string>('app.env') ?? 'development';
        if (provider === 'brevo') {
          return new BrevoEmailAdapter({
            apiKey: config.get<string>('partnerOnboarding.brevoApiKey') ?? '',
            senderEmail:
              config.get<string>('partnerOnboarding.brevoSenderEmail') || 'partners@odibrick.com',
            senderName:
              config.get<string>('partnerOnboarding.brevoSenderName') ||
              'Odibrick Partner Onboarding',
            apiBaseUrl:
              config.get<string>('partnerOnboarding.brevoApiBaseUrl') || 'https://api.brevo.com',
            timeoutMs: Number(config.get<number>('partnerOnboarding.brevoTimeoutMs') ?? 10_000),
            maxRetries: Number(config.get<number>('partnerOnboarding.brevoMaxRetries') ?? 2),
          });
        }
        if (provider === 'mock' && nodeEnv !== 'production') {
          return new MockTestEmailAdapter();
        }
        return new DisabledEmailAdapter();
      },
    },
    {
      provide: PARTNER_MOBILE_PROVIDER_TOKEN,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const provider = (
          config.get<string>('partnerOnboarding.mobileProvider') ?? 'disabled'
        )
          .trim()
          .toLowerCase();
        const nodeEnv = config.get<string>('app.env') ?? 'development';
        const projectId = (config.get<string>('partnerOnboarding.firebaseProjectId') ?? '').trim();
        if (provider === 'firebase' && projectId) {
          return new FirebaseMobileVerificationProvider({
            projectId,
            clientEmail: config.get<string>('partnerOnboarding.firebaseClientEmail') || undefined,
            privateKey: config.get<string>('partnerOnboarding.firebasePrivateKey') || undefined,
            nodeEnv,
            emulatorHost:
              config.get<string>('partnerOnboarding.firebaseAuthEmulatorHost') || undefined,
          });
        }
        return new DisabledMobileVerificationProvider();
      },
    },
    {
      provide: PARTNER_MALWARE_SCANNER_TOKEN,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const host = (config.get<string>('partnerOnboarding.clamavHost') ?? '').trim();
        if (host) {
          return new ClamAvMalwareScanner(
            host,
            Number(config.get<number>('partnerOnboarding.clamavPort') ?? 3310),
            Number(config.get<number>('partnerOnboarding.clamavTimeoutMs') ?? 10_000),
          );
        }
        return new FailClosedQuarantineScanner();
      },
    },
  ],
  exports: [PartnerOnboardingService, PartnerOpsReviewService],
})
export class PartnerOnboardingModule {}
