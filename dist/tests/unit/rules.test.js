"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const vitest_1 = require("vitest");
const rule_compiler_1 = require("../../src/modules/rules/compiler/rule.compiler");
const rule_evaluator_1 = require("../../src/modules/rules/evaluator/rule.evaluator");
(0, vitest_1.describe)('RuleCompiler & RuleEvaluator', () => {
    (0, vitest_1.it)('compiles Night 0 R-2 ruleset and evaluates R-ATO-03 deterministically', async () => {
        const compiled = await rule_compiler_1.ruleCompiler.compileRuleset({
            version: 'R-2',
            default: { decision: 'APPROVE', reason: 'NONE' },
            rules: [
                {
                    id: 'R-ATO-02',
                    priority: 10,
                    enabled: true,
                    text: "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.",
                },
                {
                    id: 'R-ATO-03',
                    priority: 20,
                    enabled: true,
                    text: 'If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.',
                },
            ],
        });
        (0, vitest_1.expect)(compiled.rules.map((r) => r.id)).toEqual(['R-ATO-02', 'R-ATO-03']);
        const out = rule_evaluator_1.ruleEvaluator.evaluate(compiled, {
            'f.mins_since_sim_swap': 15,
            'counterparty.is_new': true,
            'event.amount': 15000,
            'f.out_count_10m': 0,
            'f.failed_logins_45m': 2,
        });
        (0, vitest_1.expect)(out.decision).toBe('HOLD');
        (0, vitest_1.expect)(out.reasonCodes).toEqual(['ACCOUNT_TAKEOVER']);
        (0, vitest_1.expect)(out.matchedRules).toEqual(['R-ATO-03']);
        (0, vitest_1.expect)(out.freeze).toBe(false);
        (0, vitest_1.expect)(out.facts).toEqual({
            'event.type': null,
            'counterparty.is_new': true,
            'f.failed_logins_45m': 2,
        });
    });
    (0, vitest_1.it)('rejects uncompilable ruleset with RuleCompilationError', async () => {
        await (0, vitest_1.expect)(rule_compiler_1.ruleCompiler.compileRuleset({
            version: 'BAD-1',
            default: { decision: 'APPROVE', reason: 'NONE' },
            rules: [
                {
                    id: 'R-BAD',
                    priority: 1,
                    enabled: true,
                    text: 'uncompilable invalid_rule_syntax gibberish without outcome or stop',
                },
            ],
        })).rejects.toBeInstanceOf(rule_compiler_1.RuleCompilationError);
    });
    (0, vitest_1.it)('enforces strict types and missing-value semantics across operators', () => {
        const boolVsNum = {
            fact: 'counterparty.is_new',
            op: 'eq',
            value: 1,
        };
        (0, vitest_1.expect)((0, rule_evaluator_1.evaluateCondition)(boolVsNum, { 'counterparty.is_new': true })).toBe(false);
        const notMissingNeq = {
            not: {
                fact: 'event.memo',
                op: 'neq',
                value: 'fraud',
            },
        };
        (0, vitest_1.expect)((0, rule_evaluator_1.evaluateCondition)(notMissingNeq, { 'event.memo': null })).toBe(true);
        const containsCond = {
            fact: 'event.memo',
            op: 'contains_any',
            value: ['URGENT', 'e\u0301'],
        };
        (0, vitest_1.expect)((0, rule_evaluator_1.evaluateCondition)(containsCond, { 'event.memo': 'cafe\u0301 note' })).toBe(true);
        const ruleset = {
            version: 'V-1',
            default: { decision: 'APPROVE', reason: 'NONE' },
            referencedFacts: ['event.memo'],
            rules: [],
        };
        const defOut = rule_evaluator_1.ruleEvaluator.evaluate(ruleset, { 'event.memo': null });
        (0, vitest_1.expect)(defOut.decision).toBe('APPROVE');
        (0, vitest_1.expect)(defOut.reasonCodes).toEqual(['NONE']);
        (0, vitest_1.expect)(defOut.matchedRules).toEqual([]);
    });
});
