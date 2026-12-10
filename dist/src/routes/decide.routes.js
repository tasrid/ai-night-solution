"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.decideRouter = void 0;
const express_1 = require("express");
const client_1 = require("@prisma/client");
const prisma_1 = require("../utils/prisma");
const lock_1 = require("../utils/lock");
const hash_1 = require("../utils/hash");
const time_1 = require("../utils/time");
const decide_validator_1 = require("../validators/decide.validator");
const validate_middleware_1 = require("../middleware/validate.middleware");
const event_processor_1 = require("../modules/events/event.processor");
const session_service_1 = require("../modules/session/session.service");
const rule_compiler_1 = require("../modules/rules/compiler/rule.compiler");
const account_service_1 = require("../modules/accounts/account.service");
const decideRouter = (0, express_1.Router)();
exports.decideRouter = decideRouter;
function isPlainObject(val) {
    return typeof val === 'object' && val !== null && !Array.isArray(val);
}
async function loadCompiledRulesetForSession(tx, sessionId) {
    const sessionRow = await tx.session.findUnique({
        where: { sessionId },
        select: { activeRulesetId: true },
    });
    if (!sessionRow || !sessionRow.activeRulesetId) {
        return null;
    }
    const rs = await tx.ruleset.findUnique({
        where: { id: sessionRow.activeRulesetId },
    });
    if (!rs || !rs.isCompiled) {
        return null;
    }
    return rs.compiledRulesJson;
}
decideRouter.post('/decide', validate_middleware_1.validateDecideRequest, async (req, res, next) => {
    try {
        const event = req.body;
        const sessionId = event.session_id;
        const seq = event.seq;
        const payloadHash = (0, hash_1.computePayloadHash)(event);
        const preCheck = await lock_1.sessionLock.runExclusive(sessionId, async () => {
            const existing = await prisma_1.prisma.sessionEvent.findUnique({
                where: { sessionId_seq: { sessionId, seq } },
            });
            if (existing &&
                (existing.status === client_1.EventRecordStatus.PROCESSED ||
                    existing.status === client_1.EventRecordStatus.FAILED_422)) {
                if (existing.payloadHash !== payloadHash) {
                    return {
                        kind: 'ERROR',
                        result: { httpStatus: 409, body: { error: 'PAYLOAD_MISMATCH' } },
                    };
                }
                return {
                    kind: 'REPLAY',
                    result: {
                        httpStatus: existing.httpStatus ?? 200,
                        body: existing.responseJson ?? {},
                    },
                };
            }
            if (existing && existing.status === client_1.EventRecordStatus.SKIPPED) {
                return {
                    kind: 'ERROR',
                    result: { httpStatus: 409, body: { error: 'STALE_SEQ' } },
                };
            }
            if (event.type === 'SESSION_START') {
                return { kind: 'OK' };
            }
            try {
                await prisma_1.prisma.$transaction(async (tx) => {
                    await (0, decide_validator_1.validateSessionAndAccounts)(tx, event);
                });
                return { kind: 'OK' };
            }
            catch (err) {
                if (err instanceof decide_validator_1.DecideValidationError) {
                    return {
                        kind: 'ERROR',
                        result: { httpStatus: err.httpStatus, body: { error: err.code } },
                    };
                }
                throw err;
            }
        });
        if (preCheck.kind === 'ERROR' || preCheck.kind === 'REPLAY') {
            res.status(preCheck.result.httpStatus).json(preCheck.result.body);
            return;
        }
        const result = await event_processor_1.eventProcessor.handleEvent(event, {
            executeEvent: async (tx, sessionRow, currentEvent, currentHash) => {
                const eventType = currentEvent.type;
                const indexFields = (0, event_processor_1.extractEventIndexFields)(currentEvent);
                const epochSec = (0, time_1.parseDhakaTimestampToEpochSec)(currentEvent.ts);
                if (eventType === 'SESSION_START') {
                    const cfg = currentEvent.config;
                    await session_service_1.sessionService.createSession(tx, sessionRow.sessionId, cfg);
                }
                await tx.sessionEvent.upsert({
                    where: { sessionId_seq: { sessionId: sessionRow.sessionId, seq: currentEvent.seq } },
                    create: {
                        sessionId: sessionRow.sessionId,
                        seq: currentEvent.seq,
                        eventType,
                        eventTs: currentEvent.ts,
                        eventEpochSec: epochSec,
                        payloadJson: currentEvent,
                        payloadHash: currentHash,
                        status: client_1.EventRecordStatus.BUFFERED,
                        amount: indexFields.amount,
                        accountId: indexFields.accountId,
                        customerId: indexFields.customerId,
                        counterpartyAccountId: indexFields.counterpartyAccountId,
                        cardId: indexFields.cardId,
                        deviceId: indexFields.deviceId,
                        beneficiaryAccountId: indexFields.beneficiaryAccountId,
                    },
                    update: {
                        eventType,
                        eventTs: currentEvent.ts,
                        eventEpochSec: epochSec,
                        payloadJson: currentEvent,
                        payloadHash: currentHash,
                        amount: indexFields.amount,
                        accountId: indexFields.accountId,
                        customerId: indexFields.customerId,
                        counterpartyAccountId: indexFields.counterpartyAccountId,
                        cardId: indexFields.cardId,
                        deviceId: indexFields.deviceId,
                        beneficiaryAccountId: indexFields.beneficiaryAccountId,
                    },
                });
                if (eventType === 'SESSION_START') {
                    const cfg = currentEvent.config;
                    try {
                        const compiled = await rule_compiler_1.ruleCompiler.compileRuleset(cfg.rules);
                        const createdRuleset = await tx.ruleset.create({
                            data: {
                                sessionId: sessionRow.sessionId,
                                version: compiled.version,
                                rawRulesJson: cfg.rules,
                                compiledRulesJson: compiled,
                                defaultDecision: compiled.default.decision,
                                defaultReason: compiled.default.reason,
                                isCompiled: true,
                                createdAtSeq: currentEvent.seq,
                            },
                        });
                        await session_service_1.sessionService.setActiveRuleset(tx, sessionRow.sessionId, createdRuleset.id);
                    }
                    catch (compileErr) {
                        if (compileErr instanceof rule_compiler_1.RuleCompilationError) {
                            const rawObj = isPlainObject(cfg.rules) ? cfg.rules : {};
                            const defObj = isPlainObject(rawObj.default) ? rawObj.default : {};
                            const fallbackDefaultDecision = typeof defObj.decision === 'string' ? defObj.decision : 'APPROVE';
                            const fallbackDefaultReason = typeof defObj.reason === 'string' ? defObj.reason : 'NONE';
                            const fallbackVersion = typeof rawObj.version === 'string' ? rawObj.version : 'UNCOMPILED';
                            await tx.ruleset.create({
                                data: {
                                    sessionId: sessionRow.sessionId,
                                    version: fallbackVersion,
                                    rawRulesJson: cfg.rules,
                                    compiledRulesJson: client_1.Prisma.JsonNull,
                                    defaultDecision: fallbackDefaultDecision,
                                    defaultReason: fallbackDefaultReason,
                                    isCompiled: false,
                                    createdAtSeq: currentEvent.seq,
                                },
                            });
                            await tx.sessionEvent.update({
                                where: { sessionId_seq: { sessionId: sessionRow.sessionId, seq: currentEvent.seq } },
                                data: {
                                    decision: client_1.DecisionType.ACK,
                                    reasonCodesJson: ['NONE'],
                                    matchedRulesJson: [],
                                },
                            });
                            return {
                                httpStatus: 422,
                                body: { error: 'COMPILATION_FAILED' },
                            };
                        }
                        throw compileErr;
                    }
                    await tx.sessionEvent.update({
                        where: { sessionId_seq: { sessionId: sessionRow.sessionId, seq: currentEvent.seq } },
                        data: {
                            decision: client_1.DecisionType.ACK,
                            reasonCodesJson: ['NONE'],
                            matchedRulesJson: [],
                        },
                    });
                    return {
                        httpStatus: 200,
                        body: {
                            decision: 'ACK',
                            reason_codes: ['NONE'],
                            matched_rules: [],
                            actions: [],
                        },
                    };
                }
                if (eventType === 'RULES_UPDATE') {
                    const rawRules = currentEvent.rules;
                    try {
                        const compiled = await rule_compiler_1.ruleCompiler.compileRuleset(rawRules);
                        const createdRuleset = await tx.ruleset.create({
                            data: {
                                sessionId: sessionRow.sessionId,
                                version: compiled.version,
                                rawRulesJson: rawRules,
                                compiledRulesJson: compiled,
                                defaultDecision: compiled.default.decision,
                                defaultReason: compiled.default.reason,
                                isCompiled: true,
                                createdAtSeq: currentEvent.seq,
                            },
                        });
                        await session_service_1.sessionService.setActiveRuleset(tx, sessionRow.sessionId, createdRuleset.id);
                    }
                    catch (compileErr) {
                        if (compileErr instanceof rule_compiler_1.RuleCompilationError) {
                            await tx.sessionEvent.update({
                                where: { sessionId_seq: { sessionId: sessionRow.sessionId, seq: currentEvent.seq } },
                                data: {
                                    decision: client_1.DecisionType.ACK,
                                    reasonCodesJson: ['NONE'],
                                    matchedRulesJson: [],
                                },
                            });
                            return {
                                httpStatus: 422,
                                body: { error: 'COMPILATION_FAILED' },
                            };
                        }
                        throw compileErr;
                    }
                    await tx.sessionEvent.update({
                        where: { sessionId_seq: { sessionId: sessionRow.sessionId, seq: currentEvent.seq } },
                        data: {
                            decision: client_1.DecisionType.ACK,
                            reasonCodesJson: ['NONE'],
                            matchedRulesJson: [],
                        },
                    });
                    return {
                        httpStatus: 200,
                        body: {
                            decision: 'ACK',
                            reason_codes: ['NONE'],
                            matched_rules: [],
                            actions: [],
                        },
                    };
                }
                if (eventType === 'SESSION_END') {
                    await session_service_1.sessionService.endSession(tx, sessionRow.sessionId);
                    await tx.sessionEvent.update({
                        where: { sessionId_seq: { sessionId: sessionRow.sessionId, seq: currentEvent.seq } },
                        data: {
                            decision: client_1.DecisionType.ACK,
                            reasonCodesJson: ['NONE'],
                            matchedRulesJson: [],
                        },
                    });
                    return {
                        httpStatus: 200,
                        body: {
                            decision: 'ACK',
                            reason_codes: ['NONE'],
                            matched_rules: [],
                            actions: [],
                        },
                    };
                }
                const activeRuleset = await loadCompiledRulesetForSession(tx, sessionRow.sessionId);
                const pipelineOut = await account_service_1.accountService.executeEventInTransaction(tx, {
                    sessionId: sessionRow.sessionId,
                    holdCapacityPerHour: sessionRow.holdCapacityPerHour,
                    activeRuleset,
                }, currentEvent);
                await tx.sessionEvent.update({
                    where: { sessionId_seq: { sessionId: sessionRow.sessionId, seq: currentEvent.seq } },
                    data: {
                        decision: pipelineOut.meta.decision,
                        reasonCodesJson: pipelineOut.meta.reasonCodes,
                        matchedRulesJson: pipelineOut.meta.matchedRules,
                        amount: pipelineOut.meta.amount,
                        accountId: pipelineOut.meta.accountId,
                    },
                });
                return pipelineOut.httpResult;
            },
        });
        res.status(result.httpStatus).json(result.body);
    }
    catch (err) {
        if (err instanceof decide_validator_1.DecideValidationError) {
            next(err);
            return;
        }
        next(err);
    }
});
