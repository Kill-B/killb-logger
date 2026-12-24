import { node } from '@killb/code-style/eslint';
import { defineConfig } from 'eslint/config';

export default defineConfig(
  node({ ignores: ['dist/**', 'test/consumers/*/**'], tsconfigRootDir: import.meta.dirname }),
  {
    files: ['test/**/*.ts'],
    rules: { '@typescript-eslint/no-floating-promises': 'off' },
  },
);
