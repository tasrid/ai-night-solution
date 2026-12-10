import { DecisionType, Prisma } from '@prisma/client';
import {
  FactValue,
  FeatureCalculator,
  isMoneyEvent,
  isMoneyInEvent,
  isMoneyOutEvent,
} from '../features/feature.calculator';
import {
  CompiledRuleset,
  FraudReasonCode,
  RuleDecision,
} from '../rules/types';
import { ruleEvaluator } from '../rules/evaluator/rule.evaluator';
import { sessionService } from '../session/session.service';
import { analystService } from '../analysts/analyst.service';
import { DecideHttpResult, EventEnvelopeInput } from '../events/event.processor';

export interface PipelineSessionContext {
  sessionId: string;
  holdCapacityPerHour: number;
  activeRuleset: CompiledRuleset | null;
}

function toJsonSafeBalance(val: bigint): number | string {
  const num = Number(val);
  return Number.isSafeInteger(num) ? num : val.toString();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface ExecutionMetadata {
  decision: DecisionType;
  reasonCodes: string[];
  matchedRules: string[];
  amount: bigint | null;
  accountId: string | null;
}

export interface ExecutePipelineResult {
  httpResult: DecideHttpResult;
  meta: ExecutionMetadata;
}

export class AccountService {
  async executeEventInTransaction(
    tx: Prisma.TransactionClient,
    sessionCtx: PipelineSessionContext,
    event: EventEnvelopeInput
  ): Promise<ExecutePipelineResult> {
    const eventType = event.type;
    const rawEventObj = event as unknown as Record<string, unknown>;

    if (eventType === 'ANALYST_VERDICT') {
      await analystService.processVerdict(tx, sessionCtx.sessionId, event.seq, rawEventObj);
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
          decision: DecisionType.ACK,
          reasonCodes: ['NONE'],
          matchedRules: [],
          amount: null,
          accountId: null,
        },
      };
    }

    if (!isMoneyEvent(eventType)) {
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
          decision: DecisionType.ACK,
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
    const accRows = await tx.$queryRaw<
      Array<{
        id: string;
        account_id: string;
        customer_id: string;
        opening_balance: bigint;
        available_balance: bigint;
        reserved_hold_balance: bigint;
        is_frozen: boolean;
      }>
    >`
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
          decision: DecisionType.DECLINE,
          reasonCodes: ['NONE'],
          matchedRules: [],
          amount: amountBig,
          accountId,
        },
      };
    }

    // Step 1: Money coming in -> credit immediately (even if frozen), APPROVE with ["NONE"], no rules
    if (isMoneyInEvent(eventType)) {
      const updatedAvail = accountRow.available_balance + amountBig;
      await tx.account.update({
        where: { id: accountRow.id },
        data: { availableBalance: updatedAvail },
      });

      const body: Record<string, unknown> = {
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
          decision: DecisionType.APPROVE,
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
      const body: Record<string, unknown> = {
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
          decision: DecisionType.DECLINE,
          reasonCodes: ['ACCOUNT_FROZEN'],
          matchedRules: [],
          amount: amountBig,
          accountId,
        },
      };
    }

    // Step 3: Funds check
    if (accountRow.available_balance < amountBig) {
      const body: Record<string, unknown> = {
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
          decision: DecisionType.DECLINE,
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
    const confirmedFraudPayees = new Set<string>(fraudRows.map((r) => r.counterpartyAccountId));

    const featureCalculator = new FeatureCalculator();
    const computedFacts: Record<string, FactValue> = await featureCalculator.computeFacts(
      {
        tx,
        sessionId: sessionCtx.sessionId,
        currentSeq: event.seq,
        currentEvent: rawEventObj,
        accountBalanceBeforeEvent: accountRow.available_balance,
        confirmedFraudPayees,
      },
      requestedFacts
    );

    let finalDecision: RuleDecision;
    let reasonCodes: string[];
    let matchedRules: string[];
    let shouldFreezeAccount = false;
    let factsPayload: Record<string, FactValue> = {};
    let explanation: string;

    if (!activeRuleset) {
      finalDecision = 'APPROVE';
      reasonCodes = ['NONE'];
      matchedRules = [];
      factsPayload = {};
      explanation = `APPROVE by default (no compiled ruleset active).`;
    } else {
      const evalOut = ruleEvaluator.evaluate(activeRuleset, computedFacts);
      finalDecision = evalOut.decision;
      reasonCodes = [...evalOut.reasonCodes];
      matchedRules = evalOut.matchedRules;
      shouldFreezeAccount = evalOut.freeze;
      factsPayload = evalOut.facts;
      explanation = evalOut.explanation;
    }

    // Step 5: Hold capacity
    if (finalDecision === 'HOLD') {
      const hasCapacity = await sessionService.consumeHoldCapacityIfAvailable(
        tx,
        sessionCtx.sessionId,
        sessionCtx.holdCapacityPerHour,
        event.ts
      );
      if (!hasCapacity) {
        finalDecision = 'APPROVE';
        reasonCodes = ['HOLD_CAPACITY_EXCEEDED'];
        explanation = `${explanation} Hold capacity exceeded for Dhaka hour; converted to APPROVE (HOLD_CAPACITY_EXCEEDED).`;
      }
    }

    // Step 6: Freeze (only when final decision is DECLINE and any matched DECLINE rule has freeze: true)
    const actions: Array<{ type: 'FREEZE'; account_id: string }> = [];
    if (finalDecision === 'DECLINE' && shouldFreezeAccount) {
      shouldFreezeAccount = true;
      actions.push({ type: 'FREEZE', account_id: accountId });
    } else {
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
          const destRows = await tx.$queryRaw<
            Array<{ id: string; available_balance: bigint }>
          >`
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
    } else if (finalDecision === 'HOLD') {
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

    const responseBody: Record<string, unknown> = {
      decision: finalDecision,
      reason_codes: reasonCodes.length > 0 ? reasonCodes : (['NONE'] as FraudReasonCode[]),
      matched_rules: matchedRules,
      actions,
      balance_after: toJsonSafeBalance(nextAvailable),
      facts: factsPayload,
      explanation,
    };

    const prismaDecision =
      finalDecision === 'APPROVE'
        ? DecisionType.APPROVE
        : finalDecision === 'HOLD'
        ? DecisionType.HOLD
        : DecisionType.DECLINE;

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

export const accountService = new AccountService();