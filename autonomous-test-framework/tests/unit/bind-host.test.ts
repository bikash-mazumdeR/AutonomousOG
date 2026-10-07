/**
 * @fileoverview The framework's servers authenticate no one, so they answer this machine only unless told otherwise.
 */

import * as fs from 'fs';
import * as path from 'path';
import { bindHost, BIND_HOST_ENV } from '../../core/net/bindHost';

const ROOT = path.resolve(__dirname, '../..');

describe('Servers — where they listen', () => {
  const saved = process.env[BIND_HOST_ENV];
  afterEach(() => {
    if (saved === undefined) delete process.env[BIND_HOST_ENV];
    else process.env[BIND_HOST_ENV] = saved;
  });

  it('is the loopback interface unless ARIA_BIND_HOST says otherwise', () => {
    delete process.env[BIND_HOST_ENV];
    expect(bindHost()).toBe('127.0.0.1');
    process.env[BIND_HOST_ENV] = '  ';
    expect(bindHost()).toBe('127.0.0.1');
    process.env[BIND_HOST_ENV] = '0.0.0.0';
    expect(bindHost()).toBe('0.0.0.0');
  });

  it('is given to every listen() call of the UI servers, the dashboard and the approval webhook', () => {
    const files = [
      ...fs.readdirSync(path.join(ROOT, 'ui')).filter((name) => name.endsWith('.ts')).map((name) => path.join(ROOT, 'ui', name)),
      path.join(ROOT, 'cli', 'dashboard.ts'),
      path.join(ROOT, 'core', 'approval-gate', 'ApprovalGate.ts'),
    ];
    const unbound = files.flatMap((file) => fs.readFileSync(file, 'utf-8').split('\n')
      .filter((line) => /\.listen\(/.test(line) && !/\.listen\(\w+, bindHost\(\)/.test(line))
      .map((line) => `${path.basename(file)}: ${line.trim()}`));
    expect(unbound).toEqual([]);
  });

  it('never starts a child process through a shell in the dashboard', () => {
    const source = fs.readFileSync(path.join(ROOT, 'cli', 'dashboard.ts'), 'utf-8');
    expect(source).not.toMatch(/shell:\s*(true|process\.platform)/);
  });
});
