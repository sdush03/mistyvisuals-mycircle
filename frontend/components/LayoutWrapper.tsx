'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import Footer from '@/components/Footer'
import SessionWatchdog from '@/components/SessionWatchdog'
import { buildStoreLinks, detectMobileDevice, recordDeferredInvite } from '@/lib/mobileDevice'

export default function LayoutWrapper({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()

  useEffect(() => {
    // Unregister any active service worker to clean up previous PWA installation
    if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then((registrations) => {
        for (const registration of registrations) {
          registration.unregister().then((success) => {
            if (success) {
              console.log('Successfully unregistered old service worker.')
            }
          })
        }
      }).catch((err) => {
        console.error('Failed to unregister service worker:', err)
      })
    }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return

    // Never redirect legal compliance pages
    if (pathname === '/terms' || pathname === '/privacy' || pathname === '/refund') {
      return
    }

    const { isMobile, platform } = detectMobileDevice()
    if (!isMobile) return

    const galleryMatch = pathname?.match(/^\/([^/]+)\/gallery(?:\/|$)/)
    const slug = galleryMatch ? decodeURIComponent(galleryMatch[1]) : undefined
    const code = slug ? new URLSearchParams(window.location.search).get('code') : null

    if (slug) {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || ''
      recordDeferredInvite(apiUrl, slug, code)
    }

    const { appStoreUrl, playStoreUrl } = buildStoreLinks(slug, code)

    if (platform === 'ios') {
      window.location.replace(appStoreUrl)
    } else if (platform === 'android') {
      window.location.replace(playStoreUrl)
    }
  }, [pathname])

  // The splash screen has a custom dark background and no footer
  const isSplash = pathname && /^\/[^/]+\/gallery\/?$/.test(pathname)

  if (isSplash) {
    return (
      <main className="w-full h-[100svh] bg-[#111111] overflow-hidden">
        <SessionWatchdog />
        {children}
      </main>
    )
  }

  return (
    <main className="w-full min-h-screen bg-white overflow-y-auto flex flex-col justify-between">
      <SessionWatchdog />
      <div className="flex-1 w-full">{children}</div>
      <Footer />
    </main>
  )
}
