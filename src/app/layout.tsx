import type { Metadata, Viewport } from 'next';
import { Anek_Latin } from 'next/font/google';
import './globals.css';

const anek = Anek_Latin({ subsets: ['latin', 'latin-ext'], axes: ['wdth'], variable: '--font' });

export const metadata: Metadata = {
  title: 'Twiggy: order food by asking Genie',
  description: 'Tell Genie what you feel like eating. It searches Twiggy, builds the cart and orders only after you say yes.',
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#173b2c' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en-IN" className={anek.variable}><body>{children}</body></html>;
}
