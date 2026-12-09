export interface EmailSendRequest {
  to: string;
  subject: string;
  htmlContent: string;
  textContent: string;
  templateCode: string;
  tags?: string[];
  idempotencyKey?: string;
  /** When false (OTPs and token-bearing invites), adapter MUST NOT perform internal retries. */
  allowRetries?: boolean;
}

export type EmailProviderDeliveryState =
  | 'ACCEPTED'
  | 'FAILED'
  | 'TIMED_OUT_UNCERTAIN'
  | 'SKIPPED_DISABLED';

export interface EmailSendResult {
  /** 'SENT' strictly means provider ACCEPTED the message for dispatch (not mailbox delivery). */
  status: 'SENT' | 'FAILED';
  /** Granular provider acceptance/failure state. */
  providerStatus?: EmailProviderDeliveryState;
  provider: string;
  messageId?: string;
  httpStatus?: number;
  retryable?: boolean;
  attempts?: number;
  /** Sanitized, operator-safe failure summary (never contains secrets, OTPs, or tokens). */
  error?: string;
}

export interface EmailProvider {
  readonly name: string;
  send(req: EmailSendRequest): Promise<EmailSendResult>;
}
