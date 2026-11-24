export default [{
  files: ['server.js', 'src/worker.js', 'src/shared/**/*.mjs', 'scripts/**/*.mjs', 'tests/**/*.mjs'],
  languageOptions: { ecmaVersion: 'latest' },
  rules: {
    'no-dupe-keys': 'error',
    'no-invalid-regexp': 'error',
    'no-sparse-arrays': 'error',
    'no-unreachable': 'error'
  }
}];
