import * as fs from 'fs';
import * as path from 'path';

import {
  AUTOMATION_LANE, CAPABILITY, capabilityFromTag, capabilityTag, storedCapabilities, uniqueCapabilities,
} from '../../core/capabilities/capabilities';
import {
  A11Y_ATTRIBUTE, OBSERVABILITY, capabilitiesOf, classifyCapabilityDemands, stepsDemanding,
} from '../../core/capabilities/capabilityRules';
import { ReadinessInput } from '../../core/readiness/readinessTypes';
import { laneFor, SUPPORTED_CAPABILITIES } from '../../agents/05-playwright-script-generator/capabilities';

interface FixtureCase {
  key: string;
  name: string;
  input: ReadinessInput;
  expectedCapabilities: string[];
}

const fixturePath = path.join(__dirname, '..', '..', 'evals', 'agent03', 'capability-cases.json');
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as { cases: FixtureCase[] };

function input(precondition: string, steps: Array<{ action: string; expected?: string[] }>): ReadinessInput {
  return {
    precondition,
    steps: steps.map((s, i) => ({ index: i + 1, action: s.action, expected: s.expected || [], testData: '', data: [] })),
  };
}

function beyondDom(demands: ReturnType<typeof classifyCapabilityDemands>): string[] {
  return capabilitiesOf(demands).filter((c) => c !== CAPABILITY.UI_DOM);
}

describe('capability classifier — frozen nexolvi-new Login wording', () => {
  it('ships all 36 scenarios of the run', () => {
    expect(fixture.cases).toHaveLength(36);
  });

  for (const tc of fixture.cases) {
    it(`${tc.key} → ${tc.expectedCapabilities.join(', ') || 'UI_DOM only'}`, () => {
      const demands = classifyCapabilityDemands(tc.input);
      expect(beyondDom(demands).sort()).toEqual([...tc.expectedCapabilities].sort());
    });
  }
});

describe('capability classifier — traps and evidence', () => {
  it('a mailto href target is DOM-assertable, not EXTERNAL', () => {
    const demands = classifyCapabilityDemands(input('', [{ action: 'views the footer', expected: ["'Contact your administrator' is a mailto:info@example.test link"] }]));
    expect(beyondDom(demands)).toEqual([]);
  });

  it('"returns to the dashboard" is not a gateway response', () => {
    const demands = classifyCapabilityDemands(input('', [{ action: 'clicks Cancel', expected: ['the user returns to the dashboard and the button returns to its enabled state'] }]));
    expect(beyondDom(demands)).toEqual([]);
  });

  it('a host name containing "api" is not a gateway subject', () => {
    const demands = classifyCapabilityDemands(input('', [{ action: 'signs in', expected: ['the user is navigated to https://api.example.test/home and the page fails to show nothing'] }]));
    expect(beyondDom(demands)).not.toContain(CAPABILITY.NETWORK_SIMULATE);
  });

  it('pressing Enter in a field is DOM, tabbing through controls is KEYBOARD_NAV', () => {
    expect(beyondDom(classifyCapabilityDemands(input('', [{ action: 'presses Enter in the Password field' }])))).toEqual([]);
    expect(beyondDom(classifyCapabilityDemands(input('', [{ action: 'tabs through the form' }])))).toEqual([CAPABILITY.KEYBOARD_NAV]);
  });

  it('assistive-technology wording that names a DOM attribute stays assertable', () => {
    expect(A11Y_ATTRIBUTE.test('the decorative logos are hidden from assistive technology')).toBe(true);
    const demands = classifyCapabilityDemands(input('', [{ action: 'views the page', expected: ['the content is announced to screen readers'] }]));
    expect(beyondDom(demands)).toEqual([CAPABILITY.UNOBSERVABLE]);
  });

  it('criterion evidence adds NETWORK_SIMULATE for UI_SIMULATED and UNOBSERVABLE for CODE_ONLY-only coverage', () => {
    const plain = input('', [{ action: 'clicks Sign in', expected: ['the banner shows "Login failed"'] }]);
    const simulated = classifyCapabilityDemands(plain, { requirementRefs: ['AC-7'], criteriaObservability: { 'AC-7': OBSERVABILITY.UI_SIMULATED } });
    expect(beyondDom(simulated)).toEqual([CAPABILITY.NETWORK_SIMULATE]);
    expect(simulated.find((d) => d.source === 'EVIDENCE')?.evidence).toBe('AC-7 is UI_SIMULATED');
    const codeOnly = classifyCapabilityDemands(plain, { requirementRefs: ['AC-9', 'AC-10'], criteriaObservability: { 'AC-9': OBSERVABILITY.CODE_ONLY, 'AC-10': OBSERVABILITY.CODE_ONLY } });
    expect(beyondDom(codeOnly)).toEqual([CAPABILITY.UNOBSERVABLE]);
    const mixed = classifyCapabilityDemands(plain, { requirementRefs: ['AC-9', 'AC-11'], criteriaObservability: { 'AC-9': OBSERVABILITY.CODE_ONLY, 'AC-11': OBSERVABILITY.UI } });
    expect(beyondDom(mixed)).toEqual([]);
  });

  it('an API test case demands API_DIRECT', () => {
    expect(beyondDom(classifyCapabilityDemands(input('', []), { type: 'API' }))).toEqual([CAPABILITY.API_DIRECT]);
  });

  it('reports which steps demand a capability', () => {
    const demands = classifyCapabilityDemands(input('', [
      { action: 'clicks Sign in', expected: ['exactly one POST is sent to /auth/login'] },
      { action: 'reloads', expected: ['the page is shown'] },
      { action: 'clicks Logout', expected: ['no request is sent'] },
    ]));
    expect(stepsDemanding(demands, CAPABILITY.NETWORK_OBSERVE)).toEqual([1, 3]);
  });
});

