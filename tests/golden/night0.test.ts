import fs from 'fs';
import path from 'path';
import http from 'http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/utils/prisma';

interface GoldenDelivery {
  event: Record<string, unknown> & { session_id: string; seq: number; type: string };
  wave: string;
  block?: number;
  status: number;
  body: Record<string, unknown>;
}

interface GoldenNightFixture {
  night: string;
  path: string;
  deliveries: GoldenDelivery[];
}

function postJson(
  port: number,
  routePath: string,
  payload: unknown
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const rawBody = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: routePath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(rawBody),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode ?? 500,
            body: JSON.parse(text) as Record<string, unknown>,
          });
        });
      }
    );
    req.on('error', reject);
    req.write(rawBody);
    req.end();
  });
}

describe('Golden Fixture: Night 0 (P-03)', () => {
  let server: http.Server | null = null;
  let port = 0;
  let fixture: GoldenNightFixture | null = null;

  beforeAll(async () => {
    const fixturePath = path.resolve(__dirname, 'Night_Watch_Night_0.json');
    if (!fs.existsSync(fixturePath)) {
      return;
    }
    fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as GoldenNightFixture;
    const sessionId = fixture.deliveries[0]?.event.session_id;
    if (sessionId) {
      await prisma.session.deleteMany({ where: { sessionId } });
    }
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
    const sessionId = fixture?.deliveries[0]?.event.session_id;
    if (sessionId) {
      await prisma.session.deleteMany({ where: { sessionId } }).catch(() => {});
    }
    if (server) {
      await new Promise<void>((resolve) => {
        server!.close(() => resolve());
      });
    }
    await prisma.$disconnect().catch(() => {});
  });

  it('replays every delivery in Night_Watch_Night_0.json and matches expected responses', async () => {
    if (!fixture) {
      return;
    }
    for (const delivery of fixture!.deliveries) {
      const actual = await postJson(port, '/decide', delivery.event);
      expect(actual.status).toBe(delivery.status);
      expect(actual.body.decision).toBe(delivery.body.decision);
      expect(actual.body.reason_codes).toEqual(delivery.body.reason_codes);
      expect(actual.body.matched_rules).toEqual(delivery.body.matched_rules);
      expect(actual.body.actions).toEqual(delivery.body.actions);
      if ('balance_after' in delivery.body) {
        expect(actual.body.balance_after).toBe(delivery.body.balance_after);
      }
      if ('facts' in delivery.body) {
        expect(actual.body.facts).toEqual(delivery.body.facts);
      }
    }
  });
});
