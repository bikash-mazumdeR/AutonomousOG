/**
 * @fileoverview Unit tests for Agent 01's evidence model (observability per criterion), the URL-to-path and
 * deliberate-value guardrails, the schema check for evidence, and the eval scorers for observability and URLs.
 */

import {
  EVIDENCE_SOURCE, EVIDENCE_TAG, criteriaEvidenceFor, detectEvidenceLegend, knownEvidenceTags, normalizeCriteriaEvidence, observabilityOf,
  verifyCriteriaEvidence,
} from '../../agents/01-requirement-analyzer/evidence';
import {
  exposeDeliberateValues, isDeliberateInputName, linkClarificationValues, normalizeAutUrls, redactSecrets,
} from '../../agents/01-requirement-analyzer/guardrails';
import { validateAnalysisSchema } from '../../agents/01-requirement-analyzer/analysisSchema';
import { OBSERVABILITY } from '../../core/capabilities/capabilityRules';
import { absoluteAutUrlsIn, scoreObservability } from '../../evals/agent01/scoring';

const LEGEND = 'Evidence tags: **[UI]** observed in the running app, **[UI-SIM]** observed with the gateway response simulated, **[CODE]** verified in source.';
const DOCUMENT = [
  LEGEND,
  '- The banner shows "Login failed" after a real 401. [UI][API]',
  '- A 2xx with an empty body shows "Empty response from server". [UI-SIM]',
  '- `/site/*` paths never show the screen. [CODE]',
].join('\n');

const analysis = () => ({
  features: [{
    id: 'F-01',
    name: 'Sign-in',
    userStories: [{
      id: 'US-01',
      title: 'Sign in',
      acceptanceCriteria: [
        '[@error-handling] The banner shows "Login failed" after a real 401.',
        '[@error-handling] A 2xx with an empty body shows "Empty response from server".',
        '[@functional] /site/* paths never show the screen.',
        '[@functional] The user lands on https://app.example.test/dashboard after signing in.',
      ],
      acceptanceCriteriaEvidence: [
        { ref: 'AC-1', tags: ['UI', 'API'] }, { ref: 'AC-2', tags: ['[UI-SIM]'] }, { ref: 'AC-3', tags: ['code'] }, { ref: 'AC-4', tags: ['UI'] },
      ],
      businessRules: ['Sessions stored without an expiry stamp never expire client-side.'],
      businessRulesEvidence: [{ ref: 'BR-1', tags: ['CODE'] }],
      testDataValues: [
        { name: 'invalidPassword', value: 'wrong-pass', sourceRef: 'AC-1', sensitive: true },
        { name: 'validPassword', sourceRef: 'AC-1', sensitive: true },
        { name: 'protectedPageUrl', value: 'https://app.example.test/dashboard', sourceRef: 'CLARIFICATION', sensitive: false },
      ],
    }],
  }],
});

