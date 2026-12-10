import { Router, Request, Response, NextFunction } from 'express';
import { DecisionType, EventRecordStatus, Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { sessionLock } from '../utils/lock';
import { computePayloadHash } from '../utils/hash';
import { parseDhakaTimestampToEpochSec } from '../utils/time';
import {
  DecideValidationError,
  validateSessionAndAccounts,
} from '../validators/decide.validator';
import { validateDecideRequest } from '../middleware/validate.middleware';
import {
  DecideHttpResult,
  EventEnvelopeInput,
  eventProcessor,
  extractEventIndexFields,
} from '../modules/events/event.processor';
import {
  SessionConfigInput,
  sessionService,
} from '../modules/session/session.service';
import {
  RuleCompilationError,
  ruleCompiler,
} from '../modules/rules/compiler/rule.compiler';
import { CompiledRuleset } from '../modules/rules/types';
import { accountService } from '../modules/accounts/account.service';

const decideRouter = Router();

type PrecompiledResult =
  | { ok: true; compiled: CompiledRuleset }
  | { ok: false; error: RuleCompilationError };

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

async function loadCompiledRulesetForSession(
  tx: Prisma.TransactionClient,
  sessionId: string
): Promise<CompiledRuleset | null> {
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

  return rs.compiledRulesJson as unknown as CompiledRuleset;
}

async function precompileRulesetSafely(rawRules: unknown): Promise<PrecompiledResult> {
  try {
    const compiled = await ruleCompiler.compileRuleset(rawRules);
    return { ok: true, compiled };
  } catch (compileErr) {
    if (compileErr instanceof RuleCompilationError) {
      return { ok: false, error: compileErr };
    }
    throw compileErr;
  }
}

decideRouter.post(
  '/decide',
  validateDecideRequest,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const event = req.body as EventEnvelopeInput;
      const sessionId = event.session_id;
      const seq = event.seq;
      const payloadHash = computePayloadHash(event);

      const preCheck = await sessionLock.runExclusive(sessionId, async () => {
        const existing = await prisma.sessionEvent.findUnique({
          where: { sessionId_seq: { sessionId, seq } },
        });

        if (
          existing &&
          (existing.status === EventRecordStatus.PROCESSED ||
            existing.status === EventRecordStatus.FAILED_422)
        ) {
          if (existing.payloadHash !== payloadHash) {
            return {
              kind: 'ERROR' as const,
              result: { httpStatus: 409, body: { error: 'PAYLOAD_MISMATCH' } },
            };
          }
          return {
            kind: 'REPLAY' as const,
            result: {
              httpStatus: existing.httpStatus ?? 200,
              body: (existing.responseJson as Record<string, unknown>) ?? {},
            },
          };
        }

        if (existing && existing.status === EventRecordStatus.SKIPPED) {
          return {
            kind: 'ERROR' as const,
            result: { httpStatus: 409, body: { error: 'STALE_SEQ' } },
          };
        }

        if (event.type === 'SESSION_START') {
          return { kind: 'OK' as const };
        }

        try {
          await prisma.$transaction(
            async (tx) => {
              await validateSessionAndAccounts(tx, event as unknown as Record<string, unknown>);
            },
            { timeout: 20000 }
          );
          return { kind: 'OK' as const };
        } catch (err) {
          if (err instanceof DecideValidationError) {
            return {
              kind: 'ERROR' as const,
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

      let precompiledRuleset: PrecompiledResult | null = null;
      if (event.type === 'SESSION_START') {
        const cfg = event.config as unknown as SessionConfigInput;
        precompiledRuleset = await precompileRulesetSafely(cfg?.rules);
      } else if (event.type === 'RULES_UPDATE') {
        precompiledRuleset = await precompileRulesetSafely(event.rules);
      }

      const result: DecideHttpResult = await eventProcessor.handleEvent(event, {
        executeEvent: async (tx, sessionRow, currentEvent, currentHash) => {
          const eventType = currentEvent.type;
          const indexFields = extractEventIndexFields(
            currentEvent as unknown as Record<string, unknown>
          );
          const epochSec = parseDhakaTimestampToEpochSec(currentEvent.ts);

          if (eventType === 'SESSION_START') {
            const cfg = currentEvent.config as unknown as SessionConfigInput;
            await sessionService.createSession(tx, sessionRow.sessionId, cfg);
          }

          await tx.sessionEvent.upsert({
            where: { sessionId_seq: { sessionId: sessionRow.sessionId, seq: currentEvent.seq } },
            create: {
              sessionId: sessionRow.sessionId,
              seq: currentEvent.seq,
              eventType,
              eventTs: currentEvent.ts,
              eventEpochSec: epochSec,
              payloadJson: currentEvent as Prisma.InputJsonValue,
              payloadHash: currentHash,
              status: EventRecordStatus.BUFFERED,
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
              payloadJson: currentEvent as Prisma.InputJsonValue,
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
            const cfg = currentEvent.config as unknown as SessionConfigInput;

            try {
              const compiled =
                currentEvent.seq === seq && precompiledRuleset
                  ? precompiledRuleset.ok
                    ? precompiledRuleset.compiled
                    : (() => {
                        throw precompiledRuleset.error;
                      })()
                  : await ruleCompiler.compileRuleset(cfg.rules);

              const createdRuleset = await tx.ruleset.create({
                data: {
                  sessionId: sessionRow.sessionId,
                  version: compiled.version,
                  rawRulesJson: cfg.rules as Prisma.InputJsonValue,
                  compiledRulesJson: compiled as unknown as Prisma.InputJsonValue,
                  defaultDecision: compiled.default.decision,
                  defaultReason: compiled.default.reason,
                  isCompiled: true,
                  createdAtSeq: currentEvent.seq,
                },
              });
              await sessionService.setActiveRuleset(tx, sessionRow.sessionId, createdRuleset.id);
            } catch (compileErr) {
              if (compileErr instanceof RuleCompilationError) {
                const rawObj = isPlainObject(cfg.rules) ? cfg.rules : {};
                const defObj = isPlainObject(rawObj.default) ? rawObj.default : {};
                const fallbackDefaultDecision =
                  typeof defObj.decision === 'string' ? defObj.decision : 'APPROVE';
                const fallbackDefaultReason =
                  typeof defObj.reason === 'string' ? defObj.reason : 'NONE';
                const fallbackVersion =
                  typeof rawObj.version === 'string' ? rawObj.version : 'UNCOMPILED';

                await tx.ruleset.create({
                  data: {
                    sessionId: sessionRow.sessionId,
                    version: fallbackVersion,
                    rawRulesJson: cfg.rules as Prisma.InputJsonValue,
                    compiledRulesJson: Prisma.JsonNull,
                    defaultDecision: fallbackDefaultDecision,
                    defaultReason: fallbackDefaultReason,
                    isCompiled: false,
                    createdAtSeq: currentEvent.seq,
                  },
                });

                await tx.sessionEvent.update({
                  where: { sessionId_seq: { sessionId: sessionRow.sessionId, seq: currentEvent.seq } },
                  data: {
                    decision: DecisionType.ACK,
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
                decision: DecisionType.ACK,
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
              const compiled =
                currentEvent.seq === seq && precompiledRuleset
                  ? precompiledRuleset.ok
                    ? precompiledRuleset.compiled
                    : (() => {
                        throw precompiledRuleset.error;
                      })()
                  : await ruleCompiler.compileRuleset(rawRules);

              const createdRuleset = await tx.ruleset.create({
                data: {
                  sessionId: sessionRow.sessionId,
                  version: compiled.version,
                  rawRulesJson: rawRules as Prisma.InputJsonValue,
                  compiledRulesJson: compiled as unknown as Prisma.InputJsonValue,
                  defaultDecision: compiled.default.decision,
                  defaultReason: compiled.default.reason,
                  isCompiled: true,
                  createdAtSeq: currentEvent.seq,
                },
              });
              await sessionService.setActiveRuleset(tx, sessionRow.sessionId, createdRuleset.id);
            } catch (compileErr) {
              if (compileErr instanceof RuleCompilationError) {
                await tx.sessionEvent.update({
                  where: { sessionId_seq: { sessionId: sessionRow.sessionId, seq: currentEvent.seq } },
                  data: {
                    decision: DecisionType.ACK,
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
                decision: DecisionType.ACK,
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
            await sessionService.endSession(tx, sessionRow.sessionId);

            await tx.sessionEvent.update({
              where: { sessionId_seq: { sessionId: sessionRow.sessionId, seq: currentEvent.seq } },
              data: {
                decision: DecisionType.ACK,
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
          const pipelineOut = await accountService.executeEventInTransaction(
            tx,
            {
              sessionId: sessionRow.sessionId,
              holdCapacityPerHour: sessionRow.holdCapacityPerHour,
              activeRuleset,
            },
            currentEvent
          );

          await tx.sessionEvent.update({
            where: { sessionId_seq: { sessionId: sessionRow.sessionId, seq: currentEvent.seq } },
            data: {
              decision: pipelineOut.meta.decision,
              reasonCodesJson: pipelineOut.meta.reasonCodes as Prisma.InputJsonValue,
              matchedRulesJson: pipelineOut.meta.matchedRules as Prisma.InputJsonValue,
              amount: pipelineOut.meta.amount,
              accountId: pipelineOut.meta.accountId,
            },
          });

          return pipelineOut.httpResult;
        },
      });

      res.status(result.httpStatus).json(result.body);
    } catch (err) {
      if (err instanceof DecideValidationError) {
        next(err);
        return;
      }
      next(err);
    }
  }
);

export { decideRouter };