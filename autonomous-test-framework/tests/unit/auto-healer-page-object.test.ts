/**
 * @fileoverview Unit tests for healing a page-object locator: reading the failed page from Playwright's snapshot,
 * finding and replacing one locator of a page object, the heal itself (remembered, by rule, by the model — always
 * grounded in the page), sharing one heal between the tests that failed on it, and writing and putting back.
 * The model is scripted and files are held in memory.
 */

import * as path from 'path';
import { healFurther, healsRecordedIn, mergeRound, toFinalFailure, withHealing } from '../../agents/07-test-runner/healing';
import {
  applyProposals, claimSharedEdits, hasChange, revertHeals,
} from '../../core/auto-healer/applyHeals';
import { HEAL_SCOPE, HEAL_STATUS, HEAL_STRATEGY } from '../../core/auto-healer/constants';
import { HealingSession } from '../../core/auto-healer/HealingSession';
import {
  assertsAbsence, locateMember, membersForLocator, parseLocator, referencesMember, renderLocator, replaceMemberLocator,
} from '../../core/auto-healer/pageObjectLocator';
import {
  countMatches, elementList, parseSnapshot, snapshotAttachment,
} from '../../core/auto-healer/pageSnapshot';
import { failingLocator } from '../../core/auto-healer/strategies';
import {
  FinalFailure, HealChatFn, HealDeps, HealProposal, PageObjectEdit,
} from '../../core/auto-healer/types';

const ROOT = path.resolve('/repo');
const SPEC_FILE = path.join(ROOT, 'tests/projects/app/specs/Leads.spec.ts');
const PAGE_FILE = path.join(ROOT, 'tests/projects/app/pages/LeadsPage.ts');
const SNAPSHOT_FILE = path.join(ROOT, 'reports/attachments/t1/error-context.md');

const SEARCH_BEFORE = 'this.page.getByRole("textbox", { name: "Search leads", exact: true })';
const SEARCH_AFTER = 'this.page.getByRole("searchbox", { name: "Search leads", exact: true })';
const ADD_BEFORE = 'this.page.getByRole("button", { name: "Add a lead", exact: true })';
const ADD_AFTER = 'this.page.getByRole("button", { name: "Add lead", exact: true })';

const PAGE = `import { Page, Locator } from '@playwright/test';

export class LeadsPage {
  constructor(private readonly page: Page) {}

  async open(): Promise<void> {
    await this.page.goto("/leads");
  }

  /** The search field. */
  get searchInput(): Locator {
    return ${SEARCH_BEFORE};
  }

  get addButton(): Locator {
    return ${ADD_BEFORE};
  }

  get removedBanner(): Locator {
    return this.page.getByRole("button", { name: "Old banner", exact: true });
  }

  get rows(): Locator {
    return this.page.locator("table tr");
  }
}
`;

const SPEC = `import { test, expect } from '@playwright/test';
import { LeadsPage } from '../pages/LeadsPage';

test("[TC-001] Search narrows the list", async ({ featurePage }) => {
  await featurePage.searchInput.fill('one');
  await expect(featurePage.rows).toHaveCount(1);
});

test("[TC-002] Search then add", async ({ featurePage }) => {
  await featurePage.searchInput.fill('two');
  await featurePage.addButton.click();
});

test("[TC-003] Add opens the panel", async ({ featurePage }) => {
  await featurePage.addButton.click();
  await expect(featurePage.removedBanner).toBeHidden();
});
`;

const SNAPSHOT = `# Test info

- Name: a test

# Page snapshot

\`\`\`yaml
- main [ref=e1]:
  - heading "Leads" [level=1] [ref=e2]
  - button "Add lead" [ref=e3] [cursor=pointer]:
    - img
    - text: Add lead
  - searchbox "Search leads" [ref=e4]
  - 'button "Sort: Recently updated" [ref=e5] [cursor=pointer]':
    - generic [ref=e6]: "Sort: Recently updated"
  - button "Call" [ref=e7]
  - button "Call" [ref=e8]
  - generic "Mobile app offline" [ref=e9]:
    - text: Offline
  - paragraph [ref=e10]: 2 leads
  - link "Docs" [ref=e11] [cursor=pointer]:
    - /url: /docs
  - heading "Search leads help" [level=2] [ref=e12]
\`\`\`

# Test source
`;

const notFound = (locator: string) => `TimeoutError: locator.click: Timeout 10000ms exceeded.\nCall log:\n  - waiting for ${locator}`;
const SEARCH_BROKEN = "getByRole('textbox', { name: 'Search leads', exact: true })";
const ADD_BROKEN = "getByRole('button', { name: 'Add a lead', exact: true })";
const BANNER_BROKEN = "getByRole('button', { name: 'Old banner', exact: true })";

