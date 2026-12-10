import { Prisma, SessionStatus } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { getDhakaHourKey } from '../../utils/time';

export interface SessionAccountInput {
  account_id: string;
  customer_id: string;
  balance: number;
}

export interface SessionConfigInput {
  night_start: string;
  night_end: string;
  hold_capacity_per_hour: number;
  gap_timeout_ms: number;
  accounts: SessionAccountInput[];
  rules: unknown;
}

export class SessionService {
  async createSession(
    tx: Prisma.TransactionClient,
    sessionId: string,
    config: SessionConfigInput
  ): Promise<void> {
    await tx.session.create({
      data: {
        sessionId,
        status: SessionStatus.ACTIVE,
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

  async endSession(tx: Prisma.TransactionClient, sessionId: string): Promise<void> {
    await tx.session.update({
      where: { sessionId },
      data: {
        status: SessionStatus.ENDED,
      },
    });
  }

  async setActiveRuleset(
    tx: Prisma.TransactionClient,
    sessionId: string,
    rulesetId: string
  ): Promise<void> {
    await tx.session.update({
      where: { sessionId },
      data: {
        activeRulesetId: rulesetId,
      },
    });
  }

  async consumeHoldCapacityIfAvailable(
    tx: Prisma.TransactionClient,
    sessionId: string,
    capacityPerHour: number,
    eventTs: string
  ): Promise<boolean> {
    if (capacityPerHour <= 0) {
      return false;
    }

    const hourKey = getDhakaHourKey(eventTs);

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

    const rows = await tx.$queryRaw<Array<{ id: string; holds_used: number }>>`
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

  async getSessionOrNull(sessionId: string) {
    return prisma.session.findUnique({
      where: { sessionId },
    });
  }
}

export const sessionService = new SessionService();