describe('capability tags and lanes', () => {
  it('round-trips tags', () => {
    expect(capabilityTag(CAPABILITY.NETWORK_OBSERVE)).toBe('cap-network-observe');
    expect(capabilityFromTag('@cap-network-observe')).toBe(CAPABILITY.NETWORK_OBSERVE);
    expect(capabilityFromTag('cap-storage-read')).toBe(CAPABILITY.STORAGE_READ);
    expect(capabilityFromTag('@cap-teleport')).toBeNull();
    expect(capabilityFromTag('@smoke')).toBeNull();
  });

  it('always includes UI_DOM and keeps model order', () => {
    expect(uniqueCapabilities([CAPABILITY.CLOCK, CAPABILITY.NETWORK_OBSERVE, CAPABILITY.CLOCK])).toEqual([CAPABILITY.UI_DOM, CAPABILITY.NETWORK_OBSERVE, CAPABILITY.CLOCK]);
    expect(storedCapabilities({})).toEqual([CAPABILITY.UI_DOM]);
    expect(storedCapabilities({ capabilities: ['STORAGE_READ', 'bogus'] })).toEqual([CAPABILITY.UI_DOM, CAPABILITY.STORAGE_READ]);
  });

  it('routes unsupported capabilities to MANUAL with a reason, API_DIRECT to API, the rest to UI', () => {
    expect(laneFor([CAPABILITY.UI_DOM, CAPABILITY.STORAGE_READ])).toEqual({ lane: AUTOMATION_LANE.UI, unsupported: [] });
    const manual = laneFor([CAPABILITY.NETWORK_SIMULATE]);
    expect(manual.lane).toBe(AUTOMATION_LANE.MANUAL);
    expect(manual.unsupported).toEqual([CAPABILITY.NETWORK_SIMULATE]);
    expect(manual.reason).toMatch(/no-mocking rule/);
    expect(laneFor([CAPABILITY.API_DIRECT]).lane).toBe(AUTOMATION_LANE.API);
    expect(SUPPORTED_CAPABILITIES.has(CAPABILITY.NETWORK_SIMULATE)).toBe(false);
  });
});