const failure = (tcKey: string, locator: string, extra: Partial<FinalFailure> = {}): FinalFailure => ({
  tcKey, title: `[${tcKey}] a test`, specFile: SPEC_FILE, project: 'chromium', error: { message: notFound(locator) }, snapshotFile: SNAPSHOT_FILE, ...extra,
});

const deps = (chat: HealChatFn, overrides: { knownSelectors?: Record<string, string>; files?: Record<string, string> } = {}): HealDeps => {
  const files: Record<string, string> = {
    [SPEC_FILE]: SPEC, [PAGE_FILE]: PAGE, [SNAPSHOT_FILE]: SNAPSHOT, ...overrides.files,
  };
  return {
    chat,
    skill: 'healing skill',
    memory: { knownSelectors: overrides.knownSelectors || {}, findSimilarHealings: jest.fn(async () => []) },
    readFile: (file: string) => {
      if (files[file] === undefined) throw new Error(`no such file ${file}`);
      return files[file];
    },
  };
};

const settle = (session: HealingSession) => session.settle(5000);
const searchEdit: PageObjectEdit = {
  file: PAGE_FILE, member: 'searchInput', before: SEARCH_BEFORE, after: SEARCH_AFTER,
};
const addEdit: PageObjectEdit = {
  file: PAGE_FILE, member: 'addButton', before: ADD_BEFORE, after: ADD_AFTER,
};

describe('page snapshot — the page as it stood when the test failed', () => {
  const nodes = parseSnapshot(SNAPSHOT);

  it('reads each element with its role, name and text, and leaves out what is not an element', () => {
    expect(nodes.map((node) => node.role)).not.toContain('url');
    expect(nodes).toContainEqual(expect.objectContaining({ role: 'searchbox', name: 'Search leads' }));
    expect(nodes).toContainEqual(expect.objectContaining({ role: 'button', name: 'Sort: Recently updated' }));
    expect(nodes).toContainEqual(expect.objectContaining({ role: 'generic', text: 'Sort: Recently updated' }));
    expect(nodes).toContainEqual(expect.objectContaining({ role: 'text', text: 'Offline' }));
    expect(nodes).toContainEqual(expect.objectContaining({ role: 'paragraph', text: '2 leads' }));
    expect(parseSnapshot('no snapshot here')).toEqual([]);
  });

  it('counts the elements a locator would find, exactly or loosely as the locator asks', () => {
    expect(countMatches(nodes, { kind: 'role', role: 'searchbox', name: 'Search leads', exact: true })).toBe(1);
    expect(countMatches(nodes, { kind: 'role', role: 'textbox', name: 'Search leads', exact: true })).toBe(0);
    expect(countMatches(nodes, { kind: 'role', role: 'button', name: 'Call', exact: true })).toBe(2);
    expect(countMatches(nodes, { kind: 'role', role: 'heading', name: 'search leads', exact: false })).toBe(1);
    expect(countMatches(nodes, { kind: 'role', role: 'heading', name: 'search leads', exact: true })).toBe(0);
    expect(countMatches(nodes, { kind: 'text', text: 'Offline', exact: true })).toBe(1);
    expect(countMatches(nodes, { kind: 'text', text: 'Add lead', exact: true })).toBe(1);
    expect(countMatches(nodes, { kind: 'text', text: 'Docs', exact: true })).toBe(1);
  });

  it('lists the elements for the model, marking those that read alike', () => {
    const list = elementList(nodes);
    expect(list).toContain('button "Add lead"');
    expect(list).toContain('button "Call" ×2');
    expect(list).not.toContain('ref=');
    expect(elementList(nodes, 40).split('\n').length).toBeLessThan(list.split('\n').length);
  });

  it('finds the snapshot among the attachments of an attempt', () => {
    expect(snapshotAttachment([{ name: 'screenshot', path: 'a.png' }, { name: 'error-context', path: 'ctx.md' }])).toBe('ctx.md');
    expect(snapshotAttachment([{ name: 'screenshot', path: 'a.png' }])).toBeNull();
    expect(snapshotAttachment(undefined)).toBeNull();
  });
});

