import * as fs from 'fs';
import * as readline from 'readline/promises';
import { stdin as input, stdout as output } from 'process';
import * as mysql from 'mysql2/promise';
import {
  PartnerProvisioningService,
  ProvisioningConn,
  ProvisioningDb,
  validateProvisioningEnv,
} from '../modules/auth/partner-provisioning.service';
import { resolveDbConnectTimeoutMs } from '../config/configuration';

function createMysqlAdapter(pool: mysql.Pool): ProvisioningDb {
  return {
    async query<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
      const [rows] = await pool.query(sql, params as any[]);
      return rows as T[];
    },
    async one<T = any>(sql: string, params: unknown[] = []): Promise<T | null> {
      const [rows] = await pool.query(sql, params as any[]);
      const arr = rows as T[];
      return arr[0] ?? null;
    },
    async execute(sql: string, params: unknown[] = []): Promise<any> {
      const [res] = await pool.execute(sql, params as any[]);
      return res;
    },
    async transaction<T>(fn: (conn: ProvisioningConn) => Promise<T>): Promise<T> {
      const conn = await pool.getConnection();
      await conn.beginTransaction();
      try {
        const result = await fn(conn as unknown as ProvisioningConn);
        await conn.commit();
        return result;
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    },
  };
}

function buildSslConfig() {
  if (process.env.DB_SSL !== 'true' && process.env.DB_SSL !== '1') return undefined;
  const ca =
    process.env.DB_SSL_CA_CERT ||
    (process.env.DB_SSL_CA && fs.existsSync(process.env.DB_SSL_CA)
      ? fs.readFileSync(process.env.DB_SSL_CA, 'utf8')
      : undefined);
  return {
    minVersion: 'TLSv1.2' as const,
    rejectUnauthorized: true,
    verifyIdentity: true,
    ...(ca ? { ca } : {}),
  };
}

interface Prompter {
  question(promptText: string): Promise<string>;
  password(promptText: string): Promise<string>;
  close(): void;
}

function createPrompter(): Prompter {
  if (!input.isTTY) {
    // Non-TTY piped stdin: queue all incoming lines so consecutive prompts never miss buffered lines.
    const queue: string[] = [];
    const waiters: Array<(line: string) => void> = [];
    let closed = false;
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (waiters.length > 0) {
        waiters.shift()!(line);
      } else {
        queue.push(line);
      }
    });
    rl.on('close', () => {
      closed = true;
      while (waiters.length > 0) {
        waiters.shift()!('');
      }
    });
    const nextLine = (promptText: string): Promise<string> => {
      output.write(promptText);
      if (queue.length > 0) return Promise.resolve(queue.shift()!);
      if (closed) return Promise.resolve('');
      return new Promise<string>((resolve) => waiters.push(resolve));
    };
    return {
      question: nextLine,
      password: nextLine,
      close: () => rl.close(),
    };
  }

  const rl = readline.createInterface({ input, output });
  return {
    question: (promptText: string) => rl.question(promptText),
    password: (promptText: string) => promptMaskedPassword(rl, promptText),
    close: () => rl.close(),
  };
}

async function promptMaskedPassword(rl: readline.Interface, promptText: string): Promise<string> {
  if (!input.isTTY || typeof (input as any).setRawMode !== 'function') {
    return (await rl.question(promptText)).trim();
  }
  rl.pause();
  output.write(promptText);
  return new Promise<string>((resolve, reject) => {
    let value = '';
    const stdin = input as NodeJS.ReadStream;
    const prevRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    const onData = (chunk: Buffer) => {
      const str = chunk.toString('utf8');
      for (const ch of str) {
        if (ch === '\u0003') {
          cleanup();
          output.write('\n');
          reject(new Error('Aborted by operator.'));
          return;
        }
        if (ch === '\r' || ch === '\n') {
          cleanup();
          output.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
            output.write('\b \b');
          }
        } else if (ch >= ' ') {
          value += ch;
          output.write('*');
        }
      }
    };
    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(Boolean(prevRaw));
      rl.resume();
    };
    stdin.on('data', onData);
  });
}

