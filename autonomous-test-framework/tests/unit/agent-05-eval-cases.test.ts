import * as fs from 'fs';
import * as path from 'path';

/**
 * Every frozen Agent 05 eval case must load, label every approved test case, and hold no secret-looking value.
 * The nexolvi-new Login case pins the outcome the capability routing and the auth probe are expected to produce.
 */

const ROOT = path.join(__dirname, '..', '..');

interface FrozenCase {
  name: string;
  testCases: Array<{ tcKey: string }>;
  labels: Record<string, { expect: string; expectTags?: string[] }>;
  twins?: string[][];
}

function caseFiles(): string[] {
  const dirs = [path.join(ROOT, 'evals', 'agent05', 'cases'), ...projectEvalDirs()];
  return dirs.flatMap((dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .map((name) => path.join(dir, name, 'case.json'))
    .filter((file) => fs.existsSync(file)));
}

function projectEvalDirs(): string[] {
  const projects = path.join(ROOT, 'projects');
  if (!fs.existsSync(projects)) return [];
  return fs.readdirSync(projects).map((slug) => path.join(projects, slug, 'evals', 'agent05')).filter((dir) => fs.existsSync(dir));
}

const JWT_LIKE = /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/;
const LONG_TOKEN = /\b[A-Za-z0-9+/]{48,}={0,2}\b/;

describe('frozen Agent 05 eval cases', () => {
  const files = caseFiles();

  it('finds at least the shipped cases', () => {
    expect(files.length).toBeGreaterThanOrEqual(3);
  });

  for (const file of files) {
    const relative = path.relative(ROOT, file);
    const text = fs.readFileSync(file, 'utf-8');
    const frozen = JSON.parse(text) as FrozenCase;

    it(`${relative} labels every test case it ships`, () => {
      const keys = frozen.testCases.map((tc) => tc.tcKey);
      expect(keys.length).toBeGreaterThan(0);
      for (const key of keys) expect(frozen.labels[key]?.expect).toBeTruthy();
      for (const twin of frozen.twins || []) for (const key of twin) expect(keys).toContain(key);
    });

    it(`${relative} holds no token-like value`, () => {
      expect(JWT_LIKE.test(text)).toBe(false);
      expect(LONG_TOKEN.test(text)).toBe(false);
    });
  }
});

describe('nexolvi-new Login case', () => {
  const file = path.join(ROOT, 'projects', 'nexolvi-new', 'evals', 'agent05', 'login', 'case.json');
  const frozen = JSON.parse(fs.readFileSync(file, 'utf-8')) as FrozenCase;
  const byExpect = (expect: string) => Object.entries(frozen.labels).filter(([, label]) => label.expect === expect).map(([key]) => key).sort();

  it('routes the nine gateway-shaped scenarios to MANUAL and nothing else', () => {
    expect(byExpect('MANUAL')).toEqual([
      'TC-NEXOLVIADMINPANEL-007', 'TC-NEXOLVIADMINPANEL-008', 'TC-NEXOLVIADMINPANEL-009', 'TC-NEXOLVIADMINPANEL-010',
      'TC-NEXOLVIADMINPANEL-011', 'TC-NEXOLVIADMINPANEL-012', 'TC-NEXOLVIADMINPANEL-015', 'TC-NEXOLVIADMINPANEL-017',
      'TC-NEXOLVIADMINPANEL-029',
    ]);
    for (const key of byExpect('MANUAL')) expect(frozen.labels[key].expectTags).toContain('NETWORK_SIMULATE');
  });

  it('expects the viewport layout case alone to stay NEEDS_CONTEXT, with 22 generated', () => {
    expect(byExpect('NEEDS_CONTEXT')).toEqual(['TC-NEXOLVIADMINPANEL-021']);
    expect(byExpect('GENERATED')).toHaveLength(22);
    expect(byExpect('BLOCKED')).toEqual([]);
  });

  it('keeps the gateway-shape twins together', () => {
    expect(frozen.twins).toEqual([
      ['TC-NEXOLVIADMINPANEL-007', 'TC-NEXOLVIADMINPANEL-008'],
      ['TC-NEXOLVIADMINPANEL-009', 'TC-NEXOLVIADMINPANEL-010', 'TC-NEXOLVIADMINPANEL-011'],
    ]);
  });
});
