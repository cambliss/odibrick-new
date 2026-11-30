import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import { RazorpayPaymentProvider } from './razorpay.provider';

describe('RazorpayPaymentProvider - Security & Fail-Closed Guards', () => {
  let provider: RazorpayPaymentProvider;
  const savedEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    delete process.env.PAYMENT_KEY_ID;
    delete process.env.PAYMENT_KEY_SECRET;
    delete process.env.PAYMENT_WEBHOOK_SECRET;
    delete process.env.ALLOW_LIVE_RAZORPAY;

    const config = { get: jest.fn().mockReturnValue('') } as unknown as ConfigService;
    provider = new RazorpayPaymentProvider(config);
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    global.fetch = originalFetch;
  });

  it('never accepts payment signatures when RAZORPAY_KEY_SECRET is unset', () => {
    expect(provider.verifyPaymentSignature('order_1', 'pay_1', 'sandbox_verified')).toBe(false);
    expect(provider.verifyPaymentSignature('order_1', 'pay_1', '1234567890')).toBe(false);
  });

  it('validates payment signatures with HMAC-SHA256 when secret is configured', () => {
    process.env.RAZORPAY_KEY_SECRET = 'test_secret_key_123';
    const validSig = createHmac('sha256', 'test_secret_key_123')
      .update('order_abc|pay_xyz')
      .digest('hex');

    expect(provider.verifyPaymentSignature('order_abc', 'pay_xyz', validSig)).toBe(true);
    expect(provider.verifyPaymentSignature('order_abc', 'pay_xyz', 'tampered_sig')).toBe(false);
  });

  it('fails closed on createOrder when keys are missing or live keys are used in test mode', async () => {
    await expect(
      provider.createOrder({
        referenceCode: 'PAY-1',
        amount: 25000,
        currency: 'INR',
        purpose: 'RENT',
      }),
    ).rejects.toThrow(ServiceUnavailableException);

    process.env.RAZORPAY_KEY_ID = 'rzp_live_blocked';
    process.env.RAZORPAY_KEY_SECRET = 'live_secret';
    expect(provider.isConfigured()).toBe(false);
    await expect(
      provider.createOrder({
        referenceCode: 'PAY-1',
        amount: 25000,
        currency: 'INR',
        purpose: 'RENT',
      }),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('requires configured webhook secret, signature header, and valid raw-body HMAC', async () => {
    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_123',
            order_id: 'order_123',
            amount: 2500000,
            currency: 'INR',
            status: 'captured',
            method: 'upi',
          },
        },
      },
    };
    const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');

    // Missing secret
    await expect(provider.verifyCallback(payload, 'any', rawBody)).rejects.toThrow(
      ServiceUnavailableException,
    );

    process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_test_999';

    // Missing signature header
    await expect(provider.verifyCallback(payload, undefined, rawBody)).rejects.toThrow(
      BadRequestException,
    );

    // Missing raw body
    const validSig = createHmac('sha256', 'whsec_test_999').update(rawBody).digest('hex');
    await expect(provider.verifyCallback(payload, validSig, undefined)).rejects.toThrow(
      BadRequestException,
    );

    // Invalid signature
    await expect(provider.verifyCallback(payload, 'bad_signature', rawBody)).rejects.toThrow(
      BadRequestException,
    );

    // Valid raw-body signature
    const verified = await provider.verifyCallback(payload, validSig, rawBody);
    expect(verified.status).toBe('SUCCESS');
    expect(verified.providerTxnId).toBe('pay_123');
    expect(verified.providerOrderId).toBe('order_123');
    expect(verified.amount).toBe(25000);
    expect(verified.currency).toBe('INR');
  });

  it('never reports fake refund success when keys are missing or Razorpay API fails', async () => {
    await expect(
      provider.refund({ providerTxnId: 'pay_123', amount: 5000 }),
    ).rejects.toThrow(ServiceUnavailableException);

    process.env.RAZORPAY_KEY_ID = 'rzp_test_123';
    process.env.RAZORPAY_KEY_SECRET = 'rzp_secret_123';
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => 'Bad request',
    }) as any;

    await expect(
      provider.refund({ providerTxnId: 'pay_123', amount: 5000 }),
    ).rejects.toThrow(ServiceUnavailableException);
  });
});
