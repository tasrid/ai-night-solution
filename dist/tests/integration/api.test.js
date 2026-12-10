"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const http_1 = __importDefault(require("http"));
const vitest_1 = require("vitest");
const app_1 = require("../../src/app");
const prisma_1 = require("../../src/utils/prisma");
function requestRaw(port, method, routePath, rawBody) {
    return new Promise((resolve, reject) => {
        const req = http_1.default.request({
            hostname: '127.0.0.1',
            port,
            path: routePath,
            method,
            headers: rawBody !== undefined
                ? {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(rawBody),
                }
                : undefined,
        }, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let parsed = {};
                try {
                    parsed = JSON.parse(text);
                }
                catch {
                    parsed = { raw: text };
                }
                resolve({
                    status: res.statusCode ?? 500,
                    body: parsed,
                });
            });
        });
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
(0, vitest_1.describe)('API Contract, Validation, Gap Timeout, Verdicts & Concurrency', () => {
    let server = null;
    let port = 0;
    const sessionId = 'S-INT-201';
    (0, vitest_1.beforeAll)(async () => {
        await prisma_1.prisma.session.deleteMany({ where: { sessionId } });
        const app = (0, app_1.createApp)();
        server = http_1.default.createServer(app);
        await new Promise((resolve) => {
            server.listen(0, '127.0.0.1', () => {
                const addr = server.address();
                if (addr && typeof addr === 'object') {
                    port = addr.port;
                }
                resolve();
            });
        });
    });
    (0, vitest_1.afterAll)(async () => {
        await prisma_1.prisma.session.deleteMany({ where: { sessionId } }).catch(() => { });
        if (server) {
            await new Promise((resolve) => {
                server.close(() => resolve());
            });
        }
        await prisma_1.prisma.$disconnect().catch(() => { });
    });
    (0, vitest_1.it)('returns 200 {"status": "ok"} on GET /health and 400 MALFORMED_JSON on invalid JSON', async () => {
        const health = await requestRaw(port, 'GET', '/health');
        (0, vitest_1.expect)(health.status).toBe(200);
        (0, vitest_1.expect)(health.body).toEqual({ status: 'ok' });
        const malformed = await requestRaw(port, 'POST', '/decide', '{bad json');
        (0, vitest_1.expect)(malformed.status).toBe(400);
        (0, vitest_1.expect)(malformed.body).toEqual({ error: 'MALFORMED_JSON' });
    });
    (0, vitest_1.it)('returns 400 UNKNOWN_SESSION for unknown session and 400 MISSING_FIELD for missing required field', async () => {
        const unknownSess = await requestRaw(port, 'POST', '/decide', JSON.stringify({
            session_id: 'S-DOES-NOT-EXIST',
            seq: 2,
            type: 'SIM_SWAP',
            ts: '2026-12-10T22:05:00+06:00',
            received_at: '2026-12-10T22:05:01+06:00',
            customer: baseCustomer,
        }));
        (0, vitest_1.expect)(unknownSess.status).toBe(400);
        (0, vitest_1.expect)(unknownSess.body).toEqual({ error: 'UNKNOWN_SESSION' });
        const missingField = await requestRaw(port, 'POST', '/decide', JSON.stringify({
            session_id: sessionId,
            seq: 1,
            type: 'SESSION_START',
            ts: '2026-12-10T22:00:00+06:00',
        }));
        (0, vitest_1.expect)(missingField.status).toBe(400);
        (0, vitest_1.expect)(missingField.body).toEqual({ error: 'MISSING_FIELD' });
    });
    (0, vitest_1.it)('handles session start, gap timeout (1500ms), PAYLOAD_MISMATCH, and concurrent money-out requests', { timeout: 15000 }, async () => {
        const startRes = await requestRaw(port, 'POST', '/decide', JSON.stringify({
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
        }));
        if (startRes.status !== 200) {
            throw new Error(`SESSION_START failed (${startRes.status}): ${JSON.stringify(startRes.body)}`);
        }
        (0, vitest_1.expect)(startRes.body).toEqual({
            decision: 'ACK',
            reason_codes: ['NONE'],
            matched_rules: [],
            actions: [],
        });
        const seq3Res = await requestRaw(port, 'POST', '/decide', JSON.stringify({
            session_id: sessionId,
            seq: 3,
            type: 'SALARY_CREDIT',
            ts: '2026-12-10T22:02:00+06:00',
            received_at: '2026-12-10T22:02:00+06:00',
            customer: baseCustomer,
            account_id: 'A-201',
            amount: 20000,
            source: 'ACME Corp',
        }));
        (0, vitest_1.expect)(seq3Res.status).toBe(200);
        (0, vitest_1.expect)(seq3Res.body.decision).toBe('APPROVE');
        (0, vitest_1.expect)(seq3Res.body.balance_after).toBe(70000);
        const lateSeq2 = await requestRaw(port, 'POST', '/decide', JSON.stringify({
            session_id: sessionId,
            seq: 2,
            type: 'SIM_SWAP',
            ts: '2026-12-10T22:01:00+06:00',
            received_at: '2026-12-10T22:03:00+06:00',
            customer: baseCustomer,
        }));
        (0, vitest_1.expect)(lateSeq2.status).toBe(409);
        (0, vitest_1.expect)(lateSeq2.body).toEqual({ error: 'STALE_SEQ' });
        const mismatchSeq3 = await requestRaw(port, 'POST', '/decide', JSON.stringify({
            session_id: sessionId,
            seq: 3,
            type: 'SALARY_CREDIT',
            ts: '2026-12-10T22:02:00+06:00',
            received_at: '2026-12-10T22:02:00+06:00',
            customer: baseCustomer,
            account_id: 'A-201',
            amount: 99999,
            source: 'ACME Corp',
        }));
        (0, vitest_1.expect)(mismatchSeq3.status).toBe(409);
        (0, vitest_1.expect)(mismatchSeq3.body).toEqual({ error: 'PAYLOAD_MISMATCH' });
        const concurrentEvents = [4, 5, 6, 7].map((seq, idx) => requestRaw(port, 'POST', '/decide', JSON.stringify({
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
        })));
        const results = await Promise.all(concurrentEvents);
        const approvedCount = results.filter((r) => r.status === 200 && r.body.decision === 'APPROVE').length;
        const insufficientCount = results.filter((r) => r.status === 200 &&
            r.body.decision === 'DECLINE' &&
            Array.isArray(r.body.reason_codes) &&
            r.body.reason_codes.includes('INSUFFICIENT_FUNDS')).length;
        (0, vitest_1.expect)(approvedCount).toBe(2);
        (0, vitest_1.expect)(insufficientCount).toBe(2);
        const finalAccount = await prisma_1.prisma.account.findUnique({
            where: {
                sessionId_accountId: {
                    sessionId,
                    accountId: 'A-201',
                },
            },
        });
        (0, vitest_1.expect)(finalAccount?.availableBalance).toBe(BigInt(20000));
    });
});
