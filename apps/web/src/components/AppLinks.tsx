import type { ReactNode } from 'react';

import type { AppLink } from '../about/appInfo';

const LINK =
  'text-blue-700 underline hover:text-blue-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';

/** Link to another site or file; a new tab keeps the open trip. */
export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={LINK}>
      {children}
    </a>
  );
}

/** Marks a fact that is not decided yet (`about/appInfo.ts`). */
export function Todo() {
  return (
    <strong className="font-bold text-red-700 dark:text-red-400" data-testid="about-todo">
      TODO
    </strong>
  );
}

export function LinkOrTodo({ link }: { link: AppLink | null }) {
  return link === null ? <Todo /> : <ExternalLink href={link.href}>{link.label}</ExternalLink>;
}
