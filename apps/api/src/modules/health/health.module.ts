import { Controller, Get, Module } from '@nestjs/common';
import { DatabaseService } from '../../common/database/database.service';
import { StorageService } from '../storage/storage.service';
import { PartnerPortalPublic, Public } from '../../common/auth/decorators';
import { PartnerOnboardingAuthService } from '../../common/auth/partner-onboarding-auth.service';

@Controller('health')
export class HealthController {
  constructor(
    private readonly db: DatabaseService,
    private readonly storage: StorageService,
    private readonly partnerAuth: PartnerOnboardingAuthService,
  ) {}

  @Public()
  @PartnerPortalPublic()
  @Get()
  async check() {
    const started = Date.now();
    let database = 'down';
    try {
      await this.db.query('SELECT 1');
      database = 'up';
    } catch {
      database = 'down';
    }

    const storageHealth = await this.storage.checkHealth();
    const status = database === 'up' && storageHealth.status === 'up' ? 'ok' : 'degraded';

    // The restricted partner portal exposes only an overall status — no driver or dependency detail.
    if (this.partnerAuth.isPartnerOnboardingMode()) {
      return { status, timestamp: new Date().toISOString() };
    }

    return {
      status,
      database,
      storage: {
        driver: storageHealth.driver,
        status: storageHealth.status,
      },
      latencyMs: Date.now() - started,
      timestamp: new Date().toISOString(),
    };
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}
