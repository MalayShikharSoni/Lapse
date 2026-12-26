import { defineConfig } from 'vitest/config';

// Pure logic and server-side rendering of components: no browser needed, so no DOM library either.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
