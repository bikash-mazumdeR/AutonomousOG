import {
  prepareRequirementText, RequirementTooLargeError, strippedContentWarning,
} from '../../core/requirements/requirementText';

const PNG = `iVBORw0KGgo${'A'.repeat(60000)}=`;

describe('Requirement text — embedded binary is removed, the wording never changes', () => {
  it('leaves a plain document exactly as it is', () => {
    const text = '# Leads\n\nAs a sales agent, I want to add a lead.\n\n- LEAD-01: the form opens';
    const prepared = prepareRequirementText(text);
    expect(prepared.text).toBe(text);
    expect(prepared.removed).toEqual({ count: 0, chars: 0 });
    expect(strippedContentWarning(prepared)).toBeNull();
  });

  it('drops reference-style image data and keeps every line of text around it', () => {
    const text = [
      '# Leads', '', '![][image1]', '', 'As a sales agent, I want to add a lead.', '- LEAD-01: the form opens',
      '', `[image1]: <data:image/png;base64,${PNG}>`, `[image2]: <data:image/jpeg;base64,${PNG}>`, '', '## 9. Acceptance criteria', '- LEAD-24: import works',
    ].join('\n');
    const prepared = prepareRequirementText(text);
    expect(prepared.text).not.toContain('base64');
    expect(prepared.text).toContain('As a sales agent, I want to add a lead.');
    expect(prepared.text).toContain('- LEAD-24: import works');
    expect(prepared.text.length).toBeLessThan(400);
    expect(prepared.removed.count).toBe(2);
    expect(prepared.removed.chars).toBeGreaterThan(120000);
  });

  it('drops inline image data in Markdown and HTML, keeping the alternative text', () => {
    const text = `Before ![Add lead dialog](data:image/png;base64,${PNG}) after.\n<img alt="Filters" src="data:image/png;base64,${PNG}">\nEnd`;
    const prepared = prepareRequirementText(text);
    expect(prepared.text).toBe('Before [image: Add lead dialog] after.\n[image: Filters]\nEnd');
    expect(prepared.removed.count).toBe(2);
  });

  it('tells the reviewer what was removed', () => {
    const prepared = prepareRequirementText(`Text\n[a]: <data:image/png;base64,${PNG}>`);
    expect(strippedContentWarning(prepared)).toMatch(/^Requirement text: 1 embedded image.*removed.*not analysed/);
  });

  it('refuses a document that is still too large, and never shortens it', () => {
    const text = 'word '.repeat(30000);
    expect(() => prepareRequirementText(text, { maxChars: 50000 })).toThrow(RequirementTooLargeError);
    expect(() => prepareRequirementText(text, { maxChars: 50000 })).toThrow(/150,?000 characters.*50,?000/);
  });

  it('measures the size after the binary is gone', () => {
    const text = `Short text\n[a]: <data:image/png;base64,${PNG}>`;
    expect(prepareRequirementText(text, { maxChars: 1000 }).text.trim()).toBe('Short text');
  });
});
