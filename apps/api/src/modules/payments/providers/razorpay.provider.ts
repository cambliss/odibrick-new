import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import {
  CollectionOrder,
  PaymentProvider,
  RefundResult,
  VerifiedPayment,
} from './payment-provider.interface';

@Injectable()
export class RazorpayPaymentProvider implements PaymentProvider {
  readonly key = 'razorpay';
  readonly custodial = true;
  private readonly logger = new Logger(RazorpayPaymentProvider.name);

  constructor(private readonly config: ConfigService) {}

  getKeyId(): string {
    return (
      process.env.RAZORPAY_KEY_ID ||
      process.env.PAYMENT_KEY_ID ||
      this.config.get<string>('providers.paymentKeyId') ||
      ''
    ).trim();
  }

  getKeySecret(): string {
    return (
      process.env.RAZORPAY_KEY_SECRET ||
      process.env.PAYMENT_KEY_SECRET ||
      this.config.get<string>('providers.paymentKeySecret') ||
      ''
    ).trim();
  }

  getWebhookSecret(): string {
    return (
      process.env.RAZORPAY_WEBHOOK_SECRET ||
      process.env.PAYMENT_WEBHOOK_SECRET ||
      this.config.get<string>('providers.paymentWebhookSecret') ||
      ''
    ).trim();
  }

  private assertTestModeAllowed(keyId: string): void {
    const allowLive = process.env.ALLOW_LIVE_RAZORPAY === 'true';
    if (!allowLive && keyId.startsWith('rzp_live_')) {
      throw new ServiceUnavailableException(
        'Live Razorpay credentials are blocked in testing environments. Use rzp_test_* credentials.',
      );
    }
  }

  isConfigured(): boolean {
    const keyId = this.getKeyId();
    const keySecret = this.getKeySecret();
    if (!keyId || !keySecret) return false;
    if (process.env.ALLOW_LIVE_RAZORPAY !== 'true' && keyId.startsWith('rzp_live_')) {
      return false;
    }
    return true;
  }

  async createOrder(input: {
    referenceCode: string;
    amount: number;
    currency: string;
    purpose: string;
    payerEmail?: string;
    payerPhone?: string;
    notes?: Record<string, string>;
  }): Promise<CollectionOrder> {
    const keyId = this.getKeyId();
    const keySecret = this.getKeySecret();
    if (!keyId || !keySecret) {
      throw new ServiceUnavailableException('Razorpay payment gateway is not configured.');
    }
    this.assertTestModeAllowed(keyId);

    const amountInPaise = Math.round(input.amount * 100);
    const currency = (input.currency || 'INR').toUpperCase();
    const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');

    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: authHeader,
      },
      body: JSON.stringify({
        amount: amountInPaise,
        currency,
        receipt: input.referenceCode.slice(0, 40),
        notes: {
          referenceCode: input.referenceCode,
          purpose: input.purpose,
          payerEmail: input.payerEmail || '',
          ...(input.notes || {}),
        },
      }),
    });

    if (!res.ok) {
      const errBody = await res.text();
      this.logger.error(`Razorpay order creation failed with ${res.status}: ${errBody}`);
      throw new ServiceUnavailableException('Could not initialize Razorpay payment order.');
    }

    const data = (await res.json()) as { id?: string; amount?: number; currency?: string };
    if (!data.id) {
      throw new ServiceUnavailableException('Razorpay did not return a valid order ID.');
    }

    return {
      providerOrderId: data.id,
      amount: input.amount,
      currency,
      checkoutPayload: {
        key: keyId,
        orderId: data.id,
        amount: amountInPaise,
        currency,
        name: 'Odibrick',
        description: `${input.purpose.replace(/_/g, ' ')} · ${input.referenceCode}`,
        prefill: {
          email: input.payerEmail,
          contact: input.payerPhone,
        },
        theme: { color: '#1F5D4C' },
      },
      instructions: 'Pay securely using UPI, Credit/Debit Cards, or NetBanking via Razorpay.',
    };
  }

  verifyPaymentSignature(orderId: string, paymentId: string, signature: string): boolean {
    const keySecret = this.getKeySecret();
    if (!keySecret || !orderId || !paymentId || !signature) {
      return false;
    }

    const payload = `${orderId}|${paymentId}`;
    const expected = createHmac('sha256', keySecret).update(payload).digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(signature.trim(), 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  async verifyCallback(
    payload: Record<string, unknown>,
    signature?: string,
    rawBody?: Buffer | string,
  ): Promise<VerifiedPayment> {
    const secret = this.getWebhookSecret();
    if (!secret) {
      throw new ServiceUnavailableException('Razorpay webhook secret is not configured.');
    }
    if (!signature || !signature.trim()) {
      throw new BadRequestException('Missing Razorpay webhook signature.');
    }
    if (!rawBody || (typeof rawBody === 'string' && rawBody.length === 0) || (Buffer.isBuffer(rawBody) && rawBody.length === 0)) {
      throw new BadRequestException('Raw request body is required to verify Razorpay webhook signature.');
    }

    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(signature.trim(), 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      this.logger.warn('Rejected a Razorpay payment webhook with an invalid signature');
      throw new BadRequestException('Invalid Razorpay webhook signature.');
    }

    const entity =
      (payload as any)?.payload?.payment?.entity ??
      (payload as any)?.payment?.entity ??
      payload;
    const isSuccess =
      entity.status === 'captured' || (payload as any)?.event === 'payment.captured';
    const isFailed =
      entity.status === 'failed' || (payload as any)?.event === 'payment.failed';

    if (!entity.id || !entity.order_id) {
      throw new BadRequestException('Webhook payload is missing payment ID or order ID.');
    }

    return {
      providerTxnId: String(entity.id),
      providerOrderId: String(entity.order_id),
      status: isSuccess ? 'SUCCESS' : isFailed ? 'FAILED' : 'PENDING',
      method: entity.method ? String(entity.method).toUpperCase() : 'RAZORPAY',
      amount: Number(entity.amount ?? 0) / 100,
      currency: entity.currency ? String(entity.currency).toUpperCase() : undefined,
      failureCode: entity.error_code,
      failureReason: entity.error_description,
      raw: payload,
    };
  }

  async refund(input: {
    providerTxnId: string;
    amount: number;
    reason?: string;
  }): Promise<RefundResult> {
    const keyId = this.getKeyId();
    const keySecret = this.getKeySecret();
    if (!keyId || !keySecret) {
      throw new ServiceUnavailableException('Razorpay is not configured for refunds.');
    }
    this.assertTestModeAllowed(keyId);

    const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const res = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(input.providerTxnId)}/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: authHeader },
      body: JSON.stringify({
        amount: Math.round(input.amount * 100),
        notes: { reason: input.reason || 'Requested refund' },
      }),
    });

    if (!res.ok) {
      const errBody = await res.text();
      this.logger.error(`Razorpay refund failed with ${res.status}: ${errBody}`);
      throw new ServiceUnavailableException('Razorpay refund request was rejected or failed.');
    }

    const data = (await res.json()) as { id?: string; status?: string; amount?: number };
    if (!data.id) {
      throw new ServiceUnavailableException('Razorpay did not return a valid refund ID.');
    }

    return {
      providerTxnId: data.id,
      status: data.status === 'processed' ? 'SUCCESS' : data.status === 'failed' ? 'FAILED' : 'PENDING',
      amount: Number(data.amount ?? 0) / 100,
    };
  }
}
