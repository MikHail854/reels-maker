import { App } from './App';
import { useLegalPage } from './app/legalPage';
import { LegalPage } from './screens/LegalPage';

/** The app, or a legal page when the address names one (`app/legalPage.ts`). */
export function Root() {
  const page = useLegalPage();
  return page === null ? <App /> : <LegalPage key={page} page={page} />;
}
