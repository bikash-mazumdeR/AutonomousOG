'use strict';

/**
 * @fileoverview Keeps a heal from changing what a test asserts. A heal may change how a test reaches a state or
 * which locator it reads — never the claim it makes: the matcher and the value it expects. Without this, the
 * quickest "heal" of a test that found a real defect is to expect what the application wrongly shows.
 */

import * as recast from 'recast';
import { parseTypeScript } from '../automation-reviewer/ReviewRules';

const EXPECT = 'expect';

/** Whether a node is `expect(...)`, `expect.poll(...)` or `expect.soft(...)`: where an assertion chain starts. */
function isExpectCall(node: any): boolean {
  if (node?.type !== 'CallExpression') return false;
  const { callee } = node;
  return (callee.type === 'Identifier' && callee.name === EXPECT)
    || (callee.type === 'MemberExpression' && callee.object?.type === 'Identifier' && callee.object.name === EXPECT);
}

/** `not.toHaveText` for the callee of `expect(x).not.toHaveText(...)`, or null when the chain does not start at expect. */
function matcherChain(callee: any): string | null {
  const names: string[] = [];
  let node = callee;
  while (node?.type === 'MemberExpression' && node.property?.type === 'Identifier') {
    names.unshift(node.property.name);
    node = node.object;
  }
  return names.length > 0 && isExpectCall(node) ? names.join('.') : null;
}

/**
 * What a test body asserts, one entry per assertion: the matcher with the arguments it is given, without the subject
 * it is made about — `not.toBeVisible()`, `toHaveText('Saved')`.
 * @param {string} body - The statements of a test body
 * @returns {string[] | null} Sorted claims, or null when the body does not parse
 */
export function assertionClaims(body: string): string[] | null {
  const claims: string[] = [];
  try {
    recast.visit(parseTypeScript(`async () => {${body}\n}`), {
      visitCallExpression(path: any) {
        const chain = matcherChain(path.node.callee);
        if (chain) claims.push(`${chain}(${path.node.arguments.map((arg: any) => recast.print(arg).code).join(', ')})`);
        this.traverse(path);
      },
    });
  } catch {
    return null;
  }
  return claims.sort();
}

/**
 * Whether a healed body asserts anything other than the original did.
 * @param {string} before - Original test body
 * @param {string} after - Healed test body
 * @returns {boolean} True when an assertion was added, removed or given another matcher or expected value
 */
export function changesAssertions(before: string, after: string): boolean {
  const [original, healed] = [assertionClaims(before), assertionClaims(after)];
  return !original || !healed || original.length !== healed.length || original.some((claim, idx) => claim !== healed[idx]);
}
