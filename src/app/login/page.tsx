import type { Metadata } from 'next';
import { getT } from '@/lib/i18n/server';
import { brandName } from '@/lib/brand';
import LoginClient from './LoginClient';

export const dynamic = 'force-dynamic';
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('login.title') };
}

export default function LoginPage() {
  return <LoginClient brand={brandName()} />;
}
