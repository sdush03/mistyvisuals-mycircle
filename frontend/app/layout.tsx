import './globals.css'
import type { Metadata } from 'next'
import { Cormorant_Garamond, Jost } from 'next/font/google'
import ScrollRestoration from '@/components/ScrollRestoration'
import LayoutWrapper from '@/components/LayoutWrapper'

const cormorant = Cormorant_Garamond({
  subsets: ['latin'],
  weight: ['400', '500'],
  style: ['normal', 'italic'],
  variable: '--font-cormorant',
  display: 'swap',
})

const jost = Jost({
  subsets: ['latin'],
  weight: ['300', '400', '500', '600'],
  variable: '--font-jost',
  display: 'swap',
})

export const metadata: Metadata = {
  title: 'Misty Visuals My Circle',
  description: 'Discover your wedding photos and matched celebrations.',
  icons: {
    icon: '/icons/icon-192x192-v3.png',
    shortcut: '/icons/icon-192x192-v3.png',
    apple: '/icons/icon-512x512-v3.png',
  },
  verification: {
    google: '58t2nxviEH1qsoDN8yItjYB3QRnmnJ-VuvRFAXX5GvI',
  },
}

export const viewport = {
  themeColor: '#f5f4f0',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" className={`${cormorant.variable} ${jost.variable}`} style={{ colorScheme: 'light' }}>
      <body className="bg-[var(--background)] text-[var(--foreground)]">
        <ScrollRestoration />
        <LayoutWrapper>
          {children}
        </LayoutWrapper>
      </body>
    </html>
  )
}
