'use client';

import Image from 'next/image';
import Link from 'next/link';
import { NavigationPending } from '../shared/navigation-pending';
import { useState, type ReactNode } from 'react';
import {
  BedDouble,
  Building2,
  CalendarDays,
  BarChart3,
  ChevronDown,
  ChevronRight,
  CreditCard,
  FlaskConical,
  Layers,
  LogIn,
  Menu,
  Pill,
  ShieldCheck,
  Stethoscope,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { roleLabels, roles } from '../../constants/navigation';
import { Brand } from '../shared/brand';
import { Button } from '../ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from '../ui/dialog';

const modules = [
  {
    title: 'Patient Management',
    summary: 'Patient profiles, registration and history.',
    icon: Users,
    description:
      'Manage patient registration, profiles and authorized access to patient histories.',
  },
  {
    title: 'Appointment Management',
    summary: 'Doctor availability and appointment scheduling.',
    icon: CalendarDays,
    description:
      'Coordinate doctor availability, appointments and scheduling without overlapping bookings.',
  },
  {
    title: 'EMR & Prescriptions',
    summary: 'Clinical encounters, notes and prescriptions.',
    icon: Stethoscope,
    description:
      'Record encounters, clinical notes and prescriptions within the authorized care team.',
  },
  {
    title: 'Wards & Bed Management',
    summary: 'Admissions, bed allocation and nursing care.',
    icon: BedDouble,
    description:
      'Coordinate ward admissions, bed allocation, nursing care and discharge.',
  },
  {
    title: 'Laboratory Management',
    summary: 'Lab orders, samples, results and approvals.',
    icon: FlaskConical,
    description:
      'Track lab orders, sample collection, results and approval workflows.',
  },
  {
    title: 'Pharmacy Management',
    summary: 'Medicine inventory and prescription dispensing.',
    icon: Pill,
    description:
      'Manage medicine batches, inventory and prescription dispensing.',
  },
  {
    title: 'Billing & Insurance',
    summary: 'Invoices, payments and insurance claims.',
    icon: CreditCard,
    description:
      'Manage invoices, payments and insurance claims with appropriate access controls.',
  },
  {
    title: 'Reports & Analytics',
    summary: 'Operational and financial reporting.',
    icon: BarChart3,
    description:
      'Review authorized hospital operational and financial reports.',
  },
] as const;

const benefits = [
  {
    title: 'Secure by Design',
    icon: ShieldCheck,
    description:
      'Designed to protect patient and hospital data through role-based access and audit logs.',
  },
  {
    title: 'Role-Based Access',
    icon: Users,
    description:
      'A unified system for administrators, doctors, nurses, staff and patients.',
  },
  {
    title: 'Integrated Operations',
    icon: Layers,
    description:
      'Connect clinical, administrative and financial workflows in one place.',
  },
] as const;

function PreviewDialog({
  trigger,
  title,
  description,
  children,
}: {
  trigger: ReactNode;
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <Dialog>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        {children}
        <DialogFooter>
          <DialogClose asChild>
            <Button>Close</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AuthAction({
  register = false,
  hero = false,
}: {
  register?: boolean;
  hero?: boolean;
}) {
  const label = register
    ? hero
      ? 'Register Account'
      : 'Register'
    : hero
      ? 'Login to System'
      : 'Login';
  const variant = hero
    ? register
      ? 'outline'
      : 'default'
    : register
      ? 'default'
      : 'outline';
  return (
    <Button
      asChild
      variant={variant}
      className={`public-auth-button ${hero ? 'public-auth-hero' : 'public-auth-header'} ${variant === 'outline' ? 'public-auth-outline' : 'public-auth-solid'}`}
    >
      <Link href={register ? '/register' : '/login'} prefetch={false}>
        {hero &&
          (register ? (
            <UserPlus aria-hidden="true" />
          ) : (
            <LogIn aria-hidden="true" />
          ))}
        {label}
        <NavigationPending />
      </Link>
    </Button>
  );
}

export function PublicHomepage() {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div id="home" className="public-home min-h-dvh bg-white">
      <a href="#main-content" className="public-skip-link">
        Skip to main content
      </a>
      <header className="public-header">
        <div className="public-header-inner">
          <a
            href="#home"
            aria-label="MedCore HMS homepage"
            className="public-brand public-focus"
          >
            <Brand />
          </a>
          <button
            type="button"
            className="public-menu-toggle public-focus"
            aria-label={
              menuOpen ? 'Close navigation menu' : 'Open navigation menu'
            }
            aria-expanded={menuOpen}
            aria-controls="public-header-content"
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
            <span>Menu</span>
          </button>
          <div
            id="public-header-content"
            className="public-header-content"
            data-open={menuOpen ? 'true' : 'false'}
          >
            <nav aria-label="Public navigation" className="public-nav">
              <a
                className="public-nav-active"
                href="#home"
                aria-current="page"
                onClick={() => setMenuOpen(false)}
              >
                Home
              </a>
              <a href="#about" onClick={() => setMenuOpen(false)}>
                About
              </a>
              <a href="#system-modules" onClick={() => setMenuOpen(false)}>
                System Modules
              </a>
              <PreviewDialog
                title="User roles"
                description="Each role will have its own dashboard and permitted workflows. Account permissions are determined by the backend, not by the public homepage."
                trigger={<button type="button">User Roles</button>}
              >
                <ul className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {roles.map((role) => (
                    <li
                      key={role}
                      className="rounded-lg border border-border bg-background px-3 py-2 font-medium"
                    >
                      {roleLabels[role]}
                    </li>
                  ))}
                </ul>
              </PreviewDialog>
              <PreviewDialog
                title="MedCore HMS help"
                description="This is the Phase 1 public homepage. Explore the system modules to learn their scope. Sign-in and patient registration page layouts are available; authentication services are not connected yet. Staff accounts will be managed by authorized hospital administrators."
                trigger={<button type="button">Help</button>}
              />
            </nav>
            <div className="public-header-actions">
              <PreviewDialog
                title="Hospital context"
                description="City Care Hospital is the fictional hospital depicted in the approved design. This is a visual reference, not a selected or verified hospital account. Hospital context will be resolved securely when authentication and onboarding are connected."
                trigger={
                  <button
                    type="button"
                    className="public-hospital-selector public-focus"
                  >
                    <Building2 aria-hidden="true" />
                    <span>City Care Hospital</span>
                    <ChevronDown
                      aria-hidden="true"
                      className="public-chevron"
                    />
                  </button>
                }
              />
              <span className="public-header-divider" aria-hidden="true" />
              <div className="public-auth-actions">
                <AuthAction />
                <AuthAction register />
              </div>
            </div>
          </div>
        </div>
      </header>

      <main id="main-content" className="public-main">
        <section className="public-hero" aria-labelledby="hero-title">
          <div className="public-hero-copy">
            <div className="public-hospital-badge">
              <Building2 aria-hidden="true" /> City Care Hospital
            </div>
            <h1 id="hero-title" className="public-hero-title">
              MedCore HMS
              <span>Hospital Management System</span>
            </h1>
            <p className="public-hero-description">
              Manage patient care, appointments, clinical records and hospital
              operations in one secure, role-based system.
            </p>
            <div className="public-hero-actions">
              <AuthAction hero />
              <AuthAction hero register />
            </div>
            <p className="public-preview-note">
              Fictional hospital illustration · Phase 1 preview
            </p>
          </div>
          <div className="public-hero-art">
            <Image
              src="/images/city-care-hospital.webp"
              alt="Illustration of the fictional City Care Hospital, with a modern entrance, landscaped grounds and ambulance."
              width={977}
              height={424}
              sizes="(min-width: 1536px) 730px, (min-width: 1024px) 50vw, calc(100vw - 4rem)"
              priority
              unoptimized
              className="public-hero-image"
            />
          </div>
        </section>

        <section
          id="system-modules"
          className="public-modules"
          aria-labelledby="modules-title"
        >
          <div className="public-section-heading">
            <div>
              <h2 id="modules-title">Core System Modules</h2>
              <p>Comprehensive hospital operations, digitized and connected.</p>
            </div>
            <span className="public-section-label">8 core modules</span>
          </div>
          <div className="public-module-grid">
            {modules.map(({ title, summary, icon: Icon, description }) => (
              <PreviewDialog
                key={title}
                title={title}
                description={description}
                trigger={
                  <button
                    type="button"
                    className="public-module-card public-focus"
                  >
                    <span className="public-module-card-top">
                      <span className="public-module-icon">
                        <Icon aria-hidden="true" />
                      </span>
                      <ChevronRight
                        aria-hidden="true"
                        className="public-module-arrow"
                      />
                    </span>
                    <span className="public-module-title">{title}</span>
                    <span className="public-module-summary">{summary}</span>
                  </button>
                }
              >
                <p className="mt-4 rounded-lg bg-background p-3 text-sm text-muted-foreground">
                  Module overview only. Authorized access and live data will be
                  enabled in the assigned development phase.
                </p>
              </PreviewDialog>
            ))}
          </div>
        </section>

        <section
          id="about"
          aria-label="About MedCore HMS"
          className="public-benefits"
        >
          {benefits.map(({ title, description, icon: Icon }) => (
            <article key={title} className="public-benefit">
              <span className="public-benefit-icon">
                <Icon aria-hidden="true" />
              </span>
              <div>
                <h2>{title}</h2>
                <p>{description}</p>
              </div>
            </article>
          ))}
        </section>
      </main>
      <footer className="public-footer">
        <div className="public-footer-inner">
          <span className="public-footer-brand">MedCore HMS</span>
          <span>Hospital management system · Fictional demonstration</span>
          <a className="public-focus" href="#home">
            Back to top
          </a>
        </div>
      </footer>
    </div>
  );
}
