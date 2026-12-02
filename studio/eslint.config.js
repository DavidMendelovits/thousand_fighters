// Lint rules. The part that matters most is the layer boundaries: each folder under .src may only import the
// layers listed for it, so the engine stays free of HTTP, storage, the DOM and Node.
import js from '@eslint/js'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

const LAYERS = {
  core: [],
  image: ['core'],
  providers: ['core', 'image'],
  jobs: ['core', 'image'],
  runtime: ['core', 'image', 'jobs', 'providers'],
  server: ['core', 'image', 'jobs', 'providers', 'runtime'],
  cli: ['core', 'runtime', 'server'],
  web: ['core', 'jobs', 'providers', 'runtime'],
}
/** layers that must run in a browser, a worker and Node alike */
const PORTABLE = ['core', 'image', 'providers', 'jobs', 'runtime', 'web']

const boundary = (layer) => {
  const banned = Object.keys(LAYERS).filter((l) => l !== layer && !LAYERS[layer].includes(l))
  const patterns = [
    {
      regex: `^(\\.\\./)+(${banned.join('|')})(/|$)`,
      message: `${layer} may only import: ${LAYERS[layer].join(', ') || 'nothing outside itself'}.`,
    },
  ]
  if (PORTABLE.includes(layer))
    patterns.push({ regex: '^node:', message: `${layer} runs in the browser too: no Node built-ins.` })
  return { files: [`.src/${layer}/**/*.{ts,tsx}`], rules: { 'no-restricted-imports': ['error', { patterns }] } }
}

export default tseslint.config(
  { ignores: ['api/_studio.mjs', 'dist/**', 'dist-server/**', 'node_modules/**', '.data/**', '.vercel/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { fixStyle: 'inline-type-imports', disallowTypeAnnotations: false },
      ],
      'no-console': 'off',
    },
  },
  ...Object.keys(LAYERS).map(boundary),
  { files: ['**/*.{js,mjs}'], languageOptions: { globals: { process: 'readonly', console: 'readonly' } } },
)
