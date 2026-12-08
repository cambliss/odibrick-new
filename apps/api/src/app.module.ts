import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { ScheduleModule } from '@nestjs/schedule';
import configuration, { DEFAULT_THROTTLE_LIMIT } from './config/configuration';
import { AppThrottlerGuard } from './common/auth/app-throttler.guard';

import { DatabaseModule } from './common/database/database.module';
import { AuditModule } from './common/audit/audit.module';
import { PartnerOnboardingAuthModule } from './common/auth/partner-onboarding-auth.module';
import { JwtAuthGuard } from './common/auth/jwt-auth.guard';
import { PartnerPortalGuard } from './common/auth/partner-portal.guard';
import { RolesGuard } from './common/auth/roles.guard';
import { ContactVerifiedGuard } from './common/auth/contact-verified.guard';
import { AllExceptionsFilter } from './common/http/http-exception.filter';

import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { KycModule } from './modules/kyc/kyc.module';
import { StorageModule } from './modules/storage/storage.module';
import { PropertiesModule } from './modules/properties/properties.module';
import { RentalModule } from './modules/rental/rental.module';
import { LegalModule } from './modules/legal/legal.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { InspectionsModule } from './modules/inspections/inspections.module';
import { OperationsModule } from './modules/operations/operations.module';
import { InsuranceModule } from './modules/insurance/insurance.module';
import { MarketingModule } from './modules/marketing/marketing.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { CommunicationsModule } from './modules/communications/communications.module';
import { ComplianceModule } from './modules/compliance/compliance.module';
import { AutomationModule } from './modules/automation/automation.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { RiskModule } from './modules/risk/risk.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { PersonalizationModule } from './modules/personalization/personalization.module';
import { AdminModule } from './modules/admin/admin.module';
import { HealthModule } from './modules/health/health.module';
import { PartnerOnboardingModule } from './modules/partner-onboarding/partner-onboarding.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [configuration], cache: true }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => [
        {
          name: 'default',
          ttl: 60_000,
          limit: config.get<number>('app.throttleLimit') ?? DEFAULT_THROTTLE_LIMIT,
        },
      ],
    }),
    ScheduleModule.forRoot(),
    DatabaseModule,
    AuditModule,
    PartnerOnboardingAuthModule,
    StorageModule,
    NotificationsModule,
    AuthModule,
    UsersModule,
    KycModule,
    PropertiesModule,
    RentalModule,
    PaymentsModule,
    LegalModule,
    InspectionsModule,
    OperationsModule,
    InsuranceModule,
    MarketingModule,
    CommunicationsModule,
    ComplianceModule,
    AutomationModule,
    AnalyticsModule,
    RiskModule,
    IntegrationsModule,
    PersonalizationModule,
    AdminModule,
    HealthModule,
    PartnerOnboardingModule,
  ],
  providers: [
    // SEC-8F2-07: Rate limiting FIRST so burst traffic is rejected before JWT verification,
    // Argon2id password hashing, or DB eligibility queries; then JWT auth, partner-portal
    // deny-by-default policy (no-op in FULL mode), role/permission checks, and contact OTP gate.
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PartnerPortalGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: ContactVerifiedGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
