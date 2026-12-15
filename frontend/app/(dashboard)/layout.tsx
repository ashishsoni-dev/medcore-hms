import type { ReactNode } from 'react';

// Scoped styles are bundled in the root stylesheet, including on first navigation.
export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
