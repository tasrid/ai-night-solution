import http from 'http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/utils/prisma';

function requestRaw(
  port: number,
  method: string,
  routePath: string,
  rawBody?: string
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: routePath,
        method,
        headers:
          rawBody !== undefined
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(rawBody),
              }
            : undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: Record<string, unknown> = {};
          try {
            parsed = JSON.parse(text) as Record<string, unknown>;
          } catch {
            parsed = { raw: text };
          }
          resolve({
            status: res.statusCode ?? 500,
            body: parsed,
          });
        });
      }
    );
    req.on('error', reject);
    if (rawBody !== undefined) {
      req.write(rawBody);
    }
    req.end();
  });
}

const baseCustomer = {
  id: 'C-201',
  segment: 'SALARIED',
  age_band: '26-35',
  account_age_days: 500,
  last_active_days: 2,
  avg_monthly_out: 20000,
  home_geo: 'Dhaka',
};

describe('API Contract, Validation, Gap Timeout, Verdicts & Concurrency', () => {
  let server: http.Server | null = null;
  let port = 0;
  const sessionId = 'S-INT-201';

  beforeAll(async () => {
    await prisma.session.deleteMany({ where: { sessionId } });
    const app = createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => {
        const addr = server!.address();
        if (addr && typeof addr === 'object') {
          port = addr.port;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await prisma.session.deleteMany({ where: { sessionId } }).catch(() => {});
    if (server) {
      await new Promise<void>((resolve) => {
        server!.close(() => resolve());
      });
    }
    await prisma.$disconnect().catch(() => {});
  });

  it('returns 200 {"status": "ok"} on GET /health and 400 MALFORMED_JSON on invalid JSON', async () => {
    const health = await requestRaw(port, 'GET', '/health');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'ok' });

    const malformed = await requestRaw(port, 'POST', '/decide', '{bad json');
    expect(malformed.status).toBe(400);
    expect(malformed.body).toEqual({ error: 'MALFORMED_JSON' });
  });

  it('returns 400 UNKNOWN_SESSION for unknown session and 400 MISSING_FIELD for missing required field', async () => {
    const unknownSess = await requestRaw(
      port,
      'POST',
      '/decide',
      JSON.stringify({
        session_id: 'S-DOES-NOT-EXIST',
        seq: 2,
        type: 'SIM_SWAP',
        ts: '2026-12-10T22:05:00+06:00',
        received_at: '2026-12-10T22:05:01+06:00',
        customer: baseCustomer,
      })
    );
    expect(unknownSess.status).toBe(400);
    expect(unknownSess.body).toEqual({ error: 'UNKNOWN_SESSION' });

    const missingField = await requestRaw(
      port,
      'POST',
      '/decide',
      JSON.stringify({
        session_id: sessionId,
        seq: 1,
        type: 'SESSION_START',
        ts: '2026-12-10T22:00:00+06:00',
      })
    );
    expect(missingField.status).toBe(400);
    expect(missingField.body).toEqual({ error: 'MISSING_FIELD' });
  });

  it('handles session start, gap timeout (1500ms), PAYLOAD_MISMATCH, and concurrent money-out requests', { timeout: 15000 }, async () => {
    const startRes = await requestRaw(
      port,
      'POST',
      '/decide',
      JSON.stringify({
        session_id: sessionId,
        seq: 1,
        type: 'SESSION_START',
        ts: '2026-12-10T22:00:00+06:00',
        received_at: '2026-12-10T22:00:00+06:00',
        config: {
          night_start: '2026-12-10T22:00:00+06:00',
          night_end: '2026-12-11T04:00:00+06:00',
          hold_capacity_per_hour: 1,
          gap_timeout_ms: 1500,
          accounts: [
            { account_id: 'A-201', customer_id: 'C-201', balance: 50000 },
            { account_id: 'A-202', customer_id: 'C-202', balance: 10000 },
          ],
          rules: {
            version: 'R-INT-1',
            default: { decision: 'APPROVE', reason: 'NONE' },
            rules: [],
          },
        },
      })
    );
    if (startRes.status !== 200) {
      throw new Error(`SESSION_START failed (${startRes.status}): ${JSON.stringify(startRes.body)}`);
    }
    expect(startRes.body).toEqual({
      decision: 'ACK',
      reason_codes: ['NONE'],
      matched_rules: [],
      actions: [],
    });

    const seq3Res = await requestRaw(
      port,
      'POST',
      '/decide',
      JSON.stringify({
        session_id: sessionId,
        seq: 3,
        type: 'SALARY_CREDIT',
        ts: '2026-12-10T22:02:00+06:00',
        received_at: '2026-12-10T22:02:00+06:00',
        customer: baseCustomer,
        account_id: 'A-201',
        amount: 20000,
        source: 'ACME Corp',
      })
    );
    expect(seq3Res.status).toBe(200);
    expect(seq3Res.body.decision).toBe('APPROVE');
    expect(seq3Res.body.balance_after).toBe(70000);

    const lateSeq2 = await requestRaw(
      port,
      'POST',
      '/decide',
      JSON.stringify({
        session_id: sessionId,
        seq: 2,
        type: 'SIM_SWAP',
        ts: '2026-12-10T22:01:00+06:00',
        received_at: '2026-12-10T22:03:00+06:00',
        customer: baseCustomer,
      })
    );
    expect(lateSeq2.status).toBe(409);
    expect(lateSeq2.body).toEqual({ error: 'STALE_SEQ' });

    const mismatchSeq3 = await requestRaw(
      port,
      'POST',
      '/decide',
      JSON.stringify({
        session_id: sessionId,
        seq: 3,
        type: 'SALARY_CREDIT',
        ts: '2026-12-10T22:02:00+06:00',
        received_at: '2026-12-10T22:02:00+06:00',
        customer: baseCustomer,
        account_id: 'A-201',
        amount: 99999,
        source: 'ACME Corp',
      })
    );
    expect(mismatchSeq3.status).toBe(409);
    expect(mismatchSeq3.body).toEqual({ error: 'PAYLOAD_MISMATCH' });

    const concurrentEvents = [4, 5, 6, 7].map((seq, idx) =>
      requestRaw(
        port,
        'POST',
        '/decide',
        JSON.stringify({
          session_id: sessionId,
          seq,
          type: 'TRANSFER',
          ts: `2026-12-10T22:0${idx + 3}:00+06:00`,
          received_at: `2026-12-10T22:0${idx + 3}:00+06:00`,
          customer: baseCustomer,
          account_id: 'A-201',
          amount: 25000,
          rail: 'NPSB',
          device_id: 'D-10',
          geo: 'Dhaka',
          counterparty: {
            account_id: 'X-999',
            bank: 'Other Bank',
            name: 'Payee',
            first_seen: null,
          },
          memo: null,
        })
      )
    );

    const results = await Promise.all(concurrentEvents);
    const approvedCount = results.filter(
      (r) => r.status === 200 && r.body.decision === 'APPROVE'
    ).length;
    const insufficientCount = results.filter(
      (r) =>
        r.status === 200 &&
        r.body.decision === 'DECLINE' &&
        Array.isArray(r.body.reason_codes) &&
        r.body.reason_codes.includes('INSUFFICIENT_FUNDS')
    ).length;

    expect(approvedCount).toBe(2);
    expect(insufficientCount).toBe(2);

    const finalAccount = await prisma.account.findUnique({
      where: {
        sessionId_accountId: {
          sessionId,
          accountId: 'A-201',
        },
      },
    });
    expect(finalAccount?.availableBalance).toBe(BigInt(20000));
  });
});
