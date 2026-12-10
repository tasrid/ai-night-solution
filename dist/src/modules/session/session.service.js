"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sessionService = exports.SessionService = void 0;
const client_1 = require("@prisma/client");
const prisma_1 = require("../../utils/prisma");
const time_1 = require("../../utils/time");
class SessionService {
    async createSession(tx, sessionId, config) {
        await tx.session.create({
            data: {
                sessionId,
                status: client_1.SessionStatus.ACTIVE,
                nightStart: config.night_start,
                nightEnd: config.night_end,
                holdCapacityPerHour: config.hold_capacity_per_hour,
                gapTimeoutMs: config.gap_timeout_ms,
                nextExpectedSeq: 1,
                highestProcessedSeq: 0,
                activeRulesetId: null,
            },
        });
        if (config.accounts.length > 0) {
            await tx.account.createMany({
                data: config.accounts.map((acc) => {
                    const opening = BigInt(acc.balance);
                    return {
                        sessionId,
                        accountId: acc.account_id,
                        customerId: acc.customer_id,
                        openingBalance: opening,
                        availableBalance: opening,
                        reservedHoldBalance: BigInt(0),
                        isFrozen: false,
                    };
                }),
            });
        }
    }
    async endSession(tx, sessionId) {
        await tx.session.update({
            where: { sessionId },
            data: {
                status: client_1.SessionStatus.ENDED,
            },
        });
    }
    async setActiveRuleset(tx, sessionId, rulesetId) {
        await tx.session.update({
            where: { sessionId },
            data: {
                activeRulesetId: rulesetId,
            },
        });
    }
    async consumeHoldCapacityIfAvailable(tx, sessionId, capacityPerHour, eventTs) {
        if (capacityPerHour <= 0) {
            return false;
        }
        const hourKey = (0, time_1.getDhakaHourKey)(eventTs);
        await tx.holdCapacityUsage.upsert({
            where: {
                sessionId_dhakaHourKey: {
                    sessionId,
                    dhakaHourKey: hourKey,
                },
            },
            create: {
                sessionId,
                dhakaHourKey: hourKey,
                holdsUsed: 0,
            },
            update: {},
        });
        const rows = await tx.$queryRaw `
      SELECT id, holds_used
      FROM hold_capacity_usages
      WHERE session_id = ${sessionId} AND dhaka_hour_key = ${hourKey}
      FOR UPDATE
    `;
        const current = rows[0];
        if (!current || current.holds_used >= capacityPerHour) {
            return false;
        }
        await tx.holdCapacityUsage.update({
            where: { id: current.id },
            data: {
                holdsUsed: current.holds_used + 1,
            },
        });
        return true;
    }
    async getSessionOrNull(sessionId) {
        return prisma_1.prisma.session.findUnique({
            where: { sessionId },
        });
    }
}
exports.SessionService = SessionService;
exports.sessionService = new SessionService();
