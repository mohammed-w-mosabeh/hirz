import './styles.css';
import { installTrustedTypesPolicy } from './trusted-types.ts';
installTrustedTypesPolicy();

import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initI18n } from './lib/i18n.ts';
import { queryClient } from './lib/queries.ts';
import { applyTheme, storedTheme, watchSystemTheme } from './lib/theme.ts';
import { registerServiceWorker } from './pwa.ts';
import { router } from './router.tsx';

applyTheme(storedTheme());
watchSystemTheme();
await initI18n();
registerServiceWorker();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
