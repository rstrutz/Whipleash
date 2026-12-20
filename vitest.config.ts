import { defineConfig } from 'vitest/config';

export default defineConfig({
  assetsInclude: ['**/*.zip'],
  plugins: [
    {
      name: 'vitest-virtual-pwa-register',
      resolveId(id) {
        if (id === 'virtual:pwa-register/react') return '\0virtual:pwa-register/react';
        return undefined;
      },
      load(id) {
        if (id === '\0virtual:pwa-register/react') {
          return 'export function useRegisterSW() { return { needRefresh: [false, () => {}], offlineReady: [false, () => {}], updateServiceWorker: async () => {} }; }';
        }
        return undefined;
      },
    },
  ],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    clearMocks: true,
    restoreMocks: true,
  },
});
