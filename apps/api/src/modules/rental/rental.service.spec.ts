import { Test } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { RentalService } from './rental.service';
import { DatabaseService } from '../../common/database/database.service';
import { AuditService } from '../../common/audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CommunicationsService } from '../communications/communications.service';
import { ConversationContextType } from '../communications/communications.dto';
import { AuthUser } from '../../common/auth/auth.types';

const tenant: AuthUser = {
  id: 20, publicId: 'U20', email: 'tenant@example.com', fullName: 'Test Tenant',
  roles: ['TENANT'], permissions: ['application.create', 'enquiry.create'],
};

const owner: AuthUser = {
  id: 10, publicId: 'U10', email: 'owner@example.com', fullName: 'Property Owner',
  roles: ['OWNER'], permissions: ['property.create', 'application.decide'],
};

const admin: AuthUser = {
  id: 1, publicId: 'U1', email: 'admin@odibrick.com', fullName: 'Super Admin',
  roles: ['SUPER_ADMIN'], permissions: ['tenancy.manage'],
};

describe('RentalService', () => {
  let service: RentalService;
  let db: jest.Mocked<Partial<DatabaseService>>;
  let audit: jest.Mocked<Partial<AuditService>>;
  let notify: jest.Mocked<Partial<NotificationsService>>;
  let comms: jest.Mocked<Partial<CommunicationsService>>;

  beforeEach(async () => {
    db = {
      one: jest.fn(),
      query: jest.fn().mockResolvedValue([]),
      insert: jest.fn().mockResolvedValue(1),
      update: jest.fn().mockResolvedValue(1),
      execute: jest.fn().mockResolvedValue({ affectedRows: 1, insertId: 1 } as any),
      transaction: jest.fn(async (fn: any) => fn({
        execute: jest.fn().mockResolvedValue([{ insertId: 99, affectedRows: 1 }]),
      })),
      nextSequence: jest.fn().mockResolvedValue(1),
    };
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    notify = {
      send: jest.fn().mockResolvedValue(undefined),
      sendMany: jest.fn().mockResolvedValue(undefined),
    };
    comms = {
      getOrCreateConversation: jest.fn().mockResolvedValue({ id: 501, context_type: 'ENQUIRY', context_id: 77 }),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        RentalService,
        { provide: DatabaseService, useValue: db },
        { provide: AuditService, useValue: audit },
        { provide: NotificationsService, useValue: notify },
        { provide: CommunicationsService, useValue: comms },
      ],
    }).compile();

    service = moduleRef.get(RentalService);
  });

  describe('createEnquiry', () => {
    it('blocks enquiry creation when email or mobile OTP verification is incomplete', async () => {
      const unverifiedTenant: AuthUser = {
        ...tenant,
        emailVerified: true,
        phoneVerified: false,
        contactVerified: false,
      };
      await expect(service.createEnquiry(unverifiedTenant, { propertyId: 101 })).rejects.toThrow(
        /Verify your mobile number via OTP/i,
      );
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('disallows an owner from enquiring about their own property', async () => {
      (db.one as jest.Mock).mockResolvedValueOnce({ id: 101, listed_by_user_id: owner.id, title: 'Villa' });
      await expect(service.createEnquiry(owner, { propertyId: 101 })).rejects.toThrow(
        /cannot enquire about your own listing/i,
      );
    });

    it('returns ALREADY_SENT when an enquiry was already made in the past 24 hours, passing the original enquiry message without duplicating leads or notifications', async () => {
      (db.one as jest.Mock)
        .mockResolvedValueOnce({ id: 101, listed_by_user_id: 999, title: 'Villa' }) // activeProperty
        .mockResolvedValueOnce({ id: 50, message: 'Original tenant question' }); // recent enquiry check
      (comms.getOrCreateConversation as jest.Mock).mockResolvedValueOnce({ id: 500 });

      const res = await service.createEnquiry(tenant, { propertyId: 101, message: 'Retry message' });
      expect(res.status).toBe('ALREADY_SENT');
      expect(res.id).toBe(50);
      expect(res.conversationId).toBe(500);
      expect(db.insert).not.toHaveBeenCalled();
      expect(notify.send).not.toHaveBeenCalled();
      expect(comms.getOrCreateConversation).toHaveBeenCalledWith(
        ConversationContextType.ENQUIRY,
        50,
        undefined,
        'Original tenant question',
        tenant,
      );
    });

    it('falls back to dto.message when a deduplicated enquiry has no stored message', async () => {
      (db.one as jest.Mock)
        .mockResolvedValueOnce({ id: 101, listed_by_user_id: 999, title: 'Villa' })
        .mockResolvedValueOnce({ id: 51, message: null });
      (comms.getOrCreateConversation as jest.Mock).mockResolvedValueOnce({ id: 501 });

      const res = await service.createEnquiry(tenant, { propertyId: 101, message: 'Follow-up question' });
      expect(res.status).toBe('ALREADY_SENT');
      expect(res.conversationId).toBe(501);
      expect(notify.send).not.toHaveBeenCalled();
      expect(comms.getOrCreateConversation).toHaveBeenCalledWith(
        ConversationContextType.ENQUIRY,
        51,
        undefined,
        'Follow-up question',
        tenant,
      );
    });

    it('successfully creates an enquiry, starts its ENQUIRY conversation, notifies the lister, and does not create an application', async () => {
      (db.one as jest.Mock)
        .mockResolvedValueOnce({ id: 101, listed_by_user_id: 10, title: 'Villa Green' })
        .mockResolvedValueOnce(null); // no recent enquiry
      (db.insert as jest.Mock).mockResolvedValueOnce(77);

      const res = await service.createEnquiry(tenant, { propertyId: 101, message: 'When can I visit?' });
      expect(res.status).toBe('NEW');
      expect(res.id).toBe(77);
      expect(res.conversationId).toBe(501);
      expect(db.insert).toHaveBeenCalledTimes(1);
      expect(db.insert).toHaveBeenCalledWith('enquiries', expect.objectContaining({
        property_id: 101,
        tenant_user_id: tenant.id,
        message: 'When can I visit?',
      }));
      expect(db.insert).not.toHaveBeenCalledWith('applications', expect.anything());
      expect(comms.getOrCreateConversation).toHaveBeenCalledWith(
        ConversationContextType.ENQUIRY,
        77,
        undefined,
        'When can I visit?',
        tenant,
      );
      expect(db.execute).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE properties SET enquiry_count'),
        [101],
      );
      expect(notify.send).toHaveBeenCalledWith(10, 'APPLICATION_SUBMITTED', expect.objectContaining({
        actionUrl: '/dashboard/leads',
      }));
      expect(audit.record).toHaveBeenCalled();
    });

    it('omits conversationId when getOrCreateConversation does not return a valid id', async () => {
      (db.one as jest.Mock)
        .mockResolvedValueOnce({ id: 101, listed_by_user_id: 10, title: 'Villa Green' })
        .mockResolvedValueOnce(null);
      (db.insert as jest.Mock).mockResolvedValueOnce(78);
      (comms.getOrCreateConversation as jest.Mock).mockResolvedValueOnce(null);

      const res = await service.createEnquiry(tenant, { propertyId: 101, message: 'Hello' });
      expect(res.status).toBe('NEW');
      expect(res.id).toBe(78);
      expect('conversationId' in res).toBe(false);
    });

    it('rolls back the saved enquiry and enquiry_count if conversation creation fails', async () => {
      (db.one as jest.Mock)
        .mockResolvedValueOnce({ id: 101, listed_by_user_id: 10, title: 'Villa Green' })
        .mockResolvedValueOnce(null);
      (db.insert as jest.Mock).mockResolvedValueOnce(79);
      (comms.getOrCreateConversation as jest.Mock).mockRejectedValueOnce(
        new Error('Conversation insert failed'),
      );

      await expect(
        service.createEnquiry(tenant, { propertyId: 101, message: 'Is it available?' }),
      ).rejects.toThrow('Conversation insert failed');

      expect(db.execute).toHaveBeenCalledWith('DELETE FROM enquiries WHERE id = ?', [79]);
      expect(db.execute).toHaveBeenCalledWith(
        'UPDATE properties SET enquiry_count = GREATEST(enquiry_count - 1, 0) WHERE id = ?',
        [101],
      );
      expect(notify.send).not.toHaveBeenCalled();
    });
  });

  describe('decide', () => {
    it('throws NotFoundException if application does not exist', async () => {
      (db.one as jest.Mock).mockResolvedValueOnce(null);
      await expect(service.decide(owner, 999, { decision: 'REJECT' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('throws ForbiddenException if a non-owner without permissions tries to decide', async () => {
      const unauthorizedUser: AuthUser = { ...tenant, permissions: [] };
      (db.one as jest.Mock).mockResolvedValueOnce({ id: 12, listed_by_user_id: 999 });
      await expect(service.decide(unauthorizedUser, 12, { decision: 'ACCEPT' })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('rejects an application cleanly with decision notes and APPLICATION_REJECTED notification', async () => {
      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 12,
        listed_by_user_id: owner.id,
        tenant_user_id: tenant.id,
        title: 'Penthouse',
        status: 'SUBMITTED',
      });

      const res = await service.decide(owner, 12, {
        decision: 'REJECT',
        note: 'Credit score below threshold',
      });
      expect(res.status).toBe('REJECTED');
      expect(db.execute).toHaveBeenCalledWith(
        expect.stringContaining("SET status = 'REJECTED'"),
        [owner.id, 'Credit score below threshold', 12],
      );
      expect(notify.send).toHaveBeenCalledWith(
        tenant.id,
        'APPLICATION_REJECTED',
        expect.objectContaining({ actionUrl: '/dashboard/applications?applicationId=12' }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          actor: owner,
          action: 'application.rejected',
          objectId: 12,
          metadata: expect.objectContaining({ note: 'Credit score below threshold' }),
        }),
      );
    });

    it('denies cross-property decision by another owner/agent even if they hold application.decide permission', async () => {
      const otherAgent: AuthUser = {
        id: 88,
        publicId: 'U88',
        email: 'other-agent@example.com',
        fullName: 'Other Agent',
        roles: ['AGENT'],
        permissions: ['application.decide'],
      };
      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 13,
        listed_by_user_id: owner.id,
        tenant_user_id: tenant.id,
        title: '1 BHK studio in Viman Nagar',
        status: 'SUBMITTED',
      });
      await expect(service.decide(otherAgent, 13, { decision: 'REJECT' })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('records audit and sends tenant notification on SHORTLIST, and is idempotent on retry', async () => {
      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 13,
        listed_by_user_id: owner.id,
        tenant_user_id: tenant.id,
        title: '1 BHK studio',
        status: 'SUBMITTED',
      });
      const first = await service.decide(owner, 13, { decision: 'SHORTLIST', note: 'Strong profile' });
      expect(first.status).toBe('SHORTLISTED');
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'application.shortlisted', objectId: 13 }),
      );
      expect(notify.send).toHaveBeenCalledWith(
        tenant.id,
        'APPLICATION_SHORTLISTED',
        expect.objectContaining({ actionUrl: '/dashboard/applications?applicationId=13' }),
      );

      // Retry when already SHORTLISTED should not duplicate audit or notifications
      (audit.record as jest.Mock).mockClear();
      (notify.send as jest.Mock).mockClear();
      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 13,
        listed_by_user_id: owner.id,
        tenant_user_id: tenant.id,
        title: '1 BHK studio',
        status: 'SHORTLISTED',
      });
      const retry = await service.decide(owner, 13, { decision: 'SHORTLIST' });
      expect(retry).toEqual({ status: 'SHORTLISTED', alreadyShortlisted: true });
      expect(audit.record).not.toHaveBeenCalled();
      expect(notify.send).not.toHaveBeenCalled();
    });

    it('rejects ACCEPT when move-in date is in the past', async () => {
      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 13,
        listed_by_user_id: owner.id,
        listed_by_role: 'OWNER',
        tenant_user_id: tenant.id,
        title: '1 BHK studio',
        status: 'SUBMITTED',
        move_in_date: '2020-01-01',
      });
      await expect(service.decide(owner, 13, { decision: 'ACCEPT' })).rejects.toThrow(/in the past/i);
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('rejects ACCEPT when tenant KYC is not VERIFIED', async () => {
      (db.one as jest.Mock)
        .mockResolvedValueOnce({
          id: 13,
          listed_by_user_id: owner.id,
          listed_by_role: 'OWNER',
          tenant_user_id: tenant.id,
          title: '1 BHK studio',
          status: 'SUBMITTED',
          move_in_date: '2099-06-01',
        })
        .mockResolvedValueOnce({ status: 'PENDING' });
      await expect(service.decide(owner, 13, { decision: 'ACCEPT' })).rejects.toThrow(/KYC.*VERIFIED/i);
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('blocks ACCEPT on an agent-listed property when no verified legal owner is linked', async () => {
      const agentUser: AuthUser = {
        id: 30, publicId: 'U30', email: 'agent@example.com', fullName: 'Arjun Menon',
        roles: ['AGENT'], permissions: ['application.decide'],
      };
      (db.one as jest.Mock)
        .mockResolvedValueOnce({
          id: 13,
          listed_by_user_id: agentUser.id,
          listed_by_role: 'AGENT',
          owner_id: null,
          legal_owner_user_id: null,
          agent_id: 5,
          tenant_user_id: tenant.id,
          title: '1 BHK studio in Viman Nagar',
          status: 'SUBMITTED',
          move_in_date: '2099-06-01',
        })
        .mockResolvedValueOnce({ status: 'VERIFIED' });

      await expect(service.decide(agentUser, 13, { decision: 'ACCEPT' })).rejects.toThrow(
        /agent-listed property.*property owner/i,
      );
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('commits ACCEPT transactionally with legal owner identity and survives notification failure', async () => {
      const agentUser: AuthUser = {
        id: 30, publicId: 'U30', email: 'agent@example.com', fullName: 'Arjun Menon',
        roles: ['AGENT'], permissions: ['application.decide'],
      };
      (db.one as jest.Mock)
        .mockResolvedValueOnce({
          id: 13,
          public_id: 'APP13',
          property_id: 19,
          listed_by_user_id: agentUser.id,
          listed_by_role: 'AGENT',
          owner_id: 4,
          legal_owner_user_id: 44,
          agent_id: 5,
          tenant_user_id: tenant.id,
          title: '1 BHK studio in Viman Nagar',
          state: 'Maharashtra',
          rent_amount: 22000,
          security_deposit: 44000,
          maintenance_amount: 1500,
          lock_in_months: 6,
          notice_period_days: 30,
          status: 'SUBMITTED',
          move_in_date: '2099-06-01',
        })
        .mockResolvedValueOnce({ status: 'VERIFIED' });

      const txExecute = jest.fn()
        .mockResolvedValueOnce([[{ id: 19, status: 'ACTIVE' }]]) // property FOR UPDATE
        .mockResolvedValueOnce([[{ id: 13, status: 'SUBMITTED' }]]) // application FOR UPDATE
        .mockResolvedValueOnce([[]]) // no active tenancy
        .mockResolvedValueOnce([{ affectedRows: 1 }]) // update accepted
        .mockResolvedValueOnce([{ affectedRows: 1 }]) // reject competing
        .mockResolvedValueOnce([{ insertId: 77 }]) // insert tenancy
        .mockResolvedValueOnce([{ insertId: 88 }]) // insert legal_cases
        .mockResolvedValueOnce([{ affectedRows: 1 }]) // pause property
        .mockResolvedValueOnce([{ affectedRows: 1 }]); // timeline
      (db.transaction as jest.Mock).mockImplementationOnce(async (fn: any) => fn({ execute: txExecute }));
      (db.query as jest.Mock).mockResolvedValueOnce([{ id: 1 }, { id: 2 }]); // ops/legal staff
      (notify.send as jest.Mock).mockRejectedValueOnce(new Error('SMTP/Notification down'));

      const res = await service.decide(agentUser, 13, { decision: 'ACCEPT', note: 'Verified tenant' });
      expect(res).toEqual(expect.objectContaining({
        status: 'ACCEPTED',
        tenancyId: 77,
        ownerUserId: 44,
        managedByAgentId: 5,
      }));
      expect(txExecute).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO tenancies'),
        expect.arrayContaining([44, tenant.id, 5, '2099-06-01']),
      );
      expect(notify.sendMany).toHaveBeenCalledWith(
        [1, 2],
        'LEGAL_CASE_OPENED',
        expect.objectContaining({ actionUrl: '/dashboard/applications?applicationId=13' }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          actor: agentUser,
          action: 'application.accepted',
          objectId: 13,
          metadata: expect.objectContaining({ note: 'Verified tenant', ownerUserId: 44 }),
        }),
      );
    });
  });

  describe('adminListApplications, updateApplication & withdrawApplication', () => {
    it('allows SUPER_ADMIN to list platform-wide applications and blocks TENANT/OWNER', async () => {
      (db.query as jest.Mock).mockResolvedValueOnce([{ id: 13, tenant_kyc_status: 'VERIFIED' }]);
      const rows = await service.adminListApplications(admin, { applicationId: 13 });
      expect(rows).toHaveLength(1);
      await expect(service.adminListApplications(tenant)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.adminListApplications(owner)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('allows tenant to update pre-decision application and rejects past move-in dates or non-owner edits', async () => {
      const otherTenant: AuthUser = { ...tenant, id: 999 };
      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 13, tenant_user_id: tenant.id, status: 'SUBMITTED', property_title: 'Studio', listed_by_user_id: owner.id,
      });
      await expect(service.updateApplication(otherTenant, 13, { occupants: 2 })).rejects.toBeInstanceOf(ForbiddenException);

      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 13, tenant_user_id: tenant.id, status: 'SUBMITTED', property_title: 'Studio', listed_by_user_id: owner.id,
      });
      await expect(service.updateApplication(tenant, 13, { moveInDate: '2020-01-01' })).rejects.toThrow(/in the past/i);

      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 13, tenant_user_id: tenant.id, status: 'ACCEPTED', property_title: 'Studio', listed_by_user_id: owner.id,
      });
      await expect(service.updateApplication(tenant, 13, { occupants: 2 })).rejects.toThrow(/already accepted/i);

      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 13, tenant_user_id: tenant.id, status: 'SUBMITTED', property_title: 'Studio', listed_by_user_id: owner.id,
      });
      const updated = await service.updateApplication(tenant, 13, {
        moveInDate: '2099-07-01',
        occupants: 2,
        tenureMonths: 11,
        offeredRent: 21000,
        message: 'Updated dates',
      });
      expect(updated.updated).toEqual(expect.objectContaining({
        move_in_date: '2099-07-01',
        occupants: 2,
        tenure_months: 11,
        offered_rent: 21000,
      }));
      expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'application.updated', objectId: 13 }));
    });

    it('allows tenant to withdraw pre-decision application and prevents withdrawal after acceptance', async () => {
      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 13, tenant_user_id: tenant.id, status: 'ACCEPTED', property_title: 'Studio', listed_by_user_id: owner.id,
      });
      await expect(service.withdrawApplication(tenant, 13, { reason: 'Changed mind' })).rejects.toThrow(/already accepted/i);

      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 13, tenant_user_id: tenant.id, status: 'SUBMITTED', property_title: 'Studio', listed_by_user_id: owner.id,
      });
      const res = await service.withdrawApplication(tenant, 13, { reason: 'Relocated' });
      expect(res.status).toBe('WITHDRAWN');
      expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'application.withdrawn', objectId: 13 }));
      expect(notify.send).toHaveBeenCalledWith(
        owner.id,
        'APPLICATION_WITHDRAWN',
        expect.objectContaining({ actionUrl: '/dashboard/applications?applicationId=13' }),
      );
    });
  });

  describe('adminOverrideTenancy', () => {
    it('throws NotFoundException if tenancy does not exist', async () => {
      (db.one as jest.Mock).mockResolvedValueOnce(null);
      await expect(
        service.adminOverrideTenancy(admin, 999, { action: 'FORCE_CLOSE', reason: 'Dispute fixture cleanup' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws ForbiddenException if user lacks tenancy.manage permission', async () => {
      const unauthorizedAdmin: AuthUser = { ...admin, permissions: [] };
      await expect(
        service.adminOverrideTenancy(unauthorizedAdmin, 1, { action: 'FORCE_CLOSE', reason: 'Cleanup' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('throws BadRequestException if tenancy is already closed on FORCE_CLOSE', async () => {
      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 1,
        property_id: 10,
        property_title: 'Villa',
        stage: 'CLOSED',
        owner_user_id: 10,
        tenant_user_id: 20,
      });
      await expect(
        service.adminOverrideTenancy(admin, 1, { action: 'FORCE_CLOSE', reason: 'Repeat close' }),
      ).rejects.toThrow(/already closed/i);
    });

    it('throws BadRequestException if tenancy is closed on HOLD', async () => {
      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 1,
        property_id: 10,
        property_title: 'Villa',
        stage: 'CLOSED',
        owner_user_id: 10,
        tenant_user_id: 20,
      });
      await expect(
        service.adminOverrideTenancy(admin, 1, { action: 'HOLD', reason: 'Hold attempt' }),
      ).rejects.toThrow(/cannot put a closed tenancy on hold/i);
    });

    it('transitions tenancy to CLOSED on FORCE_CLOSE and records audit and timeline', async () => {
      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 8888,
        property_id: 1,
        property_title: 'Villa Prime',
        stage: 'ACTIVE',
        owner_user_id: 10,
        tenant_user_id: 20,
      });

      const res = await service.adminOverrideTenancy(admin, 8888, {
        action: 'FORCE_CLOSE',
        reason: 'Legacy test fixture cleanup',
      });

      expect(res.stage).toBe('CLOSED');
      expect(db.update).toHaveBeenCalledWith('tenancies', 8888, expect.objectContaining({ stage: 'CLOSED' }));
      expect(notify.sendMany).toHaveBeenCalledWith([10, 20], 'INFO', expect.any(Object));
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'management.tenancy.closed',
          objectId: 8888,
        }),
      );
    });
  });

  describe('tenancyDetail', () => {
    it('throws NotFoundException when tenancy id does not exist', async () => {
      (db.one as jest.Mock).mockResolvedValueOnce(null);
      await expect(service.tenancyDetail(tenant, 9999)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws ForbiddenException if non-party and non-staff attempts access', async () => {
      const outsider: AuthUser = { id: 999, publicId: 'OUT', email: 'out@example.com', fullName: 'Outsider', roles: [], permissions: [] };
      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 1,
        owner_user_id: 10,
        tenant_user_id: 20,
      });
      await expect(service.tenancyDetail(outsider, 1)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('returns tenancy details with financial summary and agreement', async () => {
      (db.one as jest.Mock).mockResolvedValueOnce({
        id: 1,
        property_id: 10,
        owner_user_id: 10,
        tenant_user_id: 20,
        stage: 'ACTIVE',
        title: 'Lakeview Apartment',
        rent_amount: 45000,
        deposit_amount: 90000,
      });

      (db.query as jest.Mock)
        .mockResolvedValueOnce([{ id: 101, status: 'EXECUTED' }]) // agreements
        .mockResolvedValueOnce([]) // payments
        .mockResolvedValueOnce([]) // meetings
        .mockResolvedValueOnce([]) // inspections
        .mockResolvedValueOnce([{ id: 50, case_number: 'LGL-1', status: 'CLOSED' }]) // legalCases
        .mockResolvedValueOnce([]) // timeline
        .mockResolvedValueOnce([]) // maintenance
        .mockResolvedValueOnce([]); // disputes

      const res = await service.tenancyDetail(tenant, 1);
      expect(res.tenancy.id).toBe(1);
      expect(res.tenancy.stage).toBe('ACTIVE');
      expect(res.agreement?.id).toBe(101);
      expect(res.legalCase?.id).toBe(50);
    });
  });
});
