import type { Metadata } from 'next';
import { PublicHomepage } from '../components/public/public-homepage';

export const metadata: Metadata = {
  title: 'MedCore HMS | Hospital Management System',
  description:
    'An integrated, role-based hospital management system for clinical, administrative and financial workflows.',
};

export default function Home() {
  return <PublicHomepage />;
}