describe('Agent 01 evidence — legend and observability', () => {
  it('detects a legend and the tags the document uses', () => {
    expect(detectEvidenceLegend(DOCUMENT)).toEqual({ present: true, tags: ['UI', 'UI-SIM', 'CODE', 'API'] });
    expect(detectEvidenceLegend('As a user I want to sign in [UI]')).toEqual({ present: false, tags: [] });
    expect(detectEvidenceLegend('a [UI] b [UI] c [CODE] d').present).toBe(true);
  });

  it('maps tags to observability: UI-SIM wins, then UI, then API, then code-only, else unknown', () => {
    expect(observabilityOf(['UI', 'UI-SIM'])).toBe(OBSERVABILITY.UI_SIMULATED);
    expect(observabilityOf(['[ui]', 'CODE'])).toBe(OBSERVABILITY.UI);
    expect(observabilityOf(['API'])).toBe(OBSERVABILITY.API);
    expect(observabilityOf(['CODE'])).toBe(OBSERVABILITY.CODE_ONLY);
    expect(observabilityOf(['DATA', 'INFERRED'])).toBe(OBSERVABILITY.CODE_ONLY);
    expect(observabilityOf([])).toBe(OBSERVABILITY.UNKNOWN);
    expect(observabilityOf(['UNKNOWN'])).toBe(OBSERVABILITY.UNKNOWN);
    expect(knownEvidenceTags('[UI][CODE] and [BOGUS]')).toEqual([EVIDENCE_TAG.UI, EVIDENCE_TAG.CODE]);
  });

  it('normalises each story to criteriaEvidence, defaulting to UI without a legend', () => {
    const report = analysis();
    normalizeCriteriaEvidence(report, DOCUMENT);
    const [story] = report.features[0].userStories as any[];
    expect(story.criteriaEvidence).toEqual([
      { ref: 'AC-1', tags: ['UI', 'API'], observability: 'UI', source: EVIDENCE_SOURCE.DOCUMENT },
      { ref: 'AC-2', tags: ['UI-SIM'], observability: 'UI_SIMULATED', source: EVIDENCE_SOURCE.DOCUMENT },
      { ref: 'AC-3', tags: ['CODE'], observability: 'CODE_ONLY', source: EVIDENCE_SOURCE.DOCUMENT },
      { ref: 'AC-4', tags: ['UI'], observability: 'UI', source: EVIDENCE_SOURCE.DOCUMENT },
      { ref: 'BR-1', tags: ['CODE'], observability: 'CODE_ONLY', source: EVIDENCE_SOURCE.DOCUMENT },
    ]);

    const untagged = analysis();
    delete (untagged.features[0].userStories[0] as any).acceptanceCriteriaEvidence;
    delete (untagged.features[0].userStories[0] as any).businessRulesEvidence;
    normalizeCriteriaEvidence(untagged, 'A plain document with no legend.');
    expect((untagged.features[0].userStories[0] as any).criteriaEvidence.map((e: any) => [e.observability, e.source]))
      .toEqual(Array(5).fill(['UI', EVIDENCE_SOURCE.DEFAULT]));

    const partial = { acceptanceCriteria: ['a', 'b'], acceptanceCriteriaEvidence: [{ ref: 'AC-2', tags: [] }] };
    expect(criteriaEvidenceFor(partial, true).map((e) => e.observability)).toEqual(['UI', 'UNKNOWN']);
  });

  it('reports tags the legend does not define and tags that contradict the document lines', () => {
    const report = analysis();
    (report.features[0].userStories[0] as any).acceptanceCriteriaEvidence[1] = { ref: 'AC-2', tags: ['UI', 'MAGIC'] };
    normalizeCriteriaEvidence(report, DOCUMENT);
    const warnings = verifyCriteriaEvidence(report, DOCUMENT);
    expect(warnings).toEqual([
      expect.stringMatching(/AC-2 uses tag\(s\) \[MAGIC\] the legend does not define/),
      expect.stringMatching(/AC-2 is tagged \[UI\], but the document lines with its wording are tagged \[UI-SIM\]/),
    ]);
    expect(verifyCriteriaEvidence(analysis(), 'no legend here')).toEqual([]);
  });
});

describe('Agent 01 schema — evidence entries', () => {
  const valid = () => ({ features: [{ id: 'F-01', name: 'Login', userStories: [{ id: 'US-01', title: 'Sign in', acceptanceCriteria: ['[@functional] a', '[@functional] b'] }] }] });

  it('accepts evidence entries that name existing criteria and rejects the rest', () => {
    const raw: any = valid();
    raw.features[0].userStories[0].acceptanceCriteriaEvidence = [{ ref: 'AC-1', tags: ['UI'] }, { ref: 'AC-2', tags: ['CODE'] }];
    expect(validateAnalysisSchema(raw)).toEqual([]);
    raw.features[0].userStories[0].acceptanceCriteriaEvidence = [{ ref: 'AC-3', tags: ['UI'] }, { ref: 'AC-1', tags: 'UI' }, { ref: 'AC-1', tags: ['UI'] }];
    expect(validateAnalysisSchema(raw)).toEqual([
      expect.stringMatching(/acceptanceCriteriaEvidence\[1\]\.tags must be a list of tags/),
      expect.stringMatching(/names AC-3, but the story has 2 acceptance criteria/),
      expect.stringMatching(/lists AC-1 more than once/),
    ]);
  });

  it('checks business-rule evidence against the rules the story lists', () => {
    const raw: any = valid();
    raw.features[0].userStories[0].businessRules = ['Tokens live 24 hours.', 'No lockout exists.'];
    raw.features[0].userStories[0].acceptanceCriteriaEvidence = [{ ref: 'AC-1', tags: ['UI'] }, { ref: 'AC-2', tags: ['UI'] }];
    expect(validateAnalysisSchema(raw, { requireEvidence: true })).toEqual([expect.stringMatching(/businessRulesEvidence has no entry for BR-1, BR-2/)]);
    raw.features[0].userStories[0].businessRulesEvidence = [{ ref: 'BR-1', tags: ['CODE'] }, { ref: 'BR-3', tags: ['CODE'] }];
    expect(validateAnalysisSchema(raw, { requireEvidence: true })).toEqual([
      expect.stringMatching(/businessRulesEvidence names BR-3, but the story has 2 business rules/),
      expect.stringMatching(/businessRulesEvidence has no entry for BR-2/),
    ]);
  });

  it('requires an entry per criterion only when the document carries a legend', () => {
    const raw: any = valid();
    expect(validateAnalysisSchema(raw, { requireEvidence: false })).toEqual([]);
    expect(validateAnalysisSchema(raw, { requireEvidence: true })).toEqual([expect.stringMatching(/has no entry for AC-1, AC-2/)]);
    raw.features[0].userStories[0].acceptanceCriteriaEvidence = [{ ref: 'AC-1', tags: ['UI'] }];
    expect(validateAnalysisSchema(raw, { requireEvidence: true })).toEqual([expect.stringMatching(/has no entry for AC-2/)]);
  });
});

