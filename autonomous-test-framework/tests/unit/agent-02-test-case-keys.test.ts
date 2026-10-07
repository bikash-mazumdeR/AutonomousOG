/**
 * @fileoverview A test case key means one test case: unique in the project, and unchanged when the requirement is
 * generated again.
 */

import { assignKeys, formatKey, keyNumber } from '../../agents/02-test-case-generator/builders/testCaseKeys';
import { testCaseKeyScope } from '../../core/aut/requirementScope';

const scenario = (name: string, userStoryId = 'US-01', type = 'Positive', requirementRefs = ['AC-1']) => ({
  name, userStoryId, type, requirementRefs,
});
const keyed = (key: string, name: string, userStoryId = 'US-01', type = 'Positive', requirementRefs = ['AC-1']) => ({
  key, ...scenario(name, userStoryId, type, requirementRefs),
});

describe('Test case keys — unique in the project', () => {
  it('carries the requirement in the key', () => {
    expect(formatKey('LEADS', 4)).toBe('TC-LEADS-004');
    expect(formatKey('', 4)).toBe('TC-004');
    expect(keyNumber('TC-LEADS-004')).toBe(4);
    expect(keyNumber('TC-012')).toBe(12);
  });

  it('derives the scope from the requirement\'s feature, in a form that is safe in a key', () => {
    expect(testCaseKeyScope({ features: [{ name: 'Profile Feature' }] })).toBe('PROFILE');
    expect(testCaseKeyScope({ features: [{ name: 'Lead Management – Acme CRM' }] })).toBe('LEADMANAGEMENT');
    expect(testCaseKeyScope({ features: [], requirementFingerprint: 'ab12cd34ef56ab12' })).toBe('AB12CD34');
    expect(testCaseKeyScope({})).toBe('REQ');
  });

  it('numbers a first generation from one', () => {
    expect(assignKeys([scenario('a'), scenario('b')], [], 'LOGIN')).toEqual(['TC-LOGIN-001', 'TC-LOGIN-002']);
  });
});

describe('Test case keys — unchanged when the requirement is generated again', () => {
  const previous = [
    keyed('TC-LEADS-001', 'Adding a lead shows it in the list'),
    keyed('TC-LEADS-002', 'Importing a CSV adds its leads', 'US-02', 'Positive', ['AC-9']),
    keyed('TC-LEADS-003', 'An invalid phone number is rejected', 'US-01', 'Negative', ['AC-4']),
  ];

  it('keeps every key when a scenario is added in the middle, and gives the new one a number never used', () => {
    const keys = assignKeys([
      scenario('Adding a lead shows it in the list'),
      scenario('Filtering by status narrows the list', 'US-01', 'Positive', ['AC-6']),
      scenario('Importing a CSV adds its leads', 'US-02', 'Positive', ['AC-9']),
      scenario('An invalid phone number is rejected', 'US-01', 'Negative', ['AC-4']),
    ], previous, 'LEADS');
    expect(keys).toEqual(['TC-LEADS-001', 'TC-LEADS-004', 'TC-LEADS-002', 'TC-LEADS-003']);
  });

  it('recognises a reworded scenario by its story, type and the criteria it covers', () => {
    const keys = assignKeys([
      scenario('A phone number with letters is refused', 'US-01', 'Negative', ['AC-4']),
      scenario('ADDING a lead  shows it in the list!'),
    ], previous, 'LEADS');
    expect(keys).toEqual(['TC-LEADS-003', 'TC-LEADS-001']);
  });

  it('does not guess between scenarios it cannot tell apart, and never reuses the number of a removed one', () => {
    const twins = [keyed('TC-LEADS-001', 'first'), keyed('TC-LEADS-002', 'second'), keyed('TC-LEADS-007', 'removed since')];
    const keys = assignKeys([scenario('third'), scenario('fourth')], twins, 'LEADS');
    expect(keys).toEqual(['TC-LEADS-008', 'TC-LEADS-009']);
  });

  it('brings a key of the earlier, unscoped form into the requirement, keeping its number', () => {
    expect(assignKeys([scenario('Adding a lead shows it in the list')], [keyed('TC-004', 'Adding a lead shows it in the list')], 'LEADS')).toEqual(['TC-LEADS-004']);
  });
});
