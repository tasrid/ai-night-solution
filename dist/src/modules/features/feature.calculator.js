"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FeatureCalculator = exports.MONEY_IN_EVENT_TYPES = exports.MONEY_OUT_EVENT_TYPES = void 0;
exports.isMoneyOutEvent = isMoneyOutEvent;
exports.isMoneyInEvent = isMoneyInEvent;
exports.isMoneyEvent = isMoneyEvent;
exports.getDottedPathValue = getDottedPathValue;
const client_1 = require("@prisma/client");
const time_1 = require("../../utils/time");
const types_1 = require("../rules/types");
exports.MONEY_OUT_EVENT_TYPES = new Set([
    'TRANSFER',
    'MFS_CASHOUT',
    'CARD_TXN',
    'BILL_PAY',
]);
exports.MONEY_IN_EVENT_TYPES = new Set([
    'SALARY_CREDIT',
    'REMITTANCE_IN',
]);
function isMoneyOutEvent(eventType) {
    return exports.MONEY_OUT_EVENT_TYPES.has(eventType);
}
function isMoneyInEvent(eventType) {
    return exports.MONEY_IN_EVENT_TYPES.has(eventType);
}
function isMoneyEvent(eventType) {
    return isMoneyOutEvent(eventType) || isMoneyInEvent(eventType);
}
function isPlainObject(val) {
    return typeof val === 'object' && val !== null && !Array.isArray(val);
}
function getDottedPathValue(obj, path) {
    if (!path || path.includes('[')) {
        return null;
    }
    const parts = path.split('.');
    let current = obj;
    for (const part of parts) {
        if (!isPlainObject(current) || !(part in current)) {
            return null;
        }
        current = current[part];
    }
    if (current === undefined || current === null) {
        return null;
    }
    if (typeof current === 'string' || typeof current === 'number' || typeof current === 'boolean') {
        return current;
    }
    if (typeof current === 'bigint') {
        const asNum = Number(current);
        return Number.isSafeInteger(asNum) ? asNum : current.toString();
    }
    return null;
}
function toSafeNumberOrBigInt(val) {
    if (typeof val === 'number' && Number.isFinite(val) && Number.isInteger(val)) {
        return val;
    }
    if (typeof val === 'bigint') {
        return val;
    }
    return null;
}
function sumValues(items) {
    let hasBigInt = false;
    let bigSum = BigInt(0);
    let numSum = 0;
    for (const item of items) {
        if (typeof item === 'bigint' || !Number.isSafeInteger(item)) {
            hasBigInt = true;
        }
    }
    if (hasBigInt) {
        for (const item of items) {
            bigSum += typeof item === 'bigint' ? item : BigInt(Math.trunc(item));
        }
        return bigSum;
    }
    for (const item of items) {
        numSum += item;
    }
    return numSum;
}
function maxValues(items) {
    if (items.length === 0) {
        return null;
    }
    let best = items[0];
    for (let i = 1; i < items.length; i++) {
        const candidate = items[i];
        const bBig = typeof best === 'bigint' ? best : BigInt(Math.trunc(best));
        const cBig = typeof candidate === 'bigint' ? candidate : BigInt(Math.trunc(candidate));
        if (cBig > bBig) {
            best = candidate;
        }
    }
    return best;
}
function typedDistinctCount(items) {
    const seen = new Set();
    for (const item of items) {
        if (item === null || item === undefined) {
            continue;
        }
        const key = `${typeof item}:${String(item)}`;
        seen.add(key);
    }
    return seen.size;
}
function normalizeFactOutput(val) {
    if (val === null || val === undefined) {
        return null;
    }
    if (typeof val === 'bigint') {
        const num = Number(val);
        return Number.isSafeInteger(num) ? num : val.toString();
    }
    return val;
}
class FeatureCalculator {
    historyCache = null;
    async loadHistory(tx, sessionId, beforeSeq) {
        if (this.historyCache !== null) {
            return this.historyCache;
        }
        const rows = await tx.sessionEvent.findMany({
            where: {
                sessionId,
                status: client_1.EventRecordStatus.PROCESSED,
                seq: { lt: beforeSeq },
            },
            orderBy: { seq: 'asc' },
            select: {
                seq: true,
                eventType: true,
                eventTs: true,
                eventEpochSec: true,
                payloadJson: true,
            },
        });
        this.historyCache = rows.map((r) => ({
            seq: r.seq,
            eventType: r.eventType,
            eventTs: r.eventTs,
            eventEpochSec: r.eventEpochSec,
            payload: isPlainObject(r.payloadJson) ? r.payloadJson : {},
        }));
        return this.historyCache;
    }
    async computeFacts(ctx, requestedKeywords) {
        const result = {};
        const eventType = typeof ctx.currentEvent.type === 'string' ? ctx.currentEvent.type : '';
        const currentTs = typeof ctx.currentEvent.ts === 'string' ? ctx.currentEvent.ts : '';
        const currentEpochSec = currentTs ? (0, time_1.parseDhakaTimestampToEpochSec)(currentTs) : BigInt(0);
        const needsHistory = requestedKeywords.some((k) => k.startsWith('f.') || k === 'counterparty.mins_since_beneficiary_add');
        const history = needsHistory
            ? await this.loadHistory(ctx.tx, ctx.sessionId, ctx.currentSeq)
            : [];
        for (const kw of requestedKeywords) {
            result[kw] = this.resolveSingleKeyword(kw, ctx, eventType, currentTs, currentEpochSec, history);
        }
        return result;
    }
    resolveSingleKeyword(kw, ctx, eventType, currentTs, currentEpochSec, history) {
        // 1. event.<path>
        if (kw.startsWith('event.')) {
            const subPath = kw.slice('event.'.length);
            return getDottedPathValue(ctx.currentEvent, subPath);
        }
        // 2. Built-in facts
        switch (kw) {
            case 'account.balance': {
                if (!isMoneyOutEvent(eventType) || ctx.accountBalanceBeforeEvent === null) {
                    return null;
                }
                return normalizeFactOutput(ctx.accountBalanceBeforeEvent);
            }
            case 'txn.hour': {
                if (!isMoneyOutEvent(eventType) || !currentTs) {
                    return null;
                }
                return (0, time_1.getDhakaHour)(currentTs);
            }
            case 'txn.geo_is_home': {
                if (!isMoneyOutEvent(eventType)) {
                    return null;
                }
                const geo = getDottedPathValue(ctx.currentEvent, 'geo');
                const homeGeo = getDottedPathValue(ctx.currentEvent, 'customer.home_geo');
                if (typeof geo !== 'string' || typeof homeGeo !== 'string') {
                    return null;
                }
                return geo === homeGeo;
            }
            case 'txn.amount_pct_of_monthly_avg': {
                if (!isMoneyOutEvent(eventType)) {
                    return null;
                }
                const amountVal = getDottedPathValue(ctx.currentEvent, 'amount');
                const avgMonthlyOutVal = getDottedPathValue(ctx.currentEvent, 'customer.avg_monthly_out');
                if (typeof amountVal !== 'number' || typeof avgMonthlyOutVal !== 'number') {
                    return null;
                }
                const denom = Math.max(1, avgMonthlyOutVal);
                return Math.floor((amountVal * 100) / denom);
            }
            case 'counterparty.is_new': {
                if (eventType !== 'TRANSFER') {
                    return null;
                }
                const firstSeen = getDottedPathValue(ctx.currentEvent, 'counterparty.first_seen');
                return firstSeen === null;
            }
            case 'counterparty.first_seen_days': {
                if (eventType !== 'TRANSFER' || !currentTs) {
                    return null;
                }
                const firstSeen = getDottedPathValue(ctx.currentEvent, 'counterparty.first_seen');
                if (firstSeen === null) {
                    return null;
                }
                const firstSeenDay = (0, time_1.parseDateOnlyToDhakaDayNumber)(firstSeen);
                if (firstSeenDay === null) {
                    return null;
                }
                const eventDay = (0, time_1.getDhakaCalendarDayNumber)(currentTs);
                return eventDay - firstSeenDay;
            }
            case 'counterparty.confirmed_fraud': {
                if (eventType !== 'TRANSFER') {
                    return null;
                }
                const cpAccount = getDottedPathValue(ctx.currentEvent, 'counterparty.account_id');
                if (typeof cpAccount !== 'string') {
                    return false;
                }
                return ctx.confirmedFraudPayees.has(cpAccount);
            }
            case 'counterparty.mins_since_beneficiary_add': {
                if (eventType !== 'TRANSFER' || !currentTs) {
                    return null;
                }
                const custId = getDottedPathValue(ctx.currentEvent, 'customer.id');
                const cpAccount = getDottedPathValue(ctx.currentEvent, 'counterparty.account_id');
                if (typeof custId !== 'string' || typeof cpAccount !== 'string') {
                    return null;
                }
                let latestBenTs = null;
                for (const h of history) {
                    if (h.eventType !== 'BENEFICIARY_ADD')
                        continue;
                    const hCustId = getDottedPathValue(h.payload, 'customer.id');
                    const hBenAccount = getDottedPathValue(h.payload, 'beneficiary.account_id');
                    if (hCustId === custId && hBenAccount === cpAccount) {
                        latestBenTs = h.eventTs;
                    }
                }
                if (!latestBenTs) {
                    return null;
                }
                return (0, time_1.wholeMinutesBetween)(latestBenTs, currentTs);
            }
            default:
                break;
        }
        // 3. Features (f.*)
        if (!types_1.OFFICIAL_FEATURE_KEYWORDS.includes(kw)) {
            return null;
        }
        return this.computeFeatureKeyword(kw, ctx, eventType, currentTs, currentEpochSec, history);
    }
    inWindow(entryEpochSec, currentEpochSec, windowMinutes) {
        const windowSec = BigInt(windowMinutes * 60);
        const lowerBound = currentEpochSec - windowSec;
        return entryEpochSec >= lowerBound && entryEpochSec <= currentEpochSec;
    }
    latestEarlierEntry(history, predicate) {
        for (let i = history.length - 1; i >= 0; i--) {
            if (predicate(history[i])) {
                return history[i];
            }
        }
        return null;
    }
    computeFeatureKeyword(kw, ctx, eventType, currentTs, currentEpochSec, history) {
        const curAccountId = getDottedPathValue(ctx.currentEvent, 'account_id');
        const curCustomerId = getDottedPathValue(ctx.currentEvent, 'customer.id');
        const curCardId = getDottedPathValue(ctx.currentEvent, 'card_id');
        const curDeviceId = getDottedPathValue(ctx.currentEvent, 'device_id');
        const curCpAccountId = getDottedPathValue(ctx.currentEvent, 'counterparty.account_id');
        const currentAsEntry = {
            seq: ctx.currentSeq,
            eventType,
            eventTs: currentTs,
            eventEpochSec: currentEpochSec,
            payload: ctx.currentEvent,
        };
        // f.agents_90m (includes current event if MFS_CASHOUT with matching account_id)
        if (kw === 'f.agents_90m') {
            if (typeof curAccountId !== 'string')
                return null;
            const candidates = history.filter((h) => h.eventType === 'MFS_CASHOUT' &&
                getDottedPathValue(h.payload, 'account_id') === curAccountId &&
                this.inWindow(h.eventEpochSec, currentEpochSec, 90));
            if (eventType === 'MFS_CASHOUT') {
                candidates.push(currentAsEntry);
            }
            const agentIds = candidates.map((c) => getDottedPathValue(c.payload, 'agent_id'));
            return typedDistinctCount(agentIds);
        }
        // f.bills_20m
        if (kw === 'f.bills_20m') {
            if (typeof curAccountId !== 'string')
                return null;
            return history.filter((h) => h.eventType === 'BILL_PAY' &&
                getDottedPathValue(h.payload, 'account_id') === curAccountId &&
                this.inWindow(h.eventEpochSec, currentEpochSec, 20)).length;
        }
        // Card count features by card_id (current event excluded)
        const cardCountWindows = {
            'f.card_30m': 30,
            'f.card_cnt_5m': 5,
            'f.card_count_10m': 10,
            'f.card_txn_15m': 15,
        };
        if (kw in cardCountWindows) {
            if (typeof curCardId !== 'string')
                return null;
            const win = cardCountWindows[kw];
            return history.filter((h) => h.eventType === 'CARD_TXN' &&
                getDottedPathValue(h.payload, 'card_id') === curCardId &&
                this.inWindow(h.eventEpochSec, currentEpochSec, win)).length;
        }
        // f.card_max_120m (includes current event if CARD_TXN with matching card_id)
        if (kw === 'f.card_max_120m') {
            if (typeof curCardId !== 'string')
                return null;
            const candidates = history.filter((h) => h.eventType === 'CARD_TXN' &&
                getDottedPathValue(h.payload, 'card_id') === curCardId &&
                this.inWindow(h.eventEpochSec, currentEpochSec, 120));
            if (eventType === 'CARD_TXN') {
                candidates.push(currentAsEntry);
            }
            const amounts = [];
            for (const c of candidates) {
                const amt = toSafeNumberOrBigInt(getDottedPathValue(c.payload, 'amount'));
                if (amt !== null)
                    amounts.push(amt);
            }
            return normalizeFactOutput(maxValues(amounts));
        }
        // f.card_max_30m (excludes current event)
        if (kw === 'f.card_max_30m') {
            if (typeof curCardId !== 'string')
                return null;
            const amounts = [];
            for (const h of history) {
                if (h.eventType === 'CARD_TXN' &&
                    getDottedPathValue(h.payload, 'card_id') === curCardId &&
                    this.inWindow(h.eventEpochSec, currentEpochSec, 30)) {
                    const amt = toSafeNumberOrBigInt(getDottedPathValue(h.payload, 'amount'));
                    if (amt !== null)
                        amounts.push(amt);
                }
            }
            return normalizeFactOutput(maxValues(amounts));
        }
        // f.cash_count_60m (customer.id, MFS_CASHOUT, 60m, excludes current)
        if (kw === 'f.cash_count_60m') {
            if (typeof curCustomerId !== 'string')
                return null;
            return history.filter((h) => h.eventType === 'MFS_CASHOUT' &&
                getDottedPathValue(h.payload, 'customer.id') === curCustomerId &&
                this.inWindow(h.eventEpochSec, currentEpochSec, 60)).length;
        }
        // f.cash_max_45m (account_id, MFS_CASHOUT, 45m, excludes current)
        if (kw === 'f.cash_max_45m') {
            if (typeof curAccountId !== 'string')
                return null;
            const amounts = [];
            for (const h of history) {
                if (h.eventType === 'MFS_CASHOUT' &&
                    getDottedPathValue(h.payload, 'account_id') === curAccountId &&
                    this.inWindow(h.eventEpochSec, currentEpochSec, 45)) {
                    const amt = toSafeNumberOrBigInt(getDottedPathValue(h.payload, 'amount'));
                    if (amt !== null)
                        amounts.push(amt);
                }
            }
            return normalizeFactOutput(maxValues(amounts));
        }
        // f.cashouts_10m (account_id, MFS_CASHOUT, 10m, excludes current)
        if (kw === 'f.cashouts_10m') {
            if (typeof curAccountId !== 'string')
                return null;
            return history.filter((h) => h.eventType === 'MFS_CASHOUT' &&
                getDottedPathValue(h.payload, 'account_id') === curAccountId &&
                this.inWindow(h.eventEpochSec, currentEpochSec, 10)).length;
        }
        // f.cp_senders_30m (counterparty.account_id, TRANSFER, 30m, includes current if TRANSFER)
        if (kw === 'f.cp_senders_30m') {
            if (typeof curCpAccountId !== 'string')
                return null;
            const candidates = history.filter((h) => h.eventType === 'TRANSFER' &&
                getDottedPathValue(h.payload, 'counterparty.account_id') === curCpAccountId &&
                this.inWindow(h.eventEpochSec, currentEpochSec, 30));
            if (eventType === 'TRANSFER') {
                candidates.push(currentAsEntry);
            }
            return typedDistinctCount(candidates.map((c) => getDottedPathValue(c.payload, 'account_id')));
        }
        // f.cust_amt_60m (customer.id, TRANSFER or LOGIN with amount, 60m, excludes current)
        if (kw === 'f.cust_amt_60m') {
            if (typeof curCustomerId !== 'string')
                return null;
            const amounts = [];
            for (const h of history) {
                if ((h.eventType === 'TRANSFER' || h.eventType === 'LOGIN') &&
                    getDottedPathValue(h.payload, 'customer.id') === curCustomerId &&
                    this.inWindow(h.eventEpochSec, currentEpochSec, 60)) {
                    const amt = toSafeNumberOrBigInt(getDottedPathValue(h.payload, 'amount'));
                    if (amt !== null)
                        amounts.push(amt);
                }
            }
            return normalizeFactOutput(sumValues(amounts));
        }
        // f.dev_big_60m (device_id, TRANSFER or MFS_CASHOUT with amount >= 10000, 60m, excludes current)
        if (kw === 'f.dev_big_60m') {
            if (typeof curDeviceId !== 'string')
                return null;
            return history.filter((h) => {
                if ((h.eventType !== 'TRANSFER' && h.eventType !== 'MFS_CASHOUT') ||
                    getDottedPathValue(h.payload, 'device_id') !== curDeviceId ||
                    !this.inWindow(h.eventEpochSec, currentEpochSec, 60)) {
                    return false;
                }
                const amt = toSafeNumberOrBigInt(getDottedPathValue(h.payload, 'amount'));
                if (amt === null)
                    return false;
                return (typeof amt === 'bigint' ? amt : BigInt(amt)) >= BigInt(10000);
            }).length;
        }
        // f.dev_fail_30m (device_id, LOGIN with success === false, 30m, excludes current)
        if (kw === 'f.dev_fail_30m') {
            if (typeof curDeviceId !== 'string')
                return null;
            return history.filter((h) => h.eventType === 'LOGIN' &&
                getDottedPathValue(h.payload, 'device_id') === curDeviceId &&
                getDottedPathValue(h.payload, 'success') === false &&
                this.inWindow(h.eventEpochSec, currentEpochSec, 30)).length;
        }
        // f.dev_people_60m (device_id, LOGIN or TRANSFER, distinct customer.id, 60m, excludes current)
        if (kw === 'f.dev_people_60m') {
            if (typeof curDeviceId !== 'string')
                return null;
            const matching = history.filter((h) => (h.eventType === 'LOGIN' || h.eventType === 'TRANSFER') &&
                getDottedPathValue(h.payload, 'device_id') === curDeviceId &&
                this.inWindow(h.eventEpochSec, currentEpochSec, 60));
            return typedDistinctCount(matching.map((h) => getDottedPathValue(h.payload, 'customer.id')));
        }
        // f.devices_60m (customer.id, LOGIN, distinct device_id, 60m, excludes current)
        if (kw === 'f.devices_60m') {
            if (typeof curCustomerId !== 'string')
                return null;
            const matching = history.filter((h) => h.eventType === 'LOGIN' &&
                getDottedPathValue(h.payload, 'customer.id') === curCustomerId &&
                this.inWindow(h.eventEpochSec, currentEpochSec, 60));
            return typedDistinctCount(matching.map((h) => getDottedPathValue(h.payload, 'device_id')));
        }
        // Failed logins by customer.id (success === false, excludes current)
        const failedLoginWindows = {
            'f.failed_25m': 25,
            'f.failed_logins_20m': 20,
            'f.failed_logins_30m': 30,
            'f.failed_logins_45m': 45,
            'f.failed_logins_60m': 60,
        };
        if (kw in failedLoginWindows) {
            if (typeof curCustomerId !== 'string')
                return null;
            const win = failedLoginWindows[kw];
            return history.filter((h) => h.eventType === 'LOGIN' &&
                getDottedPathValue(h.payload, 'customer.id') === curCustomerId &&
                getDottedPathValue(h.payload, 'success') === false &&
                this.inWindow(h.eventEpochSec, currentEpochSec, win)).length;
        }
        // f.last_memo (latest earlier TRANSFER for same account_id)
        if (kw === 'f.last_memo') {
            if (typeof curAccountId !== 'string')
                return null;
            const latest = this.latestEarlierEntry(history, (h) => h.eventType === 'TRANSFER' && getDottedPathValue(h.payload, 'account_id') === curAccountId);
            if (!latest)
                return null;
            return getDottedPathValue(latest.payload, 'memo');
        }
        // f.last_out_memo (latest earlier TRANSFER or MFS_CASHOUT for same account_id)
        if (kw === 'f.last_out_memo') {
            if (typeof curAccountId !== 'string')
                return null;
            const latest = this.latestEarlierEntry(history, (h) => (h.eventType === 'TRANSFER' || h.eventType === 'MFS_CASHOUT') &&
                getDottedPathValue(h.payload, 'account_id') === curAccountId);
            if (!latest)
                return null;
            return getDottedPathValue(latest.payload, 'memo');
        }
        // f.last_reset_method (latest earlier PASSWORD_RESET for same customer.id)
        if (kw === 'f.last_reset_method') {
            if (typeof curCustomerId !== 'string')
                return null;
            const latest = this.latestEarlierEntry(history, (h) => h.eventType === 'PASSWORD_RESET' &&
                getDottedPathValue(h.payload, 'customer.id') === curCustomerId);
            if (!latest)
                return null;
            return getDottedPathValue(latest.payload, 'method');
        }
        // f.mins_since_device_change
        if (kw === 'f.mins_since_device_change') {
            if (typeof curCustomerId !== 'string' || !currentTs)
                return null;
            const latest = this.latestEarlierEntry(history, (h) => h.eventType === 'DEVICE_CHANGE' &&
                getDottedPathValue(h.payload, 'customer.id') === curCustomerId);
            if (!latest)
                return null;
            return (0, time_1.wholeMinutesBetween)(latest.eventTs, currentTs);
        }
        // f.mins_since_fail
        if (kw === 'f.mins_since_fail') {
            if (typeof curCustomerId !== 'string' || !currentTs)
                return null;
            const latest = this.latestEarlierEntry(history, (h) => h.eventType === 'LOGIN' &&
                getDottedPathValue(h.payload, 'customer.id') === curCustomerId &&
                getDottedPathValue(h.payload, 'success') === false);
            if (!latest)
                return null;
            return (0, time_1.wholeMinutesBetween)(latest.eventTs, currentTs);
        }
        // f.mins_since_login
        if (kw === 'f.mins_since_login') {
            if (typeof curCustomerId !== 'string' || !currentTs)
                return null;
            const latest = this.latestEarlierEntry(history, (h) => h.eventType === 'LOGIN' &&
                getDottedPathValue(h.payload, 'customer.id') === curCustomerId &&
                getDottedPathValue(h.payload, 'success') === true);
            if (!latest)
                return null;
            return (0, time_1.wholeMinutesBetween)(latest.eventTs, currentTs);
        }
        // f.mins_since_out
        if (kw === 'f.mins_since_out') {
            if (typeof curAccountId !== 'string' || !currentTs)
                return null;
            const latest = this.latestEarlierEntry(history, (h) => isMoneyOutEvent(h.eventType) &&
                getDottedPathValue(h.payload, 'account_id') === curAccountId);
            if (!latest)
                return null;
            return (0, time_1.wholeMinutesBetween)(latest.eventTs, currentTs);
        }
        // f.mins_since_reset
        if (kw === 'f.mins_since_reset') {
            if (typeof curCustomerId !== 'string' || !currentTs)
                return null;
            const latest = this.latestEarlierEntry(history, (h) => h.eventType === 'PASSWORD_RESET' &&
                getDottedPathValue(h.payload, 'customer.id') === curCustomerId);
            if (!latest)
                return null;
            return (0, time_1.wholeMinutesBetween)(latest.eventTs, currentTs);
        }
        // f.mins_since_sim_swap
        if (kw === 'f.mins_since_sim_swap') {
            if (typeof curCustomerId !== 'string' || !currentTs)
                return null;
            const latest = this.latestEarlierEntry(history, (h) => h.eventType === 'SIM_SWAP' &&
                getDottedPathValue(h.payload, 'customer.id') === curCustomerId);
            if (!latest)
                return null;
            return (0, time_1.wholeMinutesBetween)(latest.eventTs, currentTs);
        }
        // f.new_device
        if (kw === 'f.new_device') {
            if (typeof curCustomerId !== 'string')
                return null;
            const latest = this.latestEarlierEntry(history, (h) => h.eventType === 'DEVICE_CHANGE' &&
                getDottedPathValue(h.payload, 'customer.id') === curCustomerId);
            if (!latest)
                return null;
            return getDottedPathValue(latest.payload, 'new_device_id');
        }
        // Outgoing payment counts by account_id (excludes current)
        const outCountWindows = {
            'f.out_cnt_60m': 60,
            'f.out_count_10m': 10,
            'f.out_count_15m': 15,
            'f.out_count_20m': 20,
            'f.out_count_25m': 25,
            'f.out_count_30m': 30,
        };
        if (kw in outCountWindows) {
            if (typeof curAccountId !== 'string')
                return null;
            const win = outCountWindows[kw];
            return history.filter((h) => isMoneyOutEvent(h.eventType) &&
                getDottedPathValue(h.payload, 'account_id') === curAccountId &&
                this.inWindow(h.eventEpochSec, currentEpochSec, win)).length;
        }
        // f.out_new_sum_90m (account_id, TRANSFER where counterparty.first_seen is missing/null, 90m, excludes current)
        if (kw === 'f.out_new_sum_90m') {
            if (typeof curAccountId !== 'string')
                return null;
            const amounts = [];
            for (const h of history) {
                if (h.eventType === 'TRANSFER' &&
                    getDottedPathValue(h.payload, 'account_id') === curAccountId &&
                    getDottedPathValue(h.payload, 'counterparty.first_seen') === null &&
                    this.inWindow(h.eventEpochSec, currentEpochSec, 90)) {
                    const amt = toSafeNumberOrBigInt(getDottedPathValue(h.payload, 'amount'));
                    if (amt !== null)
                        amounts.push(amt);
                }
            }
            return normalizeFactOutput(sumValues(amounts));
        }
        // f.out_sum_30m_inc (account_id, money-out, 30m, includes current if money-out with matching account_id)
        if (kw === 'f.out_sum_30m_inc') {
            if (typeof curAccountId !== 'string')
                return null;
            const candidates = history.filter((h) => isMoneyOutEvent(h.eventType) &&
                getDottedPathValue(h.payload, 'account_id') === curAccountId &&
                this.inWindow(h.eventEpochSec, currentEpochSec, 30));
            if (isMoneyOutEvent(eventType)) {
                candidates.push(currentAsEntry);
            }
            const amounts = [];
            for (const c of candidates) {
                const amt = toSafeNumberOrBigInt(getDottedPathValue(c.payload, 'amount'));
                if (amt !== null)
                    amounts.push(amt);
            }
            return normalizeFactOutput(sumValues(amounts));
        }
        // f.out_sum_{N}m (account_id, money-out, N in {15, 30, 60, 90}, excludes current)
        const outSumWindows = {
            'f.out_sum_15m': 15,
            'f.out_sum_30m': 30,
            'f.out_sum_60m': 60,
            'f.out_sum_90m': 90,
        };
        if (kw in outSumWindows) {
            if (typeof curAccountId !== 'string')
                return null;
            const win = outSumWindows[kw];
            const amounts = [];
            for (const h of history) {
                if (isMoneyOutEvent(h.eventType) &&
                    getDottedPathValue(h.payload, 'account_id') === curAccountId &&
                    this.inWindow(h.eventEpochSec, currentEpochSec, win)) {
                    const amt = toSafeNumberOrBigInt(getDottedPathValue(h.payload, 'amount'));
                    if (amt !== null)
                        amounts.push(amt);
                }
            }
            return normalizeFactOutput(sumValues(amounts));
        }
        // f.payers_60m (counterparty.account_id, TRANSFER, distinct account_id, 60m, excludes current)
        if (kw === 'f.payers_60m') {
            if (typeof curCpAccountId !== 'string')
                return null;
            const matching = history.filter((h) => h.eventType === 'TRANSFER' &&
                getDottedPathValue(h.payload, 'counterparty.account_id') === curCpAccountId &&
                this.inWindow(h.eventEpochSec, currentEpochSec, 60));
            return typedDistinctCount(matching.map((h) => getDottedPathValue(h.payload, 'account_id')));
        }
        // f.senders_15m (counterparty.account_id, TRANSFER, distinct account_id, 15m, includes current if TRANSFER)
        if (kw === 'f.senders_15m') {
            if (typeof curCpAccountId !== 'string')
                return null;
            const candidates = history.filter((h) => h.eventType === 'TRANSFER' &&
                getDottedPathValue(h.payload, 'counterparty.account_id') === curCpAccountId &&
                this.inWindow(h.eventEpochSec, currentEpochSec, 15));
            if (eventType === 'TRANSFER') {
                candidates.push(currentAsEntry);
            }
            return typedDistinctCount(candidates.map((c) => getDottedPathValue(c.payload, 'account_id')));
        }
        // f.senders_to_cp_60m (counterparty.account_id, TRANSFER, distinct account_id, 60m, includes current if TRANSFER)
        if (kw === 'f.senders_to_cp_60m') {
            if (typeof curCpAccountId !== 'string')
                return null;
            const candidates = history.filter((h) => h.eventType === 'TRANSFER' &&
                getDottedPathValue(h.payload, 'counterparty.account_id') === curCpAccountId &&
                this.inWindow(h.eventEpochSec, currentEpochSec, 60));
            if (eventType === 'TRANSFER') {
                candidates.push(currentAsEntry);
            }
            return typedDistinctCount(candidates.map((c) => getDottedPathValue(c.payload, 'account_id')));
        }
        // f.small_card_10m (card_id, CARD_TXN with amount <= 100, 10m, excludes current)
        if (kw === 'f.small_card_10m') {
            if (typeof curCardId !== 'string')
                return null;
            return history.filter((h) => {
                if (h.eventType !== 'CARD_TXN' ||
                    getDottedPathValue(h.payload, 'card_id') !== curCardId ||
                    !this.inWindow(h.eventEpochSec, currentEpochSec, 10)) {
                    return false;
                }
                const amt = toSafeNumberOrBigInt(getDottedPathValue(h.payload, 'amount'));
                if (amt === null)
                    return false;
                return (typeof amt === 'bigint' ? amt : BigInt(amt)) <= BigInt(100);
            }).length;
        }
        // f.tr_max_60m (account_id, TRANSFER, max amount, 60m, excludes current)
        if (kw === 'f.tr_max_60m') {
            if (typeof curAccountId !== 'string')
                return null;
            const amounts = [];
            for (const h of history) {
                if (h.eventType === 'TRANSFER' &&
                    getDottedPathValue(h.payload, 'account_id') === curAccountId &&
                    this.inWindow(h.eventEpochSec, currentEpochSec, 60)) {
                    const amt = toSafeNumberOrBigInt(getDottedPathValue(h.payload, 'amount'));
                    if (amt !== null)
                        amounts.push(amt);
                }
            }
            return normalizeFactOutput(maxValues(amounts));
        }
        return null;
    }
}
exports.FeatureCalculator = FeatureCalculator;
