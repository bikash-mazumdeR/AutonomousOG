/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests/unit'],
  testMatch: ['**/*.test.ts'],
  // Points the state directory and the memory file at a temp directory before any module loads
  setupFiles: ['<rootDir>/tests/unit/jest.setup.ts'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json', diagnostics: false }],
  },
  moduleFileExtensions: ['ts', 'js', 'json'],
  collectCoverageFrom: [
    'core/**/*.ts',
    '!core/**/index.ts',
    '!**/node_modules/**',
  ],
  coverageDirectory: 'reports/coverage',
  verbose: true,
};