describe('Agent 01 guardrails — URLs, deliberate values and clarification links', () => {
  it('rewrites absolute application addresses to paths and leaves other origins alone', () => {
    const report: any = analysis();
    report.features[0].userStories[0].acceptanceCriteria.push('[@functional] The macOS link points to https://cdn.example.net/app.dmg.');
    const warnings = normalizeAutUrls(report, 'https://app.example.test');
    const [story] = report.features[0].userStories;
    expect(story.acceptanceCriteria[3]).toBe('[@functional] The user lands on /dashboard after signing in.');
    expect(story.acceptanceCriteria[4]).toBe('[@functional] The macOS link points to https://cdn.example.net/app.dmg.');
    expect(story.testDataValues[2].value).toBe('/dashboard');
    expect(warnings).toEqual(['URLs: rewrote 2 absolute application address(es) to paths.']);
  });

  it('rewrites nothing without a base URL and says where the addresses are', () => {
    const report: any = analysis();
    const warnings = normalizeAutUrls(report, null);
    expect(report.features[0].userStories[0].acceptanceCriteria[3]).toMatch(/https:\/\/app\.example\.test\/dashboard/);
    expect(warnings).toEqual([expect.stringMatching(/^URLs: US-01 AC-4, US-01 test data "protectedPageUrl" hold an absolute address; no AUT profile base URL/)]);
  });

  it('keeps a deliberately invalid value as a plain input, before redaction can drop it', () => {
    expect(isDeliberateInputName('invalidPassword')).toBe(true);
    expect(isDeliberateInputName('differentPassword')).toBe(true);
    expect(isDeliberateInputName('validPassword')).toBe(false);
    expect(isDeliberateInputName('longLivedToken')).toBe(false);
    const report: any = analysis();
    expect(exposeDeliberateValues(report)).toEqual(['invalidPassword']);
    redactSecrets(report, []);
    const [invalid, valid] = report.features[0].userStories[0].testDataValues;
    expect(invalid).toMatchObject({ sensitive: false, value: 'wrong-pass' });
    expect(valid).toMatchObject({ sensitive: true });
    expect('value' in valid).toBe(false);
  });

  it('links a CLARIFICATION value to the clarification whose answer supplied it', () => {
    const report: any = analysis();
    const linked = linkClarificationValues(report, [
      { id: 'clq_1', question: 'Which URL requires authentication?', answer: 'Use https://app.example.test/dashboard' },
      { id: 'clq_2', question: 'Other', answer: 'nothing' },
    ]);
    expect(linked).toBe(1);
    expect(report.features[0].userStories[0].testDataValues[2].clarificationId).toBe('clq_1');
    expect(report.features[0].userStories[0].testDataValues[0].clarificationId).toBeUndefined();
  });
});

describe('Agent 01 eval scoring — observability and absolute URLs', () => {
  it('scores labelled criteria by keywords and the observability recorded for them', () => {
    const report: any = analysis();
    normalizeCriteriaEvidence(report, DOCUMENT);
    expect(scoreObservability(report, [
      { ref: 'empty-body', all: ['empty response from server'], observability: 'UI_SIMULATED' },
      { ref: 'site', all: ['/site/'], observability: 'CODE_ONLY' },
      { ref: 'banner', all: ['login failed'], observability: 'UI_SIMULATED' },
      { ref: 'missing', all: ['no such criterion'], observability: 'UI' },
    ])).toEqual({ matched: ['empty-body', 'site'], missed: ['banner', 'missing'] });
  });

  it('counts absolute addresses on the application origin and nothing else', () => {
    const report: any = analysis();
    expect(absoluteAutUrlsIn(report, 'https://app.example.test')).toEqual(['https://app.example.test/dashboard']);
    expect(absoluteAutUrlsIn(report, 'https://other.example.test')).toEqual([]);
    expect(absoluteAutUrlsIn(report, undefined)).toEqual([]);
  });
});
