/**
 * @fileoverview What counts as an approval at a gate, and what does not.
 */

import { GATE_DECISION, parseGateDecision } from '../../core/approval-gate/gateDecision';

describe('Approval gate — reading the decision', () => {
  it.each(['APPROVED', 'approve', 'PROCEED', 'go', 'YES', 'lgtm', 'y', '  Approved  '])('approves on the keyword alone: %s', (input) => {
    expect(parseGateDecision(input)).toEqual({ decision: GATE_DECISION.APPROVE, comment: '' });
  });

  it('approves on the keyword followed by a dash or colon and a comment', () => {
    expect(parseGateDecision('APPROVED - looks right')).toEqual({ decision: GATE_DECISION.APPROVE, comment: 'looks right' });
    expect(parseGateDecision('LGTM: ship it')).toEqual({ decision: GATE_DECISION.APPROVE, comment: 'ship it' });
    expect(parseGateDecision('yes — with the two heals')).toEqual({ decision: GATE_DECISION.APPROVE, comment: 'with the two heals' });
  });

  it.each([
    'GO BACK AND FIX TC-004',
    'YES BUT REMOVE TC-009 FIRST',
    'Y not sure',
    'APPROVED ONLY IF THE HEAL IS REVERTED',
    'GOOD',
    'PROCEEDINGS',
    '',
  ])('does not approve on a sentence that only starts like an approval: "%s"', (input) => {
    expect(parseGateDecision(input)?.decision).not.toBe(GATE_DECISION.APPROVE);
  });

  it('rejects on the keyword, with whatever follows as the reason', () => {
    expect(parseGateDecision('REJECTED — AC-7 is missing')).toEqual({ decision: GATE_DECISION.REJECT, comment: 'AC-7 is missing' });
    expect(parseGateDecision('reject selectors are wrong')).toEqual({ decision: GATE_DECISION.REJECT, comment: 'selectors are wrong' });
    expect(parseGateDecision('NO')).toEqual({ decision: GATE_DECISION.REJECT, comment: '' });
    expect(parseGateDecision('n')).toEqual({ decision: GATE_DECISION.REJECT, comment: '' });
  });

  it.each(['NEXT', 'NOTE THIS', 'NEEDS WORK', 'SHOW OUTPUT', 'what now'])('reads "%s" as no decision at all', (input) => {
    expect(parseGateDecision(input)).toBeNull();
  });
});
