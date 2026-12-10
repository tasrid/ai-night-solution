"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.analystService = exports.AnalystService = void 0;
const client_1 = require("@prisma/client");
function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
class AnalystService {
    async processVerdict(tx, sessionId, currentSeq, event) {
        const refSeq = typeof event.ref_seq === 'number' && Number.isInteger(event.ref_seq) ? event.ref_seq : null;
        const verdict = event.verdict === 'FRAUD' || event.verdict === 'LEGIT' ? event.verdict : null;
        if (refSeq === null || verdict === null) {
            return;
        }
        // Only earlier events already processed can be resolved
        if (refSeq >= currentSeq) {
            return;
        }
        const targetEvent = await tx.sessionEvent.findUnique({
            where: {
                sessionId_seq: { sessionId, seq: refSeq },
            },
        });
        if (!targetEvent || targetEvent.status !== client_1.EventRecordStatus.PROCESSED) {
            return;
        }
        const targetPayload = isPlainObject(targetEvent.payloadJson) ? targetEvent.payloadJson : {};
        const targetType = typeof targetPayload.type === 'string' ? targetPayload.type : targetEvent.eventType;
        // If FRAUD verdict on a TRANSFER, mark counterparty.account_id as confirmed fraud payee
        if (verdict === 'FRAUD' && targetType === 'TRANSFER') {
            const cpObj = isPlainObject(targetPayload.counterparty) ? targetPayload.counterparty : null;
            const cpAccountId = cpObj && typeof cpObj.account_id === 'string' ? cpObj.account_id : null;
            if (cpAccountId) {
                await tx.confirmedFraudPayee.upsert({
                    where: {
                        sessionId_counterpartyAccountId: {
                            sessionId,
                            counterpartyAccountId: cpAccountId,
                        },
                    },
                    create: {
                        sessionId,
                        counterpartyAccountId: cpAccountId,
                    },
                    update: {},
                });
            }
        }
        // Money resolution applies only if target was a HOLD and is still unresolved
        if (targetEvent.decision !== 'HOLD' ||
            targetEvent.verdictProcessed ||
            targetEvent.holdReleased ||
            targetEvent.holdCaptured) {
            return;
        }
        const sourceAccountId = typeof targetPayload.account_id === 'string' ? targetPayload.account_id : targetEvent.accountId;
        const amountRaw = targetPayload.amount;
        const amount = typeof amountRaw === 'number' && Number.isInteger(amountRaw) && amountRaw > 0
            ? BigInt(amountRaw)
            : targetEvent.amount && targetEvent.amount > BigInt(0)
                ? targetEvent.amount
                : null;
        if (!sourceAccountId || amount === null) {
            await tx.sessionEvent.update({
                where: { id: targetEvent.id },
                data: { verdictProcessed: true },
            });
            return;
        }
        // Lock source account row
        const sourceRows = await tx.$queryRaw `
      SELECT id, available_balance, reserved_hold_balance
      FROM accounts
      WHERE session_id = ${sessionId} AND account_id = ${sourceAccountId}
      FOR UPDATE
    `;
        const sourceAcc = sourceRows[0];
        if (!sourceAcc) {
            await tx.sessionEvent.update({
                where: { id: targetEvent.id },
                data: { verdictProcessed: true },
            });
            return;
        }
        const nextReserved = sourceAcc.reserved_hold_balance >= amount
            ? sourceAcc.reserved_hold_balance - amount
            : BigInt(0);
        if (verdict === 'FRAUD') {
            // Release reserved hold back to available balance
            await tx.account.update({
                where: { id: sourceAcc.id },
                data: {
                    availableBalance: sourceAcc.available_balance + amount,
                    reservedHoldBalance: nextReserved,
                },
            });
            await tx.sessionEvent.update({
                where: { id: targetEvent.id },
                data: {
                    verdictProcessed: true,
                    holdReleased: true,
                },
            });
            return;
        }
        // verdict === 'LEGIT': capture hold (reservation becomes final debit)
        await tx.account.update({
            where: { id: sourceAcc.id },
            data: {
                reservedHoldBalance: nextReserved,
            },
        });
        // For INTERNAL transfer, credit receiving A- account when analyst rules LEGIT
        const rail = typeof targetPayload.rail === 'string' ? targetPayload.rail : null;
        if (targetType === 'TRANSFER' && rail === 'INTERNAL') {
            const cpObj = isPlainObject(targetPayload.counterparty) ? targetPayload.counterparty : null;
            const recipientAccountId = cpObj && typeof cpObj.account_id === 'string' ? cpObj.account_id : null;
            if (recipientAccountId) {
                const destRows = await tx.$queryRaw `
          SELECT id, available_balance
          FROM accounts
          WHERE session_id = ${sessionId} AND account_id = ${recipientAccountId}
          FOR UPDATE
        `;
                const destAcc = destRows[0];
                if (destAcc) {
                    await tx.account.update({
                        where: { id: destAcc.id },
                        data: {
                            availableBalance: destAcc.available_balance + amount,
                        },
                    });
                }
            }
        }
        await tx.sessionEvent.update({
            where: { id: targetEvent.id },
            data: {
                verdictProcessed: true,
                holdCaptured: true,
            },
        });
    }
}
exports.AnalystService = AnalystService;
exports.analystService = new AnalystService();
