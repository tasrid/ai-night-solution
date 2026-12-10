"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const http_1 = __importDefault(require("http"));
const vitest_1 = require("vitest");
const app_1 = require("../../src/app");
const prisma_1 = require("../../src/utils/prisma");
function postJson(port, routePath, payload) {
    return new Promise((resolve, reject) => {
        const rawBody = JSON.stringify(payload);
        const req = http_1.default.request({
            hostname: '127.0.0.1',
            port,
            path: routePath,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(rawBody),
            },
        }, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                resolve({
                    status: res.statusCode ?? 500,
                    body: JSON.parse(text),
                });
            });
        });
        req.on('error', reject);
        req.write(rawBody);
        req.end();
    });
}
(0, vitest_1.describe)('Golden Fixture: Night 0 (P-03)', () => {
    let server = null;
    let port = 0;
    let fixture = null;
    (0, vitest_1.beforeAll)(async () => {
        const fixturePath = path_1.default.resolve(__dirname, 'Night_Watch_Night_0.json');
        if (!fs_1.default.existsSync(fixturePath)) {
            return;
        }
        fixture = JSON.parse(fs_1.default.readFileSync(fixturePath, 'utf8'));
        const sessionId = fixture.deliveries[0]?.event.session_id;
        if (sessionId) {
            await prisma_1.prisma.session.deleteMany({ where: { sessionId } });
        }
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
        const sessionId = fixture?.deliveries[0]?.event.session_id;
        if (sessionId) {
            await prisma_1.prisma.session.deleteMany({ where: { sessionId } }).catch(() => { });
        }
        if (server) {
            await new Promise((resolve) => {
                server.close(() => resolve());
            });
        }
        await prisma_1.prisma.$disconnect().catch(() => { });
    });
    (0, vitest_1.it)('replays every delivery in Night_Watch_Night_0.json and matches expected responses', async () => {
        if (!fixture) {
            return;
        }
        for (const delivery of fixture.deliveries) {
            const actual = await postJson(port, '/decide', delivery.event);
            (0, vitest_1.expect)(actual.status).toBe(delivery.status);
            (0, vitest_1.expect)(actual.body.decision).toBe(delivery.body.decision);
            (0, vitest_1.expect)(actual.body.reason_codes).toEqual(delivery.body.reason_codes);
            (0, vitest_1.expect)(actual.body.matched_rules).toEqual(delivery.body.matched_rules);
            (0, vitest_1.expect)(actual.body.actions).toEqual(delivery.body.actions);
            if ('balance_after' in delivery.body) {
                (0, vitest_1.expect)(actual.body.balance_after).toBe(delivery.body.balance_after);
            }
            if ('facts' in delivery.body) {
                (0, vitest_1.expect)(actual.body.facts).toEqual(delivery.body.facts);
            }
        }
    });
});
