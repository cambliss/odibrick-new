import * as net from 'net';
import { SmtpEmailAdapter, buildMimeEmail } from './smtp-email.adapter';

describe('SmtpEmailAdapter', () => {
  it('validates required SMTP configuration fields', async () => {
    const adapter = new SmtpEmailAdapter({
      host: '',
      port: 465,
      user: 'partner@gmail.com',
      pass: 'app-pass',
    });

    const res = await adapter.send({
      to: 'applicant@example.com',
      subject: 'OTP',
      textContent: 'Code 123456',
      htmlContent: '<p>Code 123456</p>',
      templateCode: 'PARTNER_EMAIL_OTP',
    });

    expect(res.status).toBe('FAILED');
    expect(res.providerStatus).toBe('FAILED');
    expect(res.error).toContain('SMTP_HOST');
  });

  it('builds multipart MIME email payload with encoded headers', () => {
    const mime = buildMimeEmail({
      fromEmail: 'sender@gmail.com',
      fromName: 'Odibrick Partners',
      toEmail: 'user@example.com',
      subject: 'Verify email',
      textContent: 'Code: 654321',
      htmlContent: '<p>Code: 654321</p>',
    });

    expect(mime).toContain('From: "Odibrick Partners" <sender@gmail.com>');
    expect(mime).toContain('To: <user@example.com>');
    expect(mime).toContain('Content-Type: multipart/alternative;');
    expect(mime).toContain('Content-Transfer-Encoding: base64');
  });

  it('completes SMTP AUTH PLAIN and DATA handshake against a local stub', async () => {
    const receivedLines: string[] = [];
    const openSockets = new Set<net.Socket>();
    const server = net.createServer((sock) => {
      openSockets.add(sock);
      sock.on('close', () => openSockets.delete(sock));
      sock.on('error', () => {});
      let inData = false;
      let buf = '';
      sock.write('220 localhost ESMTP\r\n');
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        while (true) {
          const idx = buf.indexOf('\r\n');
          if (idx === -1) break;
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          receivedLines.push(line);

          if (inData) {
            if (line === '.') {
              inData = false;
              sock.write('250 2.0.0 OK queued123\r\n');
            }
            continue;
          }

          if (line.startsWith('EHLO')) {
            sock.write('250-localhost\r\n250 AUTH PLAIN LOGIN\r\n');
          } else if (line.startsWith('AUTH PLAIN')) {
            sock.write('235 2.7.0 Authentication successful\r\n');
          } else if (line.startsWith('MAIL FROM:')) {
            sock.write('250 2.1.0 OK\r\n');
          } else if (line.startsWith('RCPT TO:')) {
            sock.write('250 2.1.5 OK\r\n');
          } else if (line === 'DATA') {
            inData = true;
            sock.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          } else if (line === 'QUIT') {
            sock.write('221 Bye\r\n');
            sock.end();
          }
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as net.AddressInfo;

    try {
      const adapter = new SmtpEmailAdapter({
        host: '127.0.0.1',
        port: addr.port,
        secure: false,
        user: 'demo@gmail.com',
        pass: 'secret-app-password',
        senderEmail: 'demo@gmail.com',
        senderName: 'Odibrick',
      });

      const res = await adapter.send({
        to: 'applicant@example.com',
        subject: 'Your verification code',
        textContent: 'Your OTP is 482910',
        htmlContent: '<p>Your OTP is 482910</p>',
        templateCode: 'PARTNER_EMAIL_OTP',
        allowRetries: false,
      });

      expect(res.status).toBe('SENT');
      expect(res.providerStatus).toBe('ACCEPTED');
      expect(res.provider).toBe('smtp');
      expect(res.messageId).toBe('queued123');
      expect(receivedLines.some((l) => l.startsWith('MAIL FROM:<demo@gmail.com>'))).toBe(true);
      expect(receivedLines.some((l) => l.startsWith('RCPT TO:<applicant@example.com>'))).toBe(true);
    } finally {
      for (const s of openSockets) {
        s.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('refuses to transmit SMTP credentials over an unencrypted connection when TLS is required', async () => {
    const receivedLines: string[] = [];
    const openSockets = new Set<net.Socket>();
    const server = net.createServer((sock) => {
      openSockets.add(sock);
      sock.on('close', () => openSockets.delete(sock));
      sock.on('error', () => {});
      let buf = '';
      sock.write('220 remote.example ESMTP\r\n');
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        while (true) {
          const idx = buf.indexOf('\r\n');
          if (idx === -1) break;
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          receivedLines.push(line);
          if (line.startsWith('EHLO')) {
            // Deliberately omit STARTTLS (simulating STRIPTLS / plaintext server)
            sock.write('250-remote.example\r\n250 AUTH PLAIN LOGIN\r\n');
          }
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as net.AddressInfo;

    try {
      const adapter = new SmtpEmailAdapter({
        host: '127.0.0.1',
        port: addr.port,
        secure: false,
        requireTls: true,
        user: 'demo@gmail.com',
        pass: 'secret-app-password',
        senderEmail: 'demo@gmail.com',
        senderName: 'Odibrick',
      });

      const res = await adapter.send({
        to: 'applicant@example.com',
        subject: 'Your verification code',
        textContent: 'Your OTP is 482910',
        htmlContent: '<p>Your OTP is 482910</p>',
        templateCode: 'PARTNER_EMAIL_OTP',
      });

      expect(res.status).toBe('FAILED');
      expect(res.providerStatus).toBe('FAILED');
      expect(res.error).toContain('STARTTLS');
      expect(receivedLines.some((l) => l.startsWith('AUTH'))).toBe(false);
    } finally {
      for (const s of openSockets) {
        s.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
