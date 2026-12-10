"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.eventProcessor = exports.EventProcessor = void 0;
exports.extractEventIndexFields = extractEventIndexFields;
const client_1 = require("@prisma/client");
const prisma_1 = require("../../utils/prisma");
const lock_1 = require("../../utils/lock");
const hash_1 = require("../../utils/hash");
const time_1 = require("../../utils/time");
function extractEventIndexFields(event) {
    const amountRaw = event.amount;
    const amount = typeof amountRaw === 'number' && Number.isInteger(amountRaw)
        ? BigInt(amountRaw)
        : typeof amountRaw === 'bigint'
            ? amountRaw
            : null;
    const accountId = typeof event.account_id === 'string' ? event.account_id : null;
    const customerObj = event.customer && typeof event.customer === 'object' && !Array.isArray(event.customer)
        ? event.customer
        : null;
    const customerId = customerObj && typeof customerObj.id === 'string' ? customerObj.id : null;
    const cpObj = event.counterparty && typeof event.counterparty === 'object' && !Array.isArray(event.counterparty)
        ? event.counterparty
        : null;
    const counterpartyAccountId = cpObj && typeof cpObj.account_id === 'string' ? cpObj.account_id : null;
    const cardId = typeof event.card_id === 'string' ? event.card_id : null;
    const deviceId = typeof event.device_id === 'string' ? event.device_id : null;
    const benObj = event.beneficiary && typeof event.beneficiary === 'object' && !Array.isArray(event.beneficiary)
        ? event.beneficiary
        : null;
    const beneficiaryAccountId = benObj && typeof benObj.account_id === 'string' ? benObj.account_id : null;
    return {
        amount,
        accountId,
        customerId,
        counterpartyAccountId,
        cardId,
        deviceId,
        beneficiaryAccountId,
    };
}
class EventProcessor {
    gapTimers = new Map();
    async handleEvent(event, hooks) {
        const sessionId = event.session_id;
        const seq = event.seq;
        const payloadHash = (0, hash_1.computePayloadHash)(event);
        // 1. Fast check for already completed/skipped seq (idempotency & 409 checks)
        const existingCheck = await lock_1.sessionLock.runExclusive(sessionId, async () => {
            const existing = await prisma_1.prisma.sessionEvent.findUnique({
                where: {
                    sessionId_seq: { sessionId, seq },
                },
            });
            if (!existing) {
                return { kind: 'NOT_FOUND' };
            }
            if (existing.status === client_1.EventRecordStatus.PROCESSED || existing.status === client_1.EventRecordStatus.FAILED_422) {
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
            if (existing.status === client_1.EventRecordStatus.SKIPPED) {
                return {
                    kind: 'ERROR',
                    result: { httpStatus: 409, body: { error: 'STALE_SEQ' } },
                };
            }
            return { kind: 'BUFFERED_OR_PENDING' };
        });
        if (existingCheck.kind === 'ERROR' || existingCheck.kind === 'REPLAY') {
            return existingCheck.result;
        }
        if (event.type === 'SESSION_START') {
            return lock_1.sessionLock.runExclusive(sessionId, async () => {
                const existingStart = await prisma_1.prisma.sessionEvent.findUnique({
                    where: { sessionId_seq: { sessionId, seq } },
                });
                if (existingStart &&
                    (existingStart.status === client_1.EventRecordStatus.PROCESSED ||
                        existingStart.status === client_1.EventRecordStatus.FAILED_422)) {
                    if (existingStart.payloadHash !== payloadHash) {
                        return { httpStatus: 409, body: { error: 'PAYLOAD_MISMATCH' } };
                    }
                    return {
                        httpStatus: existingStart.httpStatus ?? 200,
                        body: existingStart.responseJson ?? {},
                    };
                }
                const initialSessionView = {
                    sessionId,
                    status: 'ACTIVE',
                    nightStart: '',
                    nightEnd: '',
                    holdCapacityPerHour: 0,
                    gapTimeoutMs: 0,
                    nextExpectedSeq: seq,
                    highestProcessedSeq: 0,
                    activeRulesetId: null,
                };
                const result = await prisma_1.prisma.$transaction(async (tx) => {
                    const execRes = await hooks.executeEvent(tx, initialSessionView, event, payloadHash);
                    const is422 = execRes.httpStatus === 422;
                    await tx.sessionEvent.update({
                        where: { sessionId_seq: { sessionId, seq } },
                        data: {
                            status: is422 ? client_1.EventRecordStatus.FAILED_422 : client_1.EventRecordStatus.PROCESSED,
                            httpStatus: execRes.httpStatus,
                            responseJson: execRes.body,
                        },
                    });
                    await tx.session.update({
                        where: { sessionId },
                        data: {
                            nextExpectedSeq: seq + 1,
                            highestProcessedSeq: seq,
                        },
                    });
                    return execRes;
                });
                await this.drainReadyEventsLocked(sessionId, hooks);
                return result;
            });
        }
        // 2. Buffer if seq > nextExpectedSeq, and wait up to gap_timeout_ms for missing seqs
        const gapTimeoutMs = await this.bufferIfOutOfOrderAndWait(sessionId, seq, payloadHash, event);
        if (gapTimeoutMs === null) {
            return { httpStatus: 400, body: { error: 'UNKNOWN_SESSION' } };
        }
        // 3. Process in-order or drain contiguous buffered events
        return lock_1.sessionLock.runExclusive(sessionId, async () => {
            const latestRow = await prisma_1.prisma.sessionEvent.findUnique({
                where: { sessionId_seq: { sessionId, seq } },
            });
            if (latestRow) {
                if (latestRow.status === client_1.EventRecordStatus.PROCESSED ||
                    latestRow.status === client_1.EventRecordStatus.FAILED_422) {
                    if (latestRow.payloadHash !== payloadHash) {
                        return { httpStatus: 409, body: { error: 'PAYLOAD_MISMATCH' } };
                    }
                    return {
                        httpStatus: latestRow.httpStatus ?? 200,
                        body: latestRow.responseJson ?? {},
                    };
                }
                if (latestRow.status === client_1.EventRecordStatus.SKIPPED) {
                    console.log('STALE_DEBUG:', { seq, nextExpectedSeq: (await prisma_1.prisma.session.findUnique({ where: { sessionId } }))?.nextExpectedSeq });
                    return { httpStatus: 409, body: { error: 'STALE_SEQ' } };
                }
            }
            const sessionRow = await prisma_1.prisma.session.findUnique({
                where: { sessionId },
            });
            if (!sessionRow) {
                return { httpStatus: 400, body: { error: 'UNKNOWN_SESSION' } };
            }
            if (seq < sessionRow.nextExpectedSeq) {
                return { httpStatus: 409, body: { error: 'STALE_SEQ' } };
            }
            const freshSession = await prisma_1.prisma.session.findUnique({ where: { sessionId } });
            if (freshSession && seq > freshSession.nextExpectedSeq) {
                await this.advanceMissingGapLocked(sessionId, seq);
            }
            await this.drainReadyEventsLocked(sessionId, hooks);
            const finalRow = await prisma_1.prisma.sessionEvent.findUnique({
                where: { sessionId_seq: { sessionId, seq } },
            });
            if (!finalRow) {
                return { httpStatus: 409, body: { error: 'STALE_SEQ' } };
            }
            if (finalRow.status === client_1.EventRecordStatus.SKIPPED) {
                return { httpStatus: 409, body: { error: 'STALE_SEQ' } };
            }
            return {
                httpStatus: finalRow.httpStatus ?? 200,
                body: finalRow.responseJson ?? {},
            };
        });
    }
    async bufferIfOutOfOrderAndWait(sessionId, seq, payloadHash, event) {
        const state = await lock_1.sessionLock.runExclusive(sessionId, async () => {
            const s = await prisma_1.prisma.session.findUnique({ where: { sessionId } });
            if (!s) {
                return null;
            }
            if (seq > s.nextExpectedSeq) {
                const indexFields = extractEventIndexFields(event);
                const epochSec = (0, time_1.parseDhakaTimestampToEpochSec)(event.ts);
                await prisma_1.prisma.sessionEvent.upsert({
                    where: { sessionId_seq: { sessionId, seq } },
                    create: {
                        sessionId,
                        seq,
                        eventType: event.type,
                        eventTs: event.ts,
                        eventEpochSec: epochSec,
                        payloadJson: event,
                        payloadHash,
                        status: client_1.EventRecordStatus.BUFFERED,
                        amount: indexFields.amount,
                        accountId: indexFields.accountId,
                        customerId: indexFields.customerId,
                        counterpartyAccountId: indexFields.counterpartyAccountId,
                        cardId: indexFields.cardId,
                        deviceId: indexFields.deviceId,
                        beneficiaryAccountId: indexFields.beneficiaryAccountId,
                    },
                    update: {},
                });
                this.armGapTimer(sessionId, s.gapTimeoutMs);
                return { gapTimeoutMs: s.gapTimeoutMs, shouldWait: true };
            }
            if (seq === s.nextExpectedSeq) {
                const indexFields = extractEventIndexFields(event);
                const epochSec = (0, time_1.parseDhakaTimestampToEpochSec)(event.ts);
                await prisma_1.prisma.sessionEvent.upsert({
                    where: { sessionId_seq: { sessionId, seq } },
                    create: {
                        sessionId,
                        seq,
                        eventType: event.type,
                        eventTs: event.ts,
                        eventEpochSec: epochSec,
                        payloadJson: event,
                        payloadHash,
                        status: client_1.EventRecordStatus.BUFFERED,
                        amount: indexFields.amount,
                        accountId: indexFields.accountId,
                        customerId: indexFields.customerId,
                        counterpartyAccountId: indexFields.counterpartyAccountId,
                        cardId: indexFields.cardId,
                        deviceId: indexFields.deviceId,
                        beneficiaryAccountId: indexFields.beneficiaryAccountId,
                    },
                    update: {},
                });
            }
            return { gapTimeoutMs: s.gapTimeoutMs, shouldWait: false };
        });
        if (state === null) {
            return null;
        }
        if (state.shouldWait) {
            const sessionSnap = await prisma_1.prisma.session.findUnique({ where: { sessionId } });
            if (sessionSnap && seq > sessionSnap.nextExpectedSeq) {
                await (0, time_1.sleep)(state.gapTimeoutMs);
            }
        }
        return state.gapTimeoutMs;
    }
    armGapTimer(sessionId, gapTimeoutMs) {
        const existingTimer = this.gapTimers.get(sessionId);
        if (existingTimer) {
            clearTimeout(existingTimer);
        }
        const safeTimeout = Math.max(10, Math.min(gapTimeoutMs, 6500));
        const timer = setTimeout(() => {
            this.gapTimers.delete(sessionId);
            void lock_1.sessionLock.runExclusive(sessionId, async () => {
                const buffered = await prisma_1.prisma.sessionEvent.findFirst({
                    where: {
                        sessionId,
                        status: client_1.EventRecordStatus.BUFFERED,
                    },
                    orderBy: { seq: 'asc' },
                });
                if (!buffered) {
                    return;
                }
                const session = await prisma_1.prisma.session.findUnique({ where: { sessionId } });
                if (!session || buffered.seq <= session.nextExpectedSeq) {
                    return;
                }
                await this.advanceMissingGapLocked(sessionId, buffered.seq);
            });
        }, safeTimeout);
        if (typeof timer.unref === 'function') {
            timer.unref();
        }
        this.gapTimers.set(sessionId, timer);
    }
    async advanceMissingGapLocked(sessionId, targetSeq) {
        await prisma_1.prisma.$transaction(async (tx) => {
            const rows = await tx.$queryRaw `
        SELECT session_id, next_expected_seq
        FROM sessions
        WHERE session_id = ${sessionId}
        FOR UPDATE
      `;
            const s = rows[0];
            if (!s || targetSeq <= s.next_expected_seq) {
                return;
            }
            for (let missingSeq = s.next_expected_seq; missingSeq < targetSeq; missingSeq++) {
                const existingMissing = await tx.sessionEvent.findUnique({
                    where: { sessionId_seq: { sessionId, seq: missingSeq } },
                });
                if (existingMissing &&
                    existingMissing.status !== client_1.EventRecordStatus.SKIPPED) {
                    continue;
                }
                await tx.sessionEvent.upsert({
                    where: { sessionId_seq: { sessionId, seq: missingSeq } },
                    create: {
                        sessionId,
                        seq: missingSeq,
                        eventType: 'MISSING_SKIPPED',
                        eventTs: '1970-01-01T06:00:00+06:00',
                        eventEpochSec: BigInt(0),
                        payloadJson: {},
                        payloadHash: '',
                        status: client_1.EventRecordStatus.SKIPPED,
                        httpStatus: 409,
                        responseJson: { error: 'STALE_SEQ' },
                    },
                    update: {
                        status: client_1.EventRecordStatus.SKIPPED,
                        httpStatus: 409,
                        responseJson: { error: 'STALE_SEQ' },
                    },
                });
            }
            await tx.session.update({
                where: { sessionId },
                data: {
                    nextExpectedSeq: targetSeq,
                },
            });
        });
    }
    async drainReadyEventsLocked(sessionId, hooks) {
        while (true) {
            const session = await prisma_1.prisma.session.findUnique({ where: { sessionId } });
            if (!session) {
                break;
            }
            const nextSeq = session.nextExpectedSeq;
            const bufferedNext = await prisma_1.prisma.sessionEvent.findUnique({
                where: {
                    sessionId_seq: { sessionId, seq: nextSeq },
                },
            });
            if (!bufferedNext || bufferedNext.status !== client_1.EventRecordStatus.BUFFERED) {
                break;
            }
            const eventPayload = bufferedNext.payloadJson;
            await prisma_1.prisma.$transaction(async (tx) => {
                const lockedSessions = await tx.$queryRaw `
          SELECT
            session_id,
            status,
            night_start,
            night_end,
            hold_capacity_per_hour,
            gap_timeout_ms,
            next_expected_seq,
            highest_processed_seq,
            active_ruleset_id
          FROM sessions
          WHERE session_id = ${sessionId}
          FOR UPDATE
        `;
                const locked = lockedSessions[0];
                if (!locked || locked.next_expected_seq !== nextSeq) {
                    return;
                }
                const currentSessionView = {
                    sessionId: locked.session_id,
                    status: locked.status,
                    nightStart: locked.night_start,
                    nightEnd: locked.night_end,
                    holdCapacityPerHour: locked.hold_capacity_per_hour,
                    gapTimeoutMs: locked.gap_timeout_ms,
                    nextExpectedSeq: locked.next_expected_seq,
                    highestProcessedSeq: locked.highest_processed_seq,
                    activeRulesetId: locked.active_ruleset_id,
                };
                const result = await hooks.executeEvent(tx, currentSessionView, eventPayload, bufferedNext.payloadHash);
                const is422 = result.httpStatus === 422;
                await tx.sessionEvent.update({
                    where: { sessionId_seq: { sessionId, seq: nextSeq } },
                    data: {
                        status: is422 ? client_1.EventRecordStatus.FAILED_422 : client_1.EventRecordStatus.PROCESSED,
                        httpStatus: result.httpStatus,
                        responseJson: result.body,
                    },
                });
                await tx.session.update({
                    where: { sessionId },
                    data: {
                        nextExpectedSeq: nextSeq + 1,
                        highestProcessedSeq: Math.max(locked.highest_processed_seq, nextSeq),
                    },
                });
            });
        }
    }
}
exports.EventProcessor = EventProcessor;
exports.eventProcessor = new EventProcessor();