describe('page-object locator — one getter', () => {
  it('reads a locator it can check, and refuses every other form', () => {
    expect(parseLocator(SEARCH_BROKEN)).toEqual({
      kind: 'role', role: 'textbox', name: 'Search leads', exact: true,
    });
    expect(parseLocator("getByRole('button', { name: 'Save' })")).toEqual({
      kind: 'role', role: 'button', name: 'Save', exact: false,
    });
    expect(parseLocator("getByText('It\\'s done', { exact: true })")).toEqual({ kind: 'text', text: "It's done", exact: true });
    expect(parseLocator("locator('div.x')")).toBeNull();
    expect(parseLocator("getByRole('button', { name: /save/i })")).toBeNull();
    expect(parseLocator("getByRole('heading', { name: 'A', level: 2 })")).toBeNull();
    expect(parseLocator("getByRole('dialog').getByRole('button', { name: 'A' })")).toBeNull();
  });

  it('writes a locator as a page object holds it and as Playwright prints it', () => {
    const locator = parseLocator("getByRole('button', { name: 'It\\'s \"on\"', exact: true })")!;
    expect(renderLocator(locator, '"')).toBe('getByRole("button", { name: "It\'s \\"on\\"", exact: true })');
    expect(parseLocator(renderLocator(locator, "'"))).toEqual(locator);
    expect(renderLocator({ kind: 'text', text: 'Offline', exact: true }, "'")).toBe("getByText('Offline', { exact: true })");
  });

  it('finds the getter that returns the locator a failure names, whatever the quotes', () => {
    expect(membersForLocator(PAGE, SEARCH_BROKEN).map((member) => member.member)).toEqual(['searchInput']);
    expect(membersForLocator(PAGE, SEARCH_BROKEN)[0].text).toBe(SEARCH_BEFORE);
    expect(membersForLocator(PAGE, "getByRole('textbox', { name: 'Search leads' })")).toEqual([]);
    expect(membersForLocator(PAGE, "locator('table tr')").map((member) => member.member)).toEqual(['rows']);
    expect(membersForLocator('this is not { code', SEARCH_BROKEN)).toEqual([]);
  });

  it('replaces that expression and leaves every other character of the file as it was', () => {
    const replaced = replaceMemberLocator(PAGE, 'searchInput', SEARCH_BEFORE, SEARCH_AFTER) as string;
    expect(replaced).toBe(PAGE.replace(SEARCH_BEFORE, SEARCH_AFTER));
    expect(locateMember(replaced, 'searchInput')?.text).toBe(SEARCH_AFTER);
    expect(replaceMemberLocator(replaced, 'searchInput', SEARCH_AFTER, SEARCH_BEFORE)).toBe(PAGE);
  });

  it('refuses a getter that reads otherwise by now, an unknown getter, and a replacement that does not parse', () => {
    expect(replaceMemberLocator(PAGE, 'searchInput', ADD_BEFORE, SEARCH_AFTER)).toBeNull();
    expect(replaceMemberLocator(PAGE, 'noSuchMember', SEARCH_BEFORE, SEARCH_AFTER)).toBeNull();
    expect(replaceMemberLocator(PAGE, 'searchInput', SEARCH_BEFORE, 'this.page.getByRole("x"); } get smuggled() { return 1')).toBeNull();
  });

  it('tells a member from one whose name merely starts the same, and sees a claim of absence', () => {
    expect(referencesMember('await featurePage.addButton.click();', 'addButton')).toBe(true);
    expect(referencesMember('await featurePage.addButtonLabel.click();', 'addButton')).toBe(false);
    expect(assertsAbsence(SPEC, 'removedBanner')).toBe(true);
    expect(assertsAbsence('await expect(featurePage.toast).not.toBeVisible();', 'toast')).toBe(true);
    expect(assertsAbsence('await expect(featurePage.rows).toHaveCount(0);', 'rows')).toBe(true);
    expect(assertsAbsence(SPEC, 'addButton')).toBe(false);
  });
});

