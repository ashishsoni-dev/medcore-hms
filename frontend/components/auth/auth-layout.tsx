import Image from 'next/image';
import Link from 'next/link';
import {
  ArrowLeft,
  CalendarDays,
  ShieldCheck,
  Stethoscope,
  Users,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Brand } from '../shared/brand';

const highlights = [
  { icon: Users, label: 'Patient care' },
  { icon: CalendarDays, label: 'Appointments' },
  { icon: Stethoscope, label: 'Clinical workflows' },
  { icon: ShieldCheck, label: 'Role-based access' },
];

export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-page">
      <a className="auth-skip" href="#auth-main">
        Skip to form
      </a>
      <header className="auth-header">
        <div className="auth-container auth-header-inner">
          <Link
            href="/"
            className="auth-brand"
            aria-label="MedCore HMS homepage"
          >
            <Brand />
          </Link>
          <Link href="/" className="auth-back">
            <ArrowLeft aria-hidden="true" /> Back to home
          </Link>
        </div>
      </header>
      <main id="auth-main" className="auth-container auth-grid">
        <aside className="auth-intro" aria-label="About MedCore HMS">
          <div className="auth-intro-copy">
            <span className="auth-kicker">
              <ShieldCheck aria-hidden="true" /> Connected hospital care
            </span>
            <p className="auth-intro-title">
              Modern hospital operations.
              <br />
              <span>One unified system.</span>
            </p>
            <p className="auth-intro-text">
              A dedicated workspace for hospital teams and patients, bringing
              care, appointments and clinical information together.
            </p>
          </div>
          <div className="auth-photo">
            <Image
              src="/images/city-care-hospital.webp"
              alt="Illustration of the fictional City Care Hospital"
              width={977}
              height={424}
              sizes="(min-width: 1024px) 650px, 100vw"
              unoptimized
              className="auth-image"
            />
          </div>
          <div className="auth-highlights">
            {highlights.map(({ icon: Icon, label }) => (
              <div key={label}>
                <Icon aria-hidden="true" />
                <span>{label}</span>
              </div>
            ))}
          </div>
          <p className="auth-art-caption">
            City Care Hospital · Fictional illustration
          </p>
        </aside>
        <div className="auth-form-column">{children}</div>
      </main>
      <footer className="auth-footer">
        <div className="auth-container auth-footer-inner">
          <span>MedCore HMS · Fictional demonstration</span>
          <Link href="/#about">About the system</Link>
        </div>
      </footer>
    </div>
  );
}
