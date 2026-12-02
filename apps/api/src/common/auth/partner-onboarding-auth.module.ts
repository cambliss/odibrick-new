import { Global, Module } from '@nestjs/common';
import { PartnerOnboardingAuthService } from './partner-onboarding-auth.service';

@Global()
@Module({
  providers: [PartnerOnboardingAuthService],
  exports: [PartnerOnboardingAuthService],
})
export class PartnerOnboardingAuthModule {}