describe('healing session — a page-object locator', () => {
  it('heals a locator whose element kept its name under another role, without asking the model', async () => {
    const chat = jest.fn(async () => 'never asked');
    const session = new HealingSession(deps(chat));
    session.offer(failure('TC-001', SEARCH_BROKEN));

    expect(await settle(session)).toEqual([expect.objectContaining({
      tcKey: 'TC-001',
      status: HEAL_STATUS.PROPOSED,
      strategyUsed: HEAL_STRATEGY.PAGE_OBJECT_LOCATOR,
      pageObjectEdits: [searchEdit],
      selectorFixed: { broken: SEARCH_BROKEN, healed: "getByRole('searchbox', { name: 'Search leads', exact: true })" },
    })]);
    expect(chat).not.toHaveBeenCalled();
  });

  it('takes a name that changed only its letter case as the same name, under the same role or another', async () => {
    const sortBroken = "getByRole('button', { name: 'Newest First', exact: true })";
    const page = PAGE.replace(ADD_BEFORE, 'this.page.getByRole("button", { name: "Newest First", exact: true })');
    const healedTo = async (shown: string) => {
      const chat = jest.fn(async () => 'NONE');
      const session = new HealingSession(deps(chat, { files: { [PAGE_FILE]: page, [SNAPSHOT_FILE]: SNAPSHOT.replace('button "Call" [ref=e7]', shown) } }));
      session.offer(failure('TC-003', sortBroken));
      const [proposal] = await settle(session);
      return { after: proposal.pageObjectEdits?.[0].after, asked: chat.mock.calls.length > 0 };
    };

    expect(await healedTo('menuitemradio "Newest first" [ref=e7]')).toEqual({ after: 'this.page.getByRole("menuitemradio", { name: "Newest first", exact: true })', asked: false });
    expect(await healedTo('button "Newest first" [ref=e7]')).toEqual({ after: 'this.page.getByRole("button", { name: "Newest first", exact: true })', asked: false });
    // Content is not a control, and two elements that differ in case alone settle nothing: the model is asked
    expect(await healedTo('heading "Newest first" [ref=e7]')).toEqual({ after: undefined, asked: true });
    expect(await healedTo('button "Newest first" [ref=e7]\n  - button "NEWEST FIRST" [ref=e70]')).toEqual({ after: undefined, asked: true });
  });

  it('asks the model for a renamed element and takes its answer only when the page shows exactly one', async () => {
    const chat = jest.fn(async () => "The button was renamed.\ngetByRole('button', { name: 'Add lead', exact: true })");
    const session = new HealingSession(deps(chat));
    session.offer(failure('TC-003', ADD_BROKEN));

    const [proposal] = await settle(session);
    expect(proposal).toEqual(expect.objectContaining({ status: HEAL_STATUS.PROPOSED, pageObjectEdits: [addEdit] }));
    expect(proposal.diff).toBeUndefined();
    const prompt = (chat.mock.calls[0] as any)[0][1].content as string;
    expect(prompt).toContain('Page-object member: addButton');
    expect(prompt).toContain('button "Add lead"');
    expect(prompt).toContain('button "Call" ×2');
  });

  it.each([
    ['an element that reads like another', "getByRole('button', { name: 'Call', exact: true })"],
    ['an element the page does not show', "getByRole('button', { name: 'Create lead', exact: true })"],
    ['a locator that is not exact', "getByRole('button', { name: 'Add lead' })"],
    ['a locator it cannot check', "locator('button.add')"],
    ['no element at all', 'NONE'],
  ])('writes nothing to the page object when the model names %s', async (_what, reply) => {
    // The second answer is for the body heal the session falls back to; it changes nothing
    const chat = jest.fn().mockResolvedValueOnce(reply).mockResolvedValue('');
    const session = new HealingSession(deps(chat as unknown as HealChatFn));
    session.offer(failure('TC-003', ADD_BROKEN));

    const [proposal] = await settle(session);
    expect(proposal.pageObjectEdits).toBeUndefined();
    expect(proposal.status).toBe(HEAL_STATUS.NO_FIX);
  });

  it('works a shared locator out once, and does not let the tests that share it use the cap up', async () => {
    const chat = jest.fn(async () => "getByRole('button', { name: 'Add lead', exact: true })");
    const session = new HealingSession(deps(chat), { MAX_TESTS: 1, LLM_CONCURRENCY: 2 });
    session.offer(failure('TC-002', ADD_BROKEN));
    session.offer(failure('TC-003', ADD_BROKEN));
    session.offer(failure('TC-001', SEARCH_BROKEN));

    const proposals = await settle(session);
    expect(proposals.map((p) => p.status)).toEqual([HEAL_STATUS.PROPOSED, HEAL_STATUS.PROPOSED, HEAL_STATUS.CAP_REACHED]);
    expect(proposals[0].pageObjectEdits?.[0]).toEqual(addEdit);
    expect(proposals[1].pageObjectEdits).toEqual([addEdit]);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('heals with it the other stale locators of the test that the same page settles by rule', async () => {
    const chat = jest.fn(async () => "getByRole('button', { name: 'Add lead', exact: true })");
    const session = new HealingSession(deps(chat));
    // TC-002 fails on the Add button; the search field it also reads kept its name under another role
    session.offer(failure('TC-002', ADD_BROKEN));
    // TC-003 reads a member it asserts hidden: that one is never pointed at an element
    session.offer(failure('TC-003', ADD_BROKEN));

    const [second, third] = await settle(session);
    expect(second.pageObjectEdits).toEqual([addEdit, searchEdit]);
    expect(second.description).toContain('with it, the same name under another role: searchInput');
    expect(third.pageObjectEdits).toEqual([addEdit]);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('prefers a replacement an earlier heal confirmed, while the page still shows it', async () => {
    const chat = jest.fn(async () => '');
    const remembered = { [ADD_BROKEN]: "getByRole('button', { name: 'Add lead', exact: true })" };
    const session = new HealingSession(deps(chat, { knownSelectors: remembered }));
    session.offer(failure('TC-003', ADD_BROKEN));

    expect((await settle(session))[0]).toEqual(expect.objectContaining({ status: HEAL_STATUS.PROPOSED, pageObjectEdits: [addEdit], description: expect.stringContaining('earlier heal') }));
    expect(chat).not.toHaveBeenCalled();
  });

  it('never points a member at an element when a test asserts that element absent', async () => {
    const chat = jest.fn().mockResolvedValueOnce("getByRole('button', { name: 'Add lead', exact: true })").mockResolvedValue('');
    const session = new HealingSession(deps(chat as unknown as HealChatFn));
    session.offer(failure('TC-003', BANNER_BROKEN));

    expect((await settle(session))[0].pageObjectEdits).toBeUndefined();
  });

  it('leaves a locator alone when the page shows its element, or when there is no snapshot of the page', async () => {
    const shown = SNAPSHOT.replace('searchbox "Search leads"', 'textbox "Search leads"');
    const present = new HealingSession(deps(async () => '', { files: { [SNAPSHOT_FILE]: shown } }));
    present.offer(failure('TC-001', SEARCH_BROKEN));
    expect((await settle(present))[0]).toEqual(expect.objectContaining({ status: HEAL_STATUS.NO_FIX }));

    const blind = new HealingSession(deps(async () => ''));
    blind.offer(failure('TC-001', SEARCH_BROKEN, { snapshotFile: null }));
    expect((await settle(blind))[0].pageObjectEdits).toBeUndefined();
  });

  it('heals nothing but page-object locators when that is all the session may change', async () => {
    const chat = jest.fn(async () => 'await featurePage.open();');
    const session = new HealingSession(deps(chat), { MAX_TESTS: 10, LLM_CONCURRENCY: 2 }, HEAL_SCOPE.PAGE_OBJECTS);
    session.offer(failure('TC-001', SEARCH_BROKEN));
    session.offer(failure('TC-002', "locator('table tr')"));

    const proposals = await settle(session);
    expect(proposals[0]).toEqual(expect.objectContaining({ status: HEAL_STATUS.PROPOSED, pageObjectEdits: [searchEdit] }));
    expect(proposals[1]).toEqual(expect.objectContaining({ status: HEAL_STATUS.NO_FIX, reason: expect.stringContaining('still fails') }));
    expect(proposals[1].diff).toBeUndefined();
  });
});

describe('healing session — an element with no role, and one that reads like another', () => {
  const PAGE_2 = `import { Page, Locator } from '@playwright/test';

export class AssignPage {
  constructor(private readonly page: Page) {}

  get assigneeOption(): Locator {
    return this.page.getByRole("button", { name: "Bikash", exact: true });
  }

  get emptyHeading(): Locator {
    return this.page.getByRole("heading", { name: "No leads found", exact: true });
  }
}
`;
  const SPEC_2 = `import { test, expect } from '@playwright/test';
import { AssignPage } from '../pages/LeadsPage';

test("[TC-001] Reassigning picks a team member", async ({ featurePage }) => {
  await featurePage.assigneeOption.click();
});

test("[TC-002] An empty stage says so", async ({ featurePage }) => {
  await expect(featurePage.emptyHeading).toBeVisible();
});
`;
  const SNAPSHOT_2 = `# Page snapshot

\`\`\`yaml
- main:
  - paragraph: Bikash
  - generic: No leads found
- dialog "Assign lead":
  - heading "Assign lead" [level=2]
  - list:
    - listitem:
      - generic: Bikash
    - listitem:
      - generic: Bikash Profile
  - button "Assign"
\`\`\`
`;
  const OPTION_BROKEN = "getByRole('button', { name: 'Bikash', exact: true })";
  const EMPTY_BROKEN = "getByRole('heading', { name: 'No leads found', exact: true })";
  const files = { [SPEC_FILE]: SPEC_2, [PAGE_FILE]: PAGE_2, [SNAPSHOT_FILE]: SNAPSHOT_2 };
  const nodes = parseSnapshot(SNAPSHOT_2);
  const inDialog = { role: 'dialog', name: 'Assign lead' };

  it('reads and writes a locator inside a named container, and a chain of locators from a failure', () => {
    const scoped = "getByRole('dialog', { name: 'Assign lead', exact: true }).getByText('Bikash', { exact: true })";
    expect(parseLocator(scoped)).toEqual({
      kind: 'text', text: 'Bikash', exact: true, within: inDialog,
    });
    expect(renderLocator(parseLocator(scoped)!, "'")).toBe(scoped);
    expect(renderLocator(parseLocator(scoped)!, '"')).toBe('getByRole("dialog", { name: "Assign lead", exact: true }).getByText("Bikash", { exact: true })');
    expect(parseLocator("getByRole('dialog', { name: 'Assign lead' }).getByText('Bikash', { exact: true })")).toBeNull();
    expect(failingLocator(notFound(scoped))).toBe(scoped);
  });

  it('counts inside the container only, and nothing when the page has no such container', () => {
    expect(countMatches(nodes, { kind: 'text', text: 'Bikash', exact: true })).toBe(2);
    expect(countMatches(nodes, {
      kind: 'text', text: 'Bikash', exact: true, within: inDialog,
    })).toBe(1);
    expect(countMatches(nodes, {
      kind: 'role', role: 'button', name: 'Assign', exact: true, within: inDialog,
    })).toBe(1);
    expect(countMatches(nodes, {
      kind: 'text', text: 'Bikash', exact: true, within: { role: 'dialog', name: 'Another dialog' },
    })).toBe(0);
  });

  it('lists a role-less element as text, with the container it sits in', () => {
    const list = elementList(nodes);
    expect(list).toContain('text "No leads found"');
    expect(list).toContain('text "Bikash" — in dialog "Assign lead"');
    expect(list).toContain('paragraph "Bikash"');
    expect(list).not.toContain('generic');
  });

  it('finds a role-less element by its text, even when the model copies the placeholder role', async () => {
    for (const reply of ["getByText('No leads found', { exact: true })", "getByRole('generic', { name: 'No leads found', exact: true })"]) {
      const session = new HealingSession(deps(async () => reply, { files }));
      session.offer(failure('TC-002', EMPTY_BROKEN));
      // eslint-disable-next-line no-await-in-loop -- two independent sessions
      expect((await settle(session))[0].pageObjectEdits).toEqual([expect.objectContaining({ member: 'emptyHeading', after: 'this.page.getByText("No leads found", { exact: true })' })]);
    }
  });

  it('takes an element that reads like another only inside its container, and says why an answer was not taken', async () => {
    const info = jest.fn();
    const unscoped = new HealingSession({ ...deps(jest.fn().mockResolvedValueOnce("getByText('Bikash', { exact: true })").mockResolvedValue('') as unknown as HealChatFn, { files }), logger: { info } });
    unscoped.offer(failure('TC-001', OPTION_BROKEN));
    expect((await settle(unscoped))[0].pageObjectEdits).toBeUndefined();
    expect(info).toHaveBeenCalledWith('Locator the model named was not taken', expect.objectContaining({ member: 'assigneeOption', found: 2 }));

    const scoped = new HealingSession(deps(async () => "getByRole('dialog', { name: 'Assign lead', exact: true }).getByText('Bikash', { exact: true })", { files }));
    scoped.offer(failure('TC-001', OPTION_BROKEN));
    expect((await settle(scoped))[0]).toEqual(expect.objectContaining({
      status: HEAL_STATUS.PROPOSED,
      pageObjectEdits: [expect.objectContaining({ member: 'assigneeOption', after: 'this.page.getByRole("dialog", { name: "Assign lead", exact: true }).getByText("Bikash", { exact: true })' })],
    }));
  });
});

describe('page-object heals — writing, sharing and putting back', () => {
  const proposal = (tcKey: string, edits: PageObjectEdit[], status: HealProposal['status'] = HEAL_STATUS.PROPOSED): HealProposal => ({
    tcKey, title: tcKey, specFile: SPEC_FILE, projects: ['chromium'], status, errorMessage: notFound(SEARCH_BROKEN), strategyUsed: HEAL_STRATEGY.PAGE_OBJECT_LOCATOR, pageObjectEdits: edits,
  });
  const memoryFiles = (page = PAGE) => {
    const state: Record<string, string> = { [SPEC_FILE]: SPEC, [PAGE_FILE]: page };
    const writes: string[] = [];
    return {
      state,
      writes,
      files: { read: (file: string) => state[file], write: (file: string, next: string) => { state[file] = next; writes.push(file); } },
    };
  };
  const BOTH_HEALED = PAGE.replace(SEARCH_BEFORE, SEARCH_AFTER).replace(ADD_BEFORE, ADD_AFTER);

  it('writes a shared locator once, for every test that failed on it', () => {
    const { state, writes, files } = memoryFiles();
    const heals = [proposal('TC-001', [searchEdit]), proposal('TC-002', [searchEdit]), proposal('TC-003', [addEdit])];

    expect(hasChange(heals[0])).toBe(true);
    expect(applyProposals(heals, files).map((p) => p.tcKey)).toEqual(['TC-001', 'TC-002', 'TC-003']);
    expect(heals.map((p) => p.status)).toEqual([HEAL_STATUS.APPLIED, HEAL_STATUS.APPLIED, HEAL_STATUS.APPLIED]);
    expect(writes).toEqual([PAGE_FILE]);
    expect(state[PAGE_FILE]).toBe(BOTH_HEALED);
    expect(state[SPEC_FILE]).toBe(SPEC);
  });

  it('does not write a locator that changed since it was analysed', () => {
    const edited = PAGE.replace(SEARCH_BEFORE, 'this.page.getByTestId("search")');
    const { state, writes, files } = memoryFiles(edited);
    const heals = [proposal('TC-001', [searchEdit])];

    expect(applyProposals(heals, files)).toEqual([]);
    expect(heals[0]).toEqual(expect.objectContaining({ status: HEAL_STATUS.STALE, reason: expect.stringContaining('page object changed') }));
    expect(writes).toEqual([]);
    expect(state[PAGE_FILE]).toBe(edited);
  });

  it('puts back the locators of a heal that cannot be written whole', () => {
    const edited = PAGE.replace(ADD_BEFORE, 'this.page.getByTestId("add")');
    const { state, files } = memoryFiles(edited);
    const heals = [proposal('TC-002', [searchEdit, addEdit])];

    expect(applyProposals(heals, files)).toEqual([]);
    expect(heals[0].status).toBe(HEAL_STATUS.STALE);
    expect(state[PAGE_FILE]).toBe(edited);
  });

  it('keeps a locator a passing test relies on when the test it was healed for is put back', () => {
    const { state, files } = memoryFiles();
    const heals = [proposal('TC-001', [searchEdit]), proposal('TC-002', [searchEdit]), proposal('TC-003', [addEdit])];
    applyProposals(heals, files);
    Object.assign(heals[0], { status: HEAL_STATUS.VERIFIED });
    Object.assign(heals[1], { status: HEAL_STATUS.VERIFY_FAILED });
    Object.assign(heals[2], { status: HEAL_STATUS.VERIFY_FAILED });

    const kept = heals.filter((p) => p.status === HEAL_STATUS.VERIFIED).flatMap((p) => p.pageObjectEdits || []);
    expect(revertHeals([heals[1], heals[2]], files, kept)).toEqual(['TC-003']);
    expect(state[PAGE_FILE]).toBe(PAGE.replace(SEARCH_BEFORE, SEARCH_AFTER));

    expect(revertHeals([heals[0]], files)).toEqual(['TC-001']);
    expect(state[PAGE_FILE]).toBe(PAGE);
  });

  it('credits a passing test with a locator it reads further down, healed for another test', () => {
    const { state, files } = memoryFiles();
    // TC-002 failed on the search field; the Add button it clicks next was healed for TC-003, which did not pass
    const heals = [proposal('TC-002', [searchEdit]), proposal('TC-003', [addEdit])];
    applyProposals(heals, files);
    Object.assign(heals[0], { status: HEAL_STATUS.VERIFIED });
    Object.assign(heals[1], { status: HEAL_STATUS.VERIFY_FAILED });

    claimSharedEdits(heals, files);
    expect(heals[0].pageObjectEdits).toEqual([searchEdit, addEdit]);
    expect(revertHeals([heals[1]], files, heals[0].pageObjectEdits)).toEqual([]);
    expect(state[PAGE_FILE]).toBe(BOTH_HEALED);
  });

  it('does not put back a locator someone edited after the heal', () => {
    const { state, files } = memoryFiles();
    const heals = [proposal('TC-001', [searchEdit])];
    applyProposals(heals, files);
    state[PAGE_FILE] = state[PAGE_FILE].replace('"searchbox"', '"combobox"');
    const edited = state[PAGE_FILE];

    expect(revertHeals(heals, files)).toEqual([]);
    expect(state[PAGE_FILE]).toBe(edited);
  });

  it('takes a locator healed twice in one run back through each step', () => {
    const { state, files } = memoryFiles();
    const second: PageObjectEdit = { ...addEdit, before: ADD_AFTER, after: 'this.page.getByRole("link", { name: "Add lead", exact: true })' };
    const heals = [proposal('TC-003', [addEdit])];
    applyProposals(heals, files);
    const later = [proposal('TC-003', [second])];
    applyProposals(later, files);
    mergeRound(heals, later);

    expect(heals[0].pageObjectEdits).toEqual([addEdit, second]);
    expect(revertHeals(heals, files)).toEqual(['TC-003']);
    expect(state[PAGE_FILE]).toBe(PAGE);
  });
});

describe('Test Runner healing — page-object heals in the run', () => {
  const verifyTest = (tcKey: string, status: string, message?: string) => ({
    tcKey, status, project: 'chromium', location: { file: 'Leads.spec.ts' }, error: message ? { message } : null, errorContext: SNAPSHOT_FILE,
  });
  const applied = (tcKey: string, edits: PageObjectEdit[]): HealProposal => ({
    tcKey, title: `[${tcKey}] a test`, specFile: SPEC_FILE, projects: ['chromium'], status: HEAL_STATUS.APPLIED, errorMessage: notFound(SEARCH_BROKEN), strategyUsed: HEAL_STRATEGY.PAGE_OBJECT_LOCATOR, description: 'first', pageObjectEdits: edits,
  });

  it('takes the page snapshot of a failure from the progress stream', () => {
    const event = {
      t: 'test', final: true, filePath: SPEC_FILE, tcKey: 'TC-001', title: 't', error: { message: 'boom' }, snapshot: SNAPSHOT_FILE,
    };
    expect(toFinalFailure(event)?.snapshotFile).toBe(SNAPSHOT_FILE);
    expect(toFinalFailure({ ...event, snapshot: undefined })?.snapshotFile).toBeNull();
  });

  it('looks again at a test that got past its healed locator and stopped at the next stale one', async () => {
    const searchHealed = PAGE.replace(SEARCH_BEFORE, SEARCH_AFTER);
    const chat = jest.fn(async () => "getByRole('button', { name: 'Add lead', exact: true })");
    const heals = [applied('TC-001', [searchEdit]), applied('TC-002', [searchEdit])];
    const verifyTests = [verifyTest('TC-001', 'passed'), verifyTest('TC-002', 'failed', notFound(ADD_BROKEN))];

    const further = await healFurther(heals, verifyTests, deps(chat, { files: { [PAGE_FILE]: searchHealed } }));
    expect(further).toEqual([expect.objectContaining({ tcKey: 'TC-002', status: HEAL_STATUS.PROPOSED, pageObjectEdits: [addEdit] })]);

    mergeRound(heals, further);
    expect(heals[1].pageObjectEdits).toEqual([searchEdit, addEdit]);
    expect(heals[1].description).toContain('first · ');
    expect(heals[0].pageObjectEdits).toEqual([searchEdit]);
  });

  it('has nothing further to heal when every re-run passed, or failed on something no locator heal fixes', async () => {
    const chat = jest.fn(async () => 'await featurePage.open();');
    const heals = [applied('TC-001', [searchEdit])];

    expect(await healFurther(heals, [verifyTest('TC-001', 'passed')], deps(chat))).toEqual([]);
    expect(await healFurther(heals, [verifyTest('TC-001', 'failed', 'expect(received).toHaveCount(expected)')], deps(chat))).toEqual([]);
    expect(chat).not.toHaveBeenCalled();
  });

  it('records the changed page object with the healed test, so another process can put it back', () => {
    const verified = { ...applied('TC-001', [searchEdit]), status: HEAL_STATUS.VERIFIED };
    const results = withHealing({
      tests: [{ tcKey: 'TC-001', status: 'failed', location: { file: 'Leads.spec.ts' } }], failedTests: [], summary: { total: 1, passed: 0, failed: 1 },
    }, [verified], ROOT);

    expect(results.healedTests[0]).toEqual(expect.objectContaining({
      changedFiles: ['tests/projects/app/pages/LeadsPage.ts'],
      pageObjectEdits: [{ ...searchEdit, file: 'tests/projects/app/pages/LeadsPage.ts' }],
    }));
    expect(healsRecordedIn(results, ROOT)).toEqual([expect.objectContaining({ tcKey: 'TC-001', specFile: SPEC_FILE, pageObjectEdits: [searchEdit] })]);

    const outside = { healedTests: [{ ...results.healedTests[0], pageObjectEdits: [{ ...searchEdit, file: '../../elsewhere/Page.ts' }] }] };
    expect(healsRecordedIn(outside, ROOT)).toEqual([]);
  });
});
