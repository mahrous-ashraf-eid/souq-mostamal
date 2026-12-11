// Security lint gate: six rules, no style rules, nothing else.
//
// The point is a gate that is green on the first day and stays meaningful. Style rules on a codebase
// that never had a linter produce thousands of findings, the team learns to ignore the output, and
// the gate protects nothing. These six ask only "can this line run code, spawn a process, load a
// module from a variable, build a Buffer unsafely, use a weak random source, or turn off escaping".
//
// react-hooks is registered because web/src/pages/Post.jsx uses its disable comment; without the
// plugin that comment is reported as "rule not found", which is setup noise, not a finding.
import security from 'eslint-plugin-security';
import reactHooks from 'eslint-plugin-react-hooks';

const SECURITY = {
  'security/detect-eval-with-expression': 'error',
  'security/detect-child-process': 'error',
  'security/detect-non-literal-require': 'error',
  'security/detect-disable-mustache-escape': 'error',
  'security/detect-new-buffer': 'error',
  'security/detect-pseudoRandomBytes': 'error',
};

export default [
  {
    ignores: [
      'node_modules/**', 'web/node_modules/**', 'web/dist/**', 'web/fonts-src/**',
      'coverage/**', 'reports/**', '.stryker-tmp/**', 'data/**', 'uploads/**',
    ],
  },
  {
    files: ['server/**/*.js', 'test/**/*.{js,mjs,cjs}', 'tests/**/*.{js,mjs,cjs}', 'scripts/**/*.mjs'],
    plugins: { security },
    rules: SECURITY,
    languageOptions: { ecmaVersion: 2023, sourceType: 'module' },
  },
  {
    // Root-level scripts are CommonJS (start-app.js uses top-level return inside a wrapper check).
    files: ['*.js', '*.cjs'],
    plugins: { security },
    rules: SECURITY,
    languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs' },
  },
  {
    files: ['web/src/**/*.{js,jsx}'],
    plugins: { security, 'react-hooks': reactHooks },
    rules: { ...SECURITY, 'react-hooks/rules-of-hooks': 'error' },
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  },
];
