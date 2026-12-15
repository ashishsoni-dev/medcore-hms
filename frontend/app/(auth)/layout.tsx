import type { ReactNode } from 'react';

// Entry pages render AuthLayout only after their own server-side checks.
// The shared loading boundary must never stream an incomplete auth layout.
export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
