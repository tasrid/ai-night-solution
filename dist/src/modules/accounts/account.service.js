"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.accountService = exports.AccountService = void 0;
const client_1 = require("@prisma/client");
const feature_calculator_1 = require("../features/feature.calculator");
const rule_evaluator_1 = require("../rules/evaluator/rule.evaluator");
const session_service_1 = require("../session/session.service");
const analyst_service_1 = require("../analysts/analyst.service");
function toJsonSafeBalance(val) {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val.toString();
}
function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
class AccountService {
    async executeEventInTransaction(tx, sessionCtx, event) {
        const eventType = event.type;
        const rawEventObj = event;
        if (eventType === 'ANALYST_VERDICT') {
            await analyst_service_1.analystService.processVerdict(tx, sessionCtx.sessionId, event.seq, rawEventObj);
            return {
                httpResult: {
                    httpStatus: 200,
                    body: {
                        decision: 'ACK',
                        reason_codes: ['NONE'],
                        matched_rules: [],
                        actions: [],
                    },
                },
                meta: {
                    decision: client_1.DecisionType.ACK,
                    reasonCodes: ['NONE'],
                    matchedRules: [],
                    amount: null,
                    accountId: null,
                },
            };
        }
        if (!(0, feature_calculator_1.isMoneyEvent)(eventType)) {
            return {
                httpResult: {
                    httpStatus: 200,
                    body: {
                        decision: 'ACK',
                        reason_codes: ['NONE'],
                        matched_rules: [],
                        actions: [],
                    },
                },
                meta: {
                    decision: client_1.DecisionType.ACK,
                    reasonCodes: ['NONE'],
                    matchedRules: [],
                    amount: null,
                    accountId: null,
                },
            };
        }
        const accountId = typeof event.account_id === 'string' ? event.account_id : '';
        const amountNum = typeof event.amount === 'number' ? event.amount : 0;
        const amountBig = BigInt(amountNum);
        // Lock primary account row
        const accRows = await tx.$queryRaw `
      SELECT
        id,
        account_id,
        customer_id,
        opening_balance,
        available_balance,
        reserved_hold_balance,
        is_frozen
      FROM accounts
      WHERE session_id = ${sessionCtx.sessionId} AND account_id = ${accountId}
      FOR UPDATE
    `;
        const accountRow = accRows[0];
        if (!accountRow) {
            return {
                httpResult: {
                    httpStatus: 400,
                    body: { error: 'UNKNOWN_ACCOUNT' },
                },
                meta: {
                    decision: client_1.DecisionType.DECLINE,
                    reasonCodes: ['NONE'],
                    matchedRules: [],
                    amount: amountBig,
                    accountId,
                },
            };
        }
        // Step 1: Money coming in -> credit immediately (even if frozen), APPROVE with ["NONE"], no rules
        if ((0, feature_calculator_1.isMoneyInEvent)(eventType)) {
            const updatedAvail = accountRow.available_balance + amountBig;
            await tx.account.update({
                where: { id: accountRow.id },
                data: { availableBalance: updatedAvail },
            });
            const body = {
                decision: 'APPROVE',
                reason_codes: ['NONE'],
                matched_rules: [],
                actions: [],
                balance_after: toJsonSafeBalance(updatedAvail),
                facts: {},
                explanation: `APPROVE incoming ${eventType} of ${amountNum} Taka to ${accountId}; balance_after=${toJsonSafeBalance(updatedAvail)}.`,
            };
            return {
                httpResult: { httpStatus: 200, body },
                meta: {
                    decision: client_1.DecisionType.APPROVE,
                    reasonCodes: ['NONE'],
                    matchedRules: [],
                    amount: amountBig,
                    accountId,
                },
            };
        }
        // Money-out event (TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY)
        // Step 2: Frozen account
        if (accountRow.is_frozen) {
            const body = {
                decision: 'DECLINE',
                reason_codes: ['ACCOUNT_FROZEN'],
                matched_rules: [],
                actions: [],
                balance_after: toJsonSafeBalance(accountRow.available_balance),
                facts: {},
                explanation: `DECLINE ${eventType} on frozen account ${accountId} (ACCOUNT_FROZEN).`,
            };
            return {
                httpResult: { httpStatus: 200, body },
                meta: {
                    decision: client_1.DecisionType.DECLINE,
                    reasonCodes: ['ACCOUNT_FROZEN'],
                    matchedRules: [],
                    amount: amountBig,
                    accountId,
                },
            };
        }
        // Step 3: Funds check
        if (accountRow.available_balance < amountBig) {
            const body = {
                decision: 'DECLINE',
                reason_codes: ['INSUFFICIENT_FUNDS'],
                matched_rules: [],
                actions: [],
                balance_after: toJsonSafeBalance(accountRow.available_balance),
                facts: {},
                explanation: `DECLINE ${eventType} of ${amountNum} Taka from ${accountId} due to INSUFFICIENT_FUNDS (available=${toJsonSafeBalance(accountRow.available_balance)}).`,
            };
            return {
                httpResult: { httpStatus: 200, body },
                meta: {
                    decision: client_1.DecisionType.DECLINE,
                    reasonCodes: ['INSUFFICIENT_FUNDS'],
                    matchedRules: [],
                    amount: amountBig,
                    accountId,
                },
            };
        }
        // Step 4: Rule engine
        const activeRuleset = sessionCtx.activeRuleset;
        const requestedFacts = activeRuleset ? activeRuleset.referencedFacts : [];
        const fraudRows = await tx.confirmedFraudPayee.findMany({
            where: { sessionId: sessionCtx.sessionId },
            select: { counterpartyAccountId: true },
        });
        const confirmedFraudPayees = new Set(fraudRows.map((r) => r.counterpartyAccountId));
        const featureCalculator = new feature_calculator_1.FeatureCalculator();
        const computedFacts = await featureCalculator.computeFacts({
            tx,
            sessionId: sessionCtx.sessionId,
            currentSeq: event.seq,
            currentEvent: rawEventObj,
            accountBalanceBeforeEvent: accountRow.available_balance,
            confirmedFraudPayees,
        }, requestedFacts);
        let finalDecision;
        let reasonCodes;
        let matchedRules;
        let shouldFreezeAccount = false;
        let factsPayload = {};
        let explanation;
        if (!activeRuleset) {
            finalDecision = 'APPROVE';
            reasonCodes = ['NONE'];
            matchedRules = [];
            factsPayload = {};
            explanation = `APPROVE by default (no compiled ruleset active).`;
        }
        else {
            const evalOut = rule_evaluator_1.ruleEvaluator.evaluate(activeRuleset, computedFacts);
            finalDecision = evalOut.decision;
            reasonCodes = [...evalOut.reasonCodes];
            matchedRules = evalOut.matchedRules;
            shouldFreezeAccount = evalOut.freeze;
            factsPayload = evalOut.facts;
            explanation = evalOut.explanation;
        }
        // Step 5: Hold capacity
        if (finalDecision === 'HOLD') {
            const hasCapacity = await session_service_1.sessionService.consumeHoldCapacityIfAvailable(tx, sessionCtx.sessionId, sessionCtx.holdCapacityPerHour, event.ts);
            if (!hasCapacity) {
                finalDecision = 'APPROVE';
                reasonCodes = ['HOLD_CAPACITY_EXCEEDED'];
                explanation = `${explanation} Hold capacity exceeded for Dhaka hour; converted to APPROVE (HOLD_CAPACITY_EXCEEDED).`;
            }
        }
        // Step 6: Freeze (only when final decision is DECLINE and any matched DECLINE rule has freeze: true)
        const actions = [];
        if (finalDecision === 'DECLINE' && shouldFreezeAccount) {
            shouldFreezeAccount = true;
            actions.push({ type: 'FREEZE', account_id: accountId });
        }
        else {
            shouldFreezeAccount = false;
        }
        // Step 7: Apply money effect and compute balance_after
        let nextAvailable = accountRow.available_balance;
        let nextReserved = accountRow.reserved_hold_balance;
        if (finalDecision === 'APPROVE') {
            nextAvailable = accountRow.available_balance - amountBig;
            // Credit receiving A- account immediately on approved INTERNAL transfer
            if (eventType === 'TRANSFER') {
                const rail = typeof event.rail === 'string' ? event.rail : null;
                const cpObj = isPlainObject(event.counterparty) ? event.counterparty : null;
                const recipientId = cpObj && typeof cpObj.account_id === 'string' ? cpObj.account_id : null;
                if (rail === 'INTERNAL' && recipientId) {
                    const destRows = await tx.$queryRaw `
            SELECT id, available_balance
            FROM accounts
            WHERE session_id = ${sessionCtx.sessionId} AND account_id = ${recipientId}
            FOR UPDATE
          `;
                    const destAcc = destRows[0];
                    if (destAcc) {
                        await tx.account.update({
                            where: { id: destAcc.id },
                            data: { availableBalance: destAcc.available_balance + amountBig },
                        });
                    }
                }
            }
        }
        else if (finalDecision === 'HOLD') {
            nextAvailable = accountRow.available_balance - amountBig;
            nextReserved = accountRow.reserved_hold_balance + amountBig;
        }
        await tx.account.update({
            where: { id: accountRow.id },
            data: {
                availableBalance: nextAvailable,
                reservedHoldBalance: nextReserved,
                isFrozen: accountRow.is_frozen || shouldFreezeAccount,
            },
        });
        const responseBody = {
            decision: finalDecision,
            reason_codes: reasonCodes.length > 0 ? reasonCodes : ['NONE'],
            matched_rules: matchedRules,
            actions,
            balance_after: toJsonSafeBalance(nextAvailable),
            facts: factsPayload,
            explanation,
        };
        const prismaDecision = finalDecision === 'APPROVE'
            ? client_1.DecisionType.APPROVE
            : finalDecision === 'HOLD'
                ? client_1.DecisionType.HOLD
                : client_1.DecisionType.DECLINE;
        return {
            httpResult: {
                httpStatus: 200,
                body: responseBody,
            },
            meta: {
                decision: prismaDecision,
                reasonCodes,
                matchedRules,
                amount: amountBig,
                accountId,
            },
        };
    }
}
exports.AccountService = AccountService;
exports.accountService = new AccountService();