async function confirmAction(rl: Prompter, promptText: string): Promise<boolean> {
  const answer = (await rl.question(`${promptText} (type YES to confirm): `)).trim();
  return answer === 'YES';
}

async function run() {
  const command = (process.argv[2] ?? '').trim().toLowerCase();
  if (!['bootstrap-super-admin', 'create-staff', 'create', 'manage', 'reset-password'].includes(command)) {
    console.error(
      'Usage: npm run admin:bootstrap-super-admin | npm run admin:create-staff | npm run partner:create | npm run partner:manage | npm run partner:reset-password',
    );
    process.exit(1);
  }

  // Never allow secrets or passwords via CLI arguments (prevents shell history / process-list leaks).
  if (process.argv.slice(3).some((arg) => /password|secret|pepper/i.test(arg))) {
    console.error('FATAL: Never pass passwords or secrets via command-line arguments.');
    process.exit(1);
  }

  const envConfig = validateProvisioningEnv(process.env);

  console.log('\n=== ODIBRICK PARTNER ADMIN CLI ===');
  console.log(`Target Database : ${envConfig.dbName} (host: ${envConfig.dbHost}:${process.env.DB_PORT || 3306})`);
  console.log(`Environment     : ${envConfig.nodeEnv}`);
  console.log(`Access Mode     : ${envConfig.accessMode}`);
  console.log('==================================\n');

  const connectTimeout = resolveDbConnectTimeoutMs(process.env.DB_CONNECT_TIMEOUT_MS);
  const pool = mysql.createPool({
    host: envConfig.dbHost,
    port: Number(process.env.DB_PORT || 3306),
    user: envConfig.dbUser,
    password: process.env.DB_PASSWORD ?? '',
    database: envConfig.dbName,
    ssl: buildSslConfig(),
    connectTimeout,
    connectionLimit: 4,
    namedPlaceholders: false,
  });

  const service = new PartnerProvisioningService(createMysqlAdapter(pool), envConfig);
  const rl = createPrompter();

  try {
    await service.verifyRequiredMigrations();

    if (command === 'bootstrap-super-admin') {
      const bootstrapAuthorized = process.env.ALLOW_INITIAL_SUPER_ADMIN_BOOTSTRAP === 'true';
      if (!bootstrapAuthorized) {
        throw new Error(
          'FATAL: Set ALLOW_INITIAL_SUPER_ADMIN_BOOTSTRAP=true explicitly for initial Super Admin setup, then unset it immediately after.',
        );
      }

      const fullName = await rl.question('Initial Super Admin full name: ');
      const email = await rl.question('Initial Super Admin email: ');
      const phone = await rl.question('Initial Super Admin mobile (optional): ');

      const ok = await confirmAction(
        rl,
        `Bootstrap INITIAL SUPER_ADMIN "${email.trim().toLowerCase()}" in DB "${envConfig.dbName}"?`,
      );
      if (!ok) {
        console.log('Aborted.');
        return;
      }

      const result = await service.bootstrapSuperAdmin({
        fullName,
        email,
        phone,
        bootstrapAuthorized,
      });

      console.log('\nInitial SUPER_ADMIN bootstrapped successfully:');
      console.log(`  User ID   : ${result.userId}`);
      console.log(`  Public ID : ${result.publicId}`);
      console.log(`  Role      : ${result.role}`);
      console.log(`  Email     : ${result.email}`);
      console.log(`  Password  : ${result.generatedPassword}`);
      console.log(
        '\nIMPORTANT: Copy this password securely now. It will NOT be shown again or logged. Unset ALLOW_INITIAL_SUPER_ADMIN_BOOTSTRAP immediately.',
      );
      return;
    }

    if (command === 'create-staff') {
      const mfaKey = (process.env.STAFF_MFA_ENCRYPTION_KEY ?? '').trim();
      if (mfaKey.length < 32) {
        throw new Error(
          'FATAL: STAFF_MFA_ENCRYPTION_KEY (>=32 chars) must be set in the environment for staff provisioning.',
        );
      }

      const modeChoice = (
        await rl.question(
          'Authorization mode [1 = Existing MFA-verified SUPER_ADMIN (recommended), 2 = Offline Break-Glass Operator (EXCEPTIONAL LOCKOUT RECOVERY ONLY; requires separate out-of-band authorization, not routine provisioning or independently verified dual control)]: ',
        )
      ).trim();
      const authMode = modeChoice === '2' ? 'break_glass_operator' : 'authenticated_super_admin';

      let actorEmail: string | undefined;
      let actorPassword: string | undefined;
      let actorTotpCode: string | undefined;
      let operatorIdentity: string | undefined;
      let ticketRef: string | undefined;

      if (authMode === 'authenticated_super_admin') {
        actorEmail = await rl.question('Authorizing SUPER_ADMIN email: ');
        actorPassword = await rl.password('Authorizing SUPER_ADMIN password (hidden): ');
        actorTotpCode = await rl.question('Authorizing SUPER_ADMIN 6-digit TOTP code: ');
      } else {
        operatorIdentity = await rl.question('Break-glass operator identity (e.g. email): ');
        ticketRef = await rl.question('Incident / change ticket reference: ');
      }

      const role = (await rl.question('New staff role (SUPER_ADMIN | ADMIN | KYC_TEAM): '))
        .trim()
        .toUpperCase();
      const fullName = await rl.question('New staff full name: ');
      const email = (await rl.question('New staff official email: ')).trim().toLowerCase();
      const phone = await rl.question('New staff mobile (optional): ');
      const customPw = await rl.password(
        'New staff password (hidden; leave empty to auto-generate strong 18-char password): ',
      );
      const reason = await rl.question('Audit reason (>=15 chars for break-glass): ');

      let confirmTarget: string | undefined;
      if (authMode === 'break_glass_operator') {
        const expected = `${envConfig.dbHost}/${envConfig.dbName}:${role}:${email}`;
        console.log(`\nBreak-glass target confirmation required: ${expected}`);
        confirmTarget = await rl.question('Type exact target confirmation string above: ');
      }

      const ok = await confirmAction(
        rl,
        `Create ${role} staff account "${email}" in DB "${envConfig.dbHost}/${envConfig.dbName}"?`,
      );
      if (!ok) {
        console.log('Aborted.');
        return;
      }

      const result = await service.createStaffAccount({
        authMode,
        role,
        fullName,
        email,
        phone,
        password: customPw || undefined,
        reason,
        actorEmail,
        actorPassword,
        actorTotpCode,
        operatorIdentity,
        ticketRef,
        confirmTarget,
        staffMfaEncryptionKey: mfaKey,
      });

      console.log('\nStaff account provisioned successfully:');
      console.log(`  User ID    : ${result.userId}`);
      console.log(`  Public ID  : ${result.publicId}`);
      console.log(`  Role       : ${result.role}`);
      console.log(`  Email      : ${result.email}`);
      console.log(`  MFA Status : ${result.mfaStatus} (mandatory MFA enrollment required before Ops access)`);
      if (result.generatedPassword) {
        console.log(`  Password   : ${result.generatedPassword}`);
        console.log('\nIMPORTANT: Copy and deliver this password securely now. It will NOT be shown again or logged.');
      }
      console.log(
        '\nNEXT STEP: Authorize TOTP MFA enrollment via staff-mfa-break-glass.ts (--action=authorize-enrollment) or /ops/security.',
      );
      return;
    }

    if (command === 'create') {
      const actorEmail = await rl.question('Admin email (SUPER_ADMIN or ADMIN): ');
      const actorPassword = await rl.password('Admin password (hidden): ');
      const role = await rl.question('Partner role (AGENT / BUILDER): ');
      const fullName = await rl.question('Partner full name: ');
      const organisationName = await rl.question('Agency / Company name (optional): ');
      const email = await rl.question('Partner email: ');
      const phone = await rl.question('Partner mobile number (optional): ');
      const notes = await rl.question('Onboarding notes (optional): ');

      const ok = await confirmAction(
        rl,
        `Create ${role.trim().toUpperCase()} partner "${email.trim().toLowerCase()}" in DB "${envConfig.dbName}"?`,
      );
      if (!ok) {
        console.log('Aborted.');
        return;
      }

      const result = await service.createPartner({
        actorEmail,
        actorPassword,
        role,
        fullName,
        organisationName,
        email,
        phone,
        notes,
      });

      console.log('\nPartner account provisioned successfully:');
      console.log(`  User ID      : ${result.userId}`);
      console.log(`  Public ID    : ${result.publicId}`);
      console.log(`  Role         : ${result.role}`);
      console.log(`  Email        : ${result.email}`);
      console.log(`  Organisation : ${result.organisationName}`);
      console.log(`  Password     : ${result.generatedPassword}`);
      console.log('\nIMPORTANT: Copy and deliver this password securely now. It will NOT be shown again or stored in plaintext.');
      return;
    }

    if (command === 'manage') {
      const actorEmail = await rl.question('Admin email (SUPER_ADMIN or ADMIN): ');
      const actorPassword = await rl.password('Admin password (hidden): ');
      const action = (
        await rl.question('Action (list | inspect | suspend | disable | revoke | reactivate): ')
      )
        .trim()
        .toLowerCase();

      if (action === 'list') {
        const rows = await service.listPartners(actorEmail, actorPassword);
        if (!rows.length) {
          console.log('No authorized partner accounts found.');
        } else {
          console.table(
            rows.map((r) => ({
              id: r.id,
              email: r.email,
              role: r.role_code,
              status: r.account_status,
              grant: r.grant_status,
              org: r.organisation_name ?? '',
              properties: r.property_count,
            })),
          );
        }
        return;
      }

      const email = await rl.question('Partner email: ');
      if (action === 'inspect') {
        const info = await service.inspectPartner(email, actorEmail, actorPassword);
        console.log(JSON.stringify(info, null, 2));
        return;
      }

      const reason = await rl.question('Reason: ');
      const ok = await confirmAction(
        rl,
        `Execute "${action}" on partner "${email.trim().toLowerCase()}" in DB "${envConfig.dbName}"?`,
      );
      if (!ok) {
        console.log('Aborted.');
        return;
      }

      if (action === 'suspend') {
        const res = await service.suspendOrDisablePartner(email, 'SUSPENDED', reason, actorEmail, actorPassword);
        console.log('Partner suspended and sessions revoked:', res);
      } else if (action === 'disable') {
        const res = await service.suspendOrDisablePartner(email, 'DISABLED', reason, actorEmail, actorPassword);
        console.log('Partner disabled and sessions revoked:', res);
      } else if (action === 'revoke') {
        const res = await service.revokePartnerGrant(email, reason, actorEmail, actorPassword);
        console.log('Partner onboarding grant revoked and sessions invalidated:', res);
      } else if (action === 'reactivate') {
        const res = await service.reactivatePartner(email, reason, actorEmail, actorPassword);
        console.log('Partner reactivated:', res);
      } else {
        console.error(`Unknown manage action "${action}".`);
        process.exitCode = 1;
      }
      return;
    }

    if (command === 'reset-password') {
      const actorEmail = await rl.question('Admin email (SUPER_ADMIN or ADMIN): ');
      const actorPassword = await rl.password('Admin password (hidden): ');
      const email = await rl.question('Partner email: ');
      const reason = await rl.question('Reset reason: ');

      const ok = await confirmAction(
        rl,
        `Reset password and invalidate ALL sessions for "${email.trim().toLowerCase()}" in DB "${envConfig.dbName}"?`,
      );
      if (!ok) {
        console.log('Aborted.');
        return;
      }

      const res = await service.resetPartnerPassword(email, reason, actorEmail, actorPassword);
      console.log('\nPassword reset complete. All prior sessions have been invalidated:');
      console.log(`  User ID      : ${res.userId}`);
      console.log(`  Email        : ${res.email}`);
      console.log(`  New Password : ${res.generatedPassword}`);
      console.log('\nIMPORTANT: Deliver this password securely now. It will NOT be shown again or logged.');
    }
  } finally {
    rl?.close();
    await pool.end();
  }
}

run().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
