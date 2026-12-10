import 'dotenv/config';
import { describe, expect, it } from 'vitest';
import { RuleCompilationError, ruleCompiler } from '../../src/modules/rules/compiler/rule.compiler';
import { evaluateCondition, ruleEvaluator } from '../../src/modules/rules/evaluator/rule.evaluator';
import { CompiledRuleset, RuleCondition } from '../../src/modules/rules/types';

describe('RuleCompiler & RuleEvaluator', () => {
  it('compiles Night 0 R-2 ruleset and evaluates R-ATO-03 deterministically', async () => {
    const compiled = await ruleCompiler.compileRuleset({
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

    expect(compiled.rules.map((r) => r.id)).toEqual(['R-ATO-02', 'R-ATO-03']);

    const out = ruleEvaluator.evaluate(compiled, {
      'f.mins_since_sim_swap': 15,
      'counterparty.is_new': true,
      'event.amount': 15000,
      'f.out_count_10m': 0,
      'f.failed_logins_45m': 2,
    });

    expect(out.decision).toBe('HOLD');
    expect(out.reasonCodes).toEqual(['ACCOUNT_TAKEOVER']);
    expect(out.matchedRules).toEqual(['R-ATO-03']);
    expect(out.freeze).toBe(false);
    expect(out.facts).toEqual({
      'event.type': null,
      'counterparty.is_new': true,
      'f.failed_logins_45m': 2,
    });
  });

  it('rejects uncompilable ruleset with RuleCompilationError', async () => {
    await expect(
      ruleCompiler.compileRuleset({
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
      })
    ).rejects.toBeInstanceOf(RuleCompilationError);
  });

  it('enforces strict types and missing-value semantics across operators', () => {
    const boolVsNum: RuleCondition = {
      fact: 'counterparty.is_new',
      op: 'eq',
      value: 1,
    };
    expect(evaluateCondition(boolVsNum, { 'counterparty.is_new': true })).toBe(false);

    const notMissingNeq: RuleCondition = {
      not: {
        fact: 'event.memo',
        op: 'neq',
        value: 'fraud',
      },
    };
    expect(evaluateCondition(notMissingNeq, { 'event.memo': null })).toBe(true);

    const containsCond: RuleCondition = {
      fact: 'event.memo',
      op: 'contains_any',
      value: ['URGENT', 'e\u0301'],
    };
    expect(evaluateCondition(containsCond, { 'event.memo': 'cafe\u0301 note' })).toBe(true);

    const ruleset: CompiledRuleset = {
      version: 'V-1',
      default: { decision: 'APPROVE', reason: 'NONE' },
      referencedFacts: ['event.memo'],
      rules: [],
    };
    const defOut = ruleEvaluator.evaluate(ruleset, { 'event.memo': null });
    expect(defOut.decision).toBe('APPROVE');
    expect(defOut.reasonCodes).toEqual(['NONE']);
    expect(defOut.matchedRules).toEqual([]);
  });
});
