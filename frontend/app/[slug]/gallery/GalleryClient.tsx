'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { GuestLoginFlow } from '@/components/GuestLoginFlow'
import { buildStoreLinks, detectMobileDevice, recordDeferredInvite } from '@/lib/mobileDevice'

export default function GuestGallerySplash({ slug }: { slug: string }) {
  const router = useRouter()
  
  const [event, setEvent] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [guest, setGuest] = useState<any>(null)
  const [showLoginModal, setShowLoginModal] = useState(false)
  const [showAppPromptModal, setShowAppPromptModal] = useState(false)
  const [appOnlyNotice, setAppOnlyNotice] = useState('')
  const [inviteCode, setInviteCode] = useState<string | undefined>(undefined)
  const [existingToken, setExistingToken] = useState<string | undefined>(undefined)
  const [existingProfile, setExistingProfile] = useState<any>(null)
  const [circleToken, setCircleToken] = useState<string | undefined>(undefined)
  const [isMobileDevice, setIsMobileDevice] = useState(false)
  const [devicePlatform, setDevicePlatform] = useState<'ios' | 'android' | 'other'>('other')

  const apiUrl = process.env.NEXT_PUBLIC_API_URL || ''

  useEffect(() => {
    // Detect mobile platform (including "Desktop site" mode on mobile browsers)
    const { isMobile, platform } = detectMobileDevice()
    if (isMobile) {
      setIsMobileDevice(true)
      setDevicePlatform(platform)
    }

    const searchParams = new URLSearchParams(window.location.search)
    const code = searchParams.get('code')
    if (code) {
      setInviteCode(code)
    }

    const cToken = localStorage.getItem('mv_circle_token')
    if (cToken) {
      setCircleToken(cToken)
    }

    const fetchUrl = `${apiUrl}/api/gallery/public/events/${slug}`
    const storedGalleryToken = localStorage.getItem(`mv_gallery_token_${slug}`)
    const authCandidate = storedGalleryToken || cToken || localStorage.getItem('mv_circle_token')

    // 1. Fetch public event details (pass token if present so Universal Admin status is resolved)
    fetch(fetchUrl, {
      headers: authCandidate ? { 'Authorization': `Bearer ${authCandidate}` } : undefined
    })
      .then(res => {
        if (!res.ok) throw new Error('Gallery not found or inactive')
        return res.json()
      })
      .then(async data => {
        setEvent(data)

        // 2. Check if already authenticated
        const token = storedGalleryToken
        if (token) {
          try {
            // Verify token is valid & fetch profiles
            const profileRes = await fetch(`${apiUrl}/api/gallery/public/events/${slug}/profile`, {
              headers: {
                'Authorization': `Bearer ${token}`
              }
            })
            
            if (profileRes.ok) {
              const profileData = await profileRes.json()
              if (profileData && profileData.profile) {
                const localGuest = {
                  id: profileData.profile.id,
                  name: profileData.profile.name,
                  email: profileData.profile.email,
                  phoneNumber: profileData.profile.phoneNumber,
                  hasSelfie: profileData.profile.hasSelfie,
                  hasFullAccess: profileData.profile.hasFullAccess,
                  displayRole: profileData.profile.displayRole || null,
                  isUniversalAdmin: Boolean(profileData.profile.isUniversalAdmin),
                  isBrideOrGroom: Boolean(profileData.profile.isBrideOrGroom),
                  selfieUrl: profileData.profile.selfieUrl || null,
                  selfieGuestId: profileData.profile.selfieGuestId || null
                }
                
                // If they are logged in as partial, but landed with a code, auto-upgrade them in background
                if (!localGuest.hasFullAccess && code) {
                  try {
                    const upgradeRes = await fetch(`${apiUrl}/api/gallery/public/events/${slug}/upgrade`, {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${token}`
                      },
                      body: JSON.stringify({ code })
                    })
                    if (upgradeRes.ok) {
                      const upgradeData = await upgradeRes.json()
                      localStorage.setItem(`mv_gallery_token_${slug}`, upgradeData.token)
                      localGuest.hasFullAccess = true
                    }
                  } catch (upgradeErr) {
                    console.error('Failed to auto-upgrade session:', upgradeErr)
                  }
                }
                
                setExistingToken(token)
                setExistingProfile(localGuest)
                
                const canBypassAppOnly = Boolean(localGuest.isUniversalAdmin || data.isAdminAccess)
                const isProfileReady = Boolean(localGuest.isUniversalAdmin || (localGuest.phoneNumber && localGuest.hasSelfie))
                if ((data.allowDownloads !== false || canBypassAppOnly) && !isMobile && isProfileReady) {
                  localStorage.setItem(`mv_gallery_guest_${slug}`, JSON.stringify(localGuest))
                  setGuest(localGuest)
                  router.push(`/${slug}/gallery/photos`)
                  return
                } else if (!isMobile && (data.allowDownloads !== false || canBypassAppOnly)) {
                  // Incomplete profile: force open login modal to prompt mobile/selfie completion on desktop
                  setShowLoginModal(true)
                }
              }
            }
          } catch (syncErr) {
            console.error('Failed to sync guest session:', syncErr)
          }
        } else {
          // If no gallery token, check if they are logged in globally on My Circle
          const globalCircleToken = cToken || localStorage.getItem('mv_circle_token')
          if (globalCircleToken) {
            try {
              const exchangeRes = await fetch(`${apiUrl}/api/gallery/public/events/${slug}/auth-from-family`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'Authorization': `Bearer ${globalCircleToken}`
                },
                body: JSON.stringify({ code })
              })
              
              if (exchangeRes.ok) {
                const exchangeData = await exchangeRes.json()
                if (exchangeData && exchangeData.token) {
                  const localGuest = {
                    id: exchangeData.guest.id,
                    name: exchangeData.guest.name,
                    email: exchangeData.guest.email,
                    phoneNumber: exchangeData.guest.phoneNumber,
                    hasSelfie: exchangeData.guest.hasSelfie,
                    hasFullAccess: exchangeData.guest.hasFullAccess,
                    displayRole: exchangeData.guest.displayRole || null,
                    isUniversalAdmin: Boolean(exchangeData.guest.isUniversalAdmin),
                    isBrideOrGroom: Boolean(exchangeData.guest.isBrideOrGroom),
                    selfieUrl: exchangeData.guest.selfieUrl || null,
                    selfieGuestId: exchangeData.guest.selfieGuestId || null
                  }
                  
                  localStorage.setItem(`mv_gallery_token_${slug}`, exchangeData.token)
                  setExistingToken(exchangeData.token)
                  setExistingProfile(localGuest)
                  
                  const canBypassAppOnly = Boolean(localGuest.isUniversalAdmin || data.isAdminAccess)
                  const isProfileReady = Boolean(localGuest.isUniversalAdmin || (localGuest.phoneNumber && localGuest.hasSelfie))
                  if ((data.allowDownloads !== false || canBypassAppOnly) && !isMobile && isProfileReady) {
                    localStorage.setItem(`mv_gallery_guest_${slug}`, JSON.stringify(localGuest))
                    setGuest(localGuest)
                    router.push(`/${slug}/gallery/photos`)
                    return
                  } else if (!isMobile && (data.allowDownloads !== false || canBypassAppOnly)) {
                    // Incomplete profile: force open login modal to prompt mobile/selfie completion on desktop
                    setShowLoginModal(true)
                  }
                }
              } else if (exchangeRes.status === 401 || exchangeRes.status === 403) {
                // Stale / expired global Circle token - clear it so guest login falls back to social auth
                localStorage.removeItem('mv_circle_token')
                localStorage.removeItem('mv_circle_profile')
                setCircleToken(undefined)
              }
            } catch (exchangeErr) {
              console.error('Failed to auto-authenticate using Circle token:', exchangeErr)
            }
          }
        }
        setLoading(false)
      })
      .catch(err => {
        setError(err.message)
        setLoading(false)
      })
  }, [slug, router, apiUrl])

  const handleLoginSuccess = (profile: any, token: string) => {
    localStorage.setItem(`mv_gallery_token_${slug}`, token)
    localStorage.setItem(`mv_gallery_guest_${slug}`, JSON.stringify(profile))
    setGuest(profile)
    setShowLoginModal(false)

    if (event?.allowDownloads === false && !profile?.isUniversalAdmin && !event?.isAdminAccess) {
      setAppOnlyNotice('This gallery is app-exclusive for guests. Please open it in the My Circle mobile app.')
      setShowAppPromptModal(true)
      return
    }

    setLoading(true)
    router.push(`/${slug}/gallery/photos`)
  }

  const handleOpenApp = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation()

    // Record deferred invite with backend (IP + Device fingerprint)
    recordDeferredInvite(apiUrl, slug, inviteCode)

    const { appStoreUrl, androidIntentUrl } = buildStoreLinks(slug, inviteCode)

    if (devicePlatform === 'ios') {
      window.location.href = appStoreUrl
    } else if (devicePlatform === 'android') {
      window.location.href = androidIntentUrl
    } else {
      if (event?.allowDownloads === false) {
        setShowAppPromptModal(true)
      } else {
        setShowLoginModal(true)
      }
    }
  }

  const handleEnterGallery = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation()
    if (isMobileDevice) {
      handleOpenApp(e)
    } else if (event?.allowDownloads === false && !event?.isAdminAccess) {
      setShowAppPromptModal(true)
    } else {
      setShowLoginModal(true)
    }
  }

  if (loading) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-[#f5f4f0]">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-solid border-[#0f172a] border-t-transparent"></div>
      </div>
    )
  }

  if (error) {
    const isUnpublished = error === 'Gallery not found or inactive'
    
    return (
      <div 
        className="force-light flex h-screen w-full flex-col items-center justify-center px-4 text-center select-none"
        style={{
          colorScheme: 'light',
          background: 'radial-gradient(circle at center, #fbfbfa 0%, #f4f3f0 100%)',
          fontFamily: 'var(--font-sans)',
        }}
      >
        <div style={{
          position: 'absolute',
          top: '20%',
          left: '50%',
          transform: 'translateX(-50%)',
          width: '400px',
          height: '400px',
          borderRadius: '50%',
          background: isUnpublished 
            ? 'radial-gradient(circle, rgba(217,119,6,0.06) 0%, transparent 70%)'
            : 'radial-gradient(circle, rgba(37,99,235,0.06) 0%, transparent 70%)',
          filter: 'blur(40px)',
          zIndex: 1,
          pointerEvents: 'none'
        }} />

        <div 
          className="relative z-10 flex max-w-[440px] w-full flex-col items-center rounded-2xl border border-[#eae8e3] bg-white p-8 md:p-10 shadow-[0_20px_50px_rgba(28,26,24,0.06)]"
        >
          <div className="mb-8">
            <a 
              href="https://mistyvisuals.com" 
              target="_blank" 
              rel="noopener noreferrer"
              className="block opacity-90 transition-opacity hover:opacity-100"
            >
              <img 
                src="/logo_black.png" 
                alt="Misty Visuals Logo" 
                style={{ height: '3rem', width: 'auto', objectFit: 'contain' }} 
              />
            </a>
          </div>

          {isUnpublished ? (
            <div className="relative mb-6 flex items-center justify-center">
              <div className="absolute inset-0 rounded-full bg-amber-500/5 blur-xl w-16 h-16"></div>
              <div className="relative flex items-center justify-center w-16 h-16 rounded-full border border-amber-200 bg-amber-50/80 shadow-inner">
                <svg className="w-7 h-7 text-amber-600 animate-pulse" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
                </svg>
              </div>
            </div>
          ) : (
            <div className="relative mb-6 flex items-center justify-center">
              <div className="absolute inset-0 rounded-full bg-blue-500/5 blur-xl w-16 h-16"></div>
              <div className="relative flex items-center justify-center w-16 h-16 rounded-full border border-blue-200 bg-blue-50/80 shadow-inner">
                <svg className="w-7 h-7 text-blue-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
                </svg>
              </div>
            </div>
          )}

          <h1 className="font-lora text-2xl font-semibold text-[#1c1a18] tracking-wide mb-3">
            {isUnpublished ? 'Gallery Unpublished' : 'Connection Offline'}
          </h1>

          <p className="font-sans text-sm text-neutral-500 leading-relaxed mb-8 px-2 max-w-sm">
            {isUnpublished 
              ? 'This photo gallery is currently set to private or has not been published yet. Please check back later or contact your photographer/host for access details.' 
              : error}
          </p>

          <div className="flex w-full flex-col gap-3">
            <button 
              onClick={() => window.location.reload()} 
              className="w-full rounded-lg bg-[#1c1a18] py-3 text-white font-sans text-xs font-semibold uppercase tracking-widest shadow-md transition-all hover:bg-[#2d2a26] active:scale-[0.98] cursor-pointer"
            >
              Refresh Page
            </button>
            {isUnpublished && (
              <a 
                href="https://mistyvisuals.com" 
                target="_blank" 
                rel="noopener noreferrer"
                className="w-full rounded-lg border border-[#1c1a18]/15 py-3 text-[#1c1a18] font-sans text-xs font-semibold uppercase tracking-widest transition-all hover:bg-[#1c1a18]/5 active:scale-[0.98] cursor-pointer flex items-center justify-center"
                style={{ textDecoration: 'none' }}
              >
                Visit Misty Visuals
              </a>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div 
      className="force-light"
      style={{
        colorScheme: 'light',
        position: 'relative',
        width: '100%',
        height: '100svh',
        minHeight: '560px',
        overflow: 'hidden',
        background: '#111',
        cursor: (showLoginModal || showAppPromptModal || (event?.allowDownloads === false && !event?.isAdminAccess)) ? 'default' : 'pointer'
      }}
      onClick={() => {
        if (!showLoginModal && !showAppPromptModal && (event?.allowDownloads !== false || event?.isAdminAccess)) {
          handleEnterGallery()
        }
      }}
    >
      {/* Full-bleed Cover Image */}
      {event?.coverPhotoUrl && (
        <picture>
          {event?.coverPhotoMobileUrl && (
            <source media="(max-width: 767px)" srcSet={encodeURI(event.coverPhotoMobileUrl)} />
          )}
          <img
            src={event.coverPhotoUrl}
            alt={event.title}
            onDragStart={(e) => e.preventDefault()}
            className="pointer-events-none select-none"
            style={{
              position: 'absolute', inset: 0,
              width: '100%', height: '100%',
              objectFit: 'cover',
              objectPosition: 'center 30%',
            }}
          />
        </picture>
      )}

      {/* Gradient overlay — bottom-heavy for legibility */}
      <div style={{
        position: 'absolute', inset: 0,
        background: 'linear-gradient(to bottom, rgba(0,0,0,0.08) 0%, rgba(0,0,0,0.18) 50%, rgba(0,0,0,0.65) 100%)',
        zIndex: 10
      }} />

      {/* Central Event Information & ENTER CTA */}
      <div style={{
        position: 'absolute', inset: 0,
        display: 'flex', flexDirection: 'column',
        alignItems: 'center',
        textAlign: 'center',
        padding: '0 2rem',
        justifyContent: 'center',
        zIndex: 20
      }}>
        <h1 style={{
          fontFamily: '"Futura", "Trebuchet MS", Arial, sans-serif',
          fontSize: 'clamp(1.75rem, 4vw, 3.5rem)',
          fontWeight: 400,
          letterSpacing: '0.18em',
          textTransform: 'uppercase',
          color: '#fff',
          lineHeight: 1.1,
          marginBottom: '1rem',
        }}>
          {(event?.title || '').replace(/'s\s+Wedding/gi, '').replace('&', '').replace(/\s+/g, ' ').trim()}
        </h1>
        {event?.date && (
          <p style={{
            fontFamily: 'var(--font-sans)',
            fontSize: 'clamp(0.7rem, 1.1vw, 0.875rem)',
            fontWeight: 500,
            letterSpacing: '0.18em',
            textTransform: 'uppercase',
            color: '#fff',
            marginBottom: '3rem',
          }}>
            {new Date(event.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}
          </p>
        )}

        <button 
          onClick={handleEnterGallery}
          className="cover-cta"
        >
          {event?.allowDownloads === false && !event?.isAdminAccess ? 'View in App' : 'Enter Gallery'}
        </button>
        {event?.allowDownloads === false && !event?.isAdminAccess && (
          <p style={{
            fontFamily: 'var(--font-sans)',
            fontSize: '0.6875rem',
            color: 'rgba(255,255,255,0.7)',
            marginTop: '0.85rem',
            letterSpacing: '0.06em',
            textTransform: 'uppercase'
          }}>
            🔒 Protected Gallery — App Exclusive
          </p>
        )}
      </div>

      {/* Brand Footer Logo */}
      {!showLoginModal && !showAppPromptModal && (
        <div style={{
          position: 'absolute',
          bottom: '2rem',
          left: 0,
          right: 0,
          display: 'flex',
          justifyContent: 'center',
          zIndex: 20
        }}>
          <a 
            href="https://mistyvisuals.com" 
            target="_blank" 
            rel="noopener noreferrer"
            style={{ cursor: 'pointer', display: 'block', transition: 'opacity 0.2s' }}
            onMouseOver={(e) => e.currentTarget.style.opacity = '0.8'}
            onMouseOut={(e) => e.currentTarget.style.opacity = '1'}
            onClick={(e) => e.stopPropagation()}
          >
            <img 
              src="/logo-white.png" 
              alt="Misty Visuals Logo" 
              style={{ height: '4rem', width: 'auto', objectFit: 'contain' }} 
            />
          </a>
        </div>
      )}

      {/* Download Blocked Desktop App Prompt Modal */}
      {showAppPromptModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-md"
          style={{ cursor: 'default' }}
          onClick={() => setShowAppPromptModal(false)}
        >
          <div
            className="relative flex max-w-[390px] w-full flex-col items-center text-center shadow-[0_40px_80px_rgba(0,0,0,0.55)]"
            style={{
              backgroundColor: 'rgba(15, 15, 15, 0.72)',
              backdropFilter: 'blur(30px)',
              WebkitBackdropFilter: 'blur(30px)',
              borderRadius: '0px',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              padding: '2.5rem 1.75rem 2rem',
              cursor: 'default'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setShowAppPromptModal(false)}
              className="absolute top-4 right-4 text-neutral-400 hover:text-white p-2 rounded-full hover:bg-white/10 transition-colors"
              style={{ cursor: 'pointer' }}
              aria-label="Close"
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>

            {/* Brand Logo */}
            <img 
              src="/logo-white.png" 
              alt="Misty Visuals" 
              style={{ height: '3.25rem', width: 'auto', objectFit: 'contain', marginBottom: '1.25rem', cursor: 'default' }} 
            />

            {/* Option 2A: Pre-heading text */}
            <p style={{
              fontFamily: '"Montserrat", system-ui, sans-serif',
              fontSize: '0.75rem',
              letterSpacing: '0.04em',
              lineHeight: 1.5,
              color: 'rgba(255, 255, 255, 0.75)',
              textAlign: 'center',
              marginBottom: '0.6rem',
              maxWidth: '300px',
              cursor: 'default'
            }}>
              This is an app-exclusive gallery. Continue on mobile to view all photos.
            </p>

            {/* Heading */}
            <h2 style={{
              fontFamily: '"Montserrat", system-ui, sans-serif',
              fontSize: '0.875rem',
              fontWeight: 600,
              letterSpacing: '0.14em',
              textTransform: 'uppercase',
              textAlign: 'center',
              marginBottom: '1.25rem',
              color: '#ffffff',
              lineHeight: 1.4,
              cursor: 'default'
            }}>
              Download the My Circle App
            </h2>

            {/* High-contrast QR Code */}
            <div style={{
              backgroundColor: '#ffffff',
              padding: '10px',
              borderRadius: '12px',
              boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
              marginBottom: '0.65rem',
              cursor: 'default'
            }}>
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=150x150&margin=0&data=${encodeURIComponent(`https://mycircle.mistyvisuals.com/${slug}/gallery`)}`}
                alt="Scan with your phone"
                style={{ width: '130px', height: '130px', display: 'block', cursor: 'default' }}
              />
            </div>

            <p style={{
              fontFamily: '"Montserrat", system-ui, sans-serif',
              fontSize: '0.6875rem',
              letterSpacing: '0.02em',
              lineHeight: 1.5,
              color: 'rgba(255, 255, 255, 0.65)',
              textAlign: 'center',
              marginBottom: '1.5rem',
              maxWidth: '280px',
              cursor: 'default'
            }}>
              Scan the QR with your phone camera to download &amp; view the gallery in the app
            </p>

            {/* Official Store Badges side-by-side matching ss2 */}
            <div style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.75rem',
              width: '100%',
              cursor: 'default'
            }}>
              {/* Apple App Store Badge */}
              <a
                href="https://apps.apple.com/app/id6796633077"
                target="_blank"
                rel="noopener noreferrer"
                className="hover:opacity-90 active:scale-95 transition-all inline-block"
                style={{ textDecoration: 'none', cursor: 'pointer' }}
              >
                <img
                  src="/app-store-badge.svg"
                  alt="Download on the App Store"
                  style={{ height: '38px', width: 'auto', display: 'block', cursor: 'pointer' }}
                />
              </a>

              {/* Google Play Badge */}
              <a
                href={`https://play.google.com/store/apps/details?id=com.mistyvisuals.mycircle&referrer=slug%3D${encodeURIComponent(slug)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:opacity-90 active:scale-95 transition-all inline-block"
                style={{ textDecoration: 'none', cursor: 'pointer' }}
              >
                <img
                  src="/google-play-badge.svg"
                  alt="Get it on Google Play"
                  style={{ height: '38px', width: 'auto', display: 'block', cursor: 'pointer' }}
                />
              </a>
            </div>

            {appOnlyNotice && (
              <p style={{
                fontFamily: '"Montserrat", system-ui, sans-serif',
                fontSize: '0.6875rem',
                color: '#f59e0b',
                marginTop: '1rem',
                marginBottom: 0,
                lineHeight: 1.4
              }}>
                {appOnlyNotice}
              </p>
            )}

            <button
              type="button"
              onClick={() => {
                setAppOnlyNotice('')
                setShowAppPromptModal(false)
                setShowLoginModal(true)
              }}
              style={{
                marginTop: '1.25rem',
                background: 'none',
                border: 'none',
                color: 'rgba(255, 255, 255, 0.5)',
                fontFamily: '"Montserrat", system-ui, sans-serif',
                fontSize: '0.625rem',
                letterSpacing: '0.14em',
                textTransform: 'uppercase',
                cursor: 'pointer',
                textDecoration: 'underline'
              }}
              className="hover:text-white transition-colors"
            >
              Admin Sign In
            </button>
          </div>
        </div>
      )}

      {/* Shared Login Flow overlay components */}
      <GuestLoginFlow
        isOpen={showLoginModal}
        onClose={() => setShowLoginModal(false)}
        onSuccess={handleLoginSuccess}
        eventSlug={slug}
        inviteCode={inviteCode}
        initialToken={existingToken}
        initialProfile={existingProfile}
        eventHasPasscode={event?.hasPasscode}
        circleToken={circleToken}
      />

      <style>{`
        .cover-cta {
          font-family: var(--font-sans);
          font-size: 0.5625rem;
          font-weight: 500;
          color: #ffffff;
          letter-spacing: 0.25em;
          text-transform: uppercase;
          border: 1px solid #ffffff;
          border-radius: 0px;
          padding: 0.9rem 2.25rem;
          background-color: transparent;
          cursor: pointer;
          transition: background 0.3s, border-color 0.3s, color 0.3s;
        }
        .cover-cta:hover {
          background-color: #ffffff;
          border-color: #ffffff;
          color: #000000;
        }
      `}</style>
    </div>
  )
}
