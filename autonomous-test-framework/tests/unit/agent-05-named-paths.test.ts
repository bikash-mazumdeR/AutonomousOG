/**
 * @fileoverview Paths a test case writes out in quotes are opened by discovery like a bound address.
 */

import { boundAddresses, namedPaths } from '../../agents/05-playwright-script-generator/discovery/boundAddresses';
import { AutomationTestCase } from '../../agents/05-playwright-script-generator/contracts/automationTestCase';

const BASE_URL = 'https://app.example.test';

function testCase(overrides: Partial<AutomationTestCase> & { texts?: Array<[string, string]> }): AutomationTestCase {
  const { texts = [], ...rest } = overrides;
  return {
    tcKey: 'TC-001', title: '', type: 'Positive', priority: 'High', labels: [], featureId: 'F-01', userStoryId: 'US-01', requirementRefs: [], objective: '',
    precondition: '',
    steps: texts.map(([action, expected], idx) => ({ index: idx + 1, keyword: 'When', action, expected: [expected], testData: '', data: [] })),
    ...rest,
  };
}

describe('namedPaths', () => {
  it('finds a quoted path in a step, an expected result and the precondition, in first-use order', () => {
    const tc = testCase({
      precondition: 'the user is on the manager view of "/section/dashboard"',
      texts: [['the user opens "/login"', 'the login page is displayed'], ['the user signs in', 'the page at “/section/reports” is displayed']],
    });
    expect(namedPaths([tc])).toEqual(['/section/dashboard', '/login', '/section/reports']);
  });

  it('names each path once across test cases', () => {
    const first = testCase({ texts: [['the user opens "/section/dashboard"', '']] });
    const second = testCase({ tcKey: 'TC-002', texts: [['the user navigates to "/section/dashboard"', '']] });
    expect(namedPaths([first, second])).toEqual(['/section/dashboard']);
  });

  it('drops the query, the fragment and trailing punctuation', () => {
    const tc = testCase({ texts: [['the user opens "/section/items?stage=new#top"', 'the list at "/section/items." is displayed']] });
    expect(namedPaths([tc])).toEqual(['/section/items']);
  });

  it('leaves out a path with a placeholder for a record', () => {
    const tc = testCase({ texts: [['the user opens "/items/:id"', ''], ['the user opens "/items/{itemId}"', ''], ['the user opens "/items?agent=<id>"', '']] });
    expect(namedPaths([tc])).toEqual([]);
  });

  it('ignores a lone slash, a protocol-relative address, quoted text and an unquoted path', () => {
    const tc = testCase({ texts: [['the user types "/" then "//cdn.example.test/x" and clicks "Sign in"', 'the page /section/dashboard shows "24/60/90"']] });
    expect(namedPaths([tc])).toEqual([]);
  });

  it('leaves out API and performance test cases, whose paths are endpoints', () => {
    const api = testCase({ texts: [['the client requests "/api/items"', '']], api: { method: 'GET', endpoint: '/api/items', expectedStatusCode: 200 } });
    const perf = testCase({ tcKey: 'TC-002', texts: [['load is applied to "/api/items"', '']], performance: { scenario: 'load', targetEndpoint: '/api/items' } });
    expect(namedPaths([api, perf])).toEqual([]);
  });

  it('is no binding: boundAddresses still reports tokens only', () => {
    const tc = testCase({ texts: [['the user opens "/section/dashboard"', '']] });
    tc.steps.push({ index: 2, keyword: 'When', action: 'the user navigates to {{itemsUrl}}', expected: [], testData: '', data: [{ token: '{{itemsUrl}}', fixtureKey: 'itemsUrl' }] });
    expect(boundAddresses([tc], { itemsUrl: `${BASE_URL}/section/items` }, BASE_URL)).toEqual([{ token: '{{itemsUrl}}', urlPath: '/section/items' }]);
  });
});
