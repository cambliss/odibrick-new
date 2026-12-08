export interface EmailSendRequest {
  to: string;
  subject: string;
  htmlContent: string;
  textContent: string;
  templateCode: string;
  tags?: string[];
}

export interface EmailSendResult {
  status: 'SENT' | 'FAILED';
  provider: string;
  messageId?: string;
  httpStatus?: number;
  error?: string;
}

export interface EmailProvider {
  readonly name: string;
  send(req: EmailSendRequest): Promise<EmailSendResult>;
}
