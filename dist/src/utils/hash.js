"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.canonicalJsonStringify = canonicalJsonStringify;
exports.computePayloadHash = computePayloadHash;
const crypto_1 = __importDefault(require("crypto"));
function canonicalize(value) {
    if (value === null || typeof value !== 'object') {
        return value;
    }
    if (Array.isArray(value)) {
        return value.map((item) => canonicalize(item));
    }
    const record = value;
    const sortedKeys = Object.keys(record).sort();
    const normalized = {};
    for (const key of sortedKeys) {
        normalized[key] = canonicalize(record[key]);
    }
    return normalized;
}
function canonicalJsonStringify(value) {
    return JSON.stringify(canonicalize(value));
}
function computePayloadHash(payload) {
    const canonical = canonicalJsonStringify(payload);
    return crypto_1.default.createHash('sha256').update(canonical).digest('hex');
}
