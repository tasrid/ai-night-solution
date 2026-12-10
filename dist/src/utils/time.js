"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isValidDhakaTimestamp = isValidDhakaTimestamp;
exports.parseDhakaTimestampToMs = parseDhakaTimestampToMs;
exports.parseDhakaTimestampToEpochSec = parseDhakaTimestampToEpochSec;
exports.getDhakaHour = getDhakaHour;
exports.getDhakaHourKey = getDhakaHourKey;
exports.parseDateOnlyToDhakaDayNumber = parseDateOnlyToDhakaDayNumber;
exports.getDhakaCalendarDayNumber = getDhakaCalendarDayNumber;
exports.wholeMinutesBetween = wholeMinutesBetween;
exports.sleep = sleep;
const DHAKA_OFFSET_MINUTES = 6 * 60; // UTC+06:00
const DHAKA_OFFSET_MS = DHAKA_OFFSET_MINUTES * 60 * 1000;
const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DHAKA_TIMESTAMP_REGEX = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;
const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
function isValidDhakaTimestamp(value) {
    if (typeof value !== 'string') {
        return false;
    }
    const match = DHAKA_TIMESTAMP_REGEX.exec(value);
    if (!match) {
        return false;
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    if (month < 1 || month > 12 || day < 1 || day > 31) {
        return false;
    }
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
        return false;
    }
    // Verify calendar validity (e.g., reject Feb 30 or Apr 31)
    const utcMs = Date.UTC(year, month - 1, day, hour - 6, minute, second);
    const check = new Date(utcMs + DHAKA_OFFSET_MS);
    return (check.getUTCFullYear() === year &&
        check.getUTCMonth() === month - 1 &&
        check.getUTCDate() === day &&
        check.getUTCHours() === hour &&
        check.getUTCMinutes() === minute &&
        check.getUTCSeconds() === second);
}
function parseDhakaTimestampToMs(ts) {
    const match = DHAKA_TIMESTAMP_REGEX.exec(ts);
    if (!match) {
        throw new Error(`Invalid Dhaka timestamp: ${ts}`);
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    return Date.UTC(year, month - 1, day, hour - 6, minute, second);
}
function parseDhakaTimestampToEpochSec(ts) {
    return BigInt(Math.floor(parseDhakaTimestampToMs(ts) / MS_PER_SECOND));
}
function getDhakaHour(ts) {
    const utcMs = parseDhakaTimestampToMs(ts);
    const dhakaDate = new Date(utcMs + DHAKA_OFFSET_MS);
    return dhakaDate.getUTCHours();
}
function getDhakaHourKey(ts) {
    const utcMs = parseDhakaTimestampToMs(ts);
    const d = new Date(utcMs + DHAKA_OFFSET_MS);
    const yyyy = String(d.getUTCFullYear()).padStart(4, '0');
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const hh = String(d.getUTCHours()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}T${hh}`;
}
function parseDateOnlyToDhakaDayNumber(dateStr) {
    if (typeof dateStr !== 'string') {
        return null;
    }
    const match = DATE_ONLY_REGEX.exec(dateStr);
    if (!match) {
        return null;
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) {
        return null;
    }
    const dayMs = Date.UTC(year, month - 1, day);
    const check = new Date(dayMs);
    if (check.getUTCFullYear() !== year ||
        check.getUTCMonth() !== month - 1 ||
        check.getUTCDate() !== day) {
        return null;
    }
    return Math.floor(dayMs / MS_PER_DAY);
}
function getDhakaCalendarDayNumber(ts) {
    const utcMs = parseDhakaTimestampToMs(ts);
    const dhakaMs = utcMs + DHAKA_OFFSET_MS;
    return Math.floor(dhakaMs / MS_PER_DAY);
}
function wholeMinutesBetween(earlierTs, laterTs) {
    const earlierMs = parseDhakaTimestampToMs(earlierTs);
    const laterMs = parseDhakaTimestampToMs(laterTs);
    return Math.floor((laterMs - earlierMs) / MS_PER_MINUTE);
}
function sleep(ms) {
    if (ms <= 0) {
        return Promise.resolve();
    }
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}
