'use client'

import React, { useState, useEffect } from 'react'
import Script from 'next/script'
import { useRouter } from 'next/navigation'
import { CameraCaptureModal } from '@/components/CameraCaptureModal'
import { GuestLoginFlow } from '@/components/GuestLoginFlow'
import { UserAvatarDropdown } from '@/components/UserAvatarDropdown'


const apiUrl = process.env.NEXT_PUBLIC_API_URL || ''

interface CircleEvent {
  id: number
  title: string
  slug: string
  date: string
  stage?: string
  coverPhotoUrl: string | null
  coverPhotoMobileUrl: string | null
  coverPhotoSquareUrl: string | null
  matchedCount: number
  totalPhotoCount?: number
  highlightsPhotoCount?: number
  eventToken: string
  allowDownloads?: boolean
  isUniversalAdmin?: boolean
  guestInfo: {
    id: number
    name: string
    email: string
    phoneNumber: string | null
    hasFullAccess: boolean
    displayRole?: string | null
    isUniversalAdmin?: boolean
    hasSelfie?: boolean
    selfieUrl?: string | null
    selfieGuestId?: number | null
  }
}

export default function CirclePage() {
  const router = useRouter()
  const [token, setToken] = useState<string | null>(null)
  const [profile, setProfile] = useState<any>(null)
  const [events, setEvents] = useState<CircleEvent[]>([])
  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)
  const [selfieUrl, setSelfieUrl] = useState<string | null>(null)
  const [showLoginModal, setShowLoginModal] = useState(false)

  const [inviteCodeInput, setInviteCodeInput] = useState('')
  const [joiningCode, setJoiningCode] = useState(false)
  const [joinCodeError, setJoinCodeError] = useState<string | null>(null)

  const handleJoinByCode = async () => {
    const trimmed = inviteCodeInput.trim().toUpperCase()
    if (trimmed.length !== 6) return
    setJoiningCode(true)
    setJoinCodeError(null)
    try {
      const res = await fetch(`${apiUrl}/api/gallery/public/lookup-code/${trimmed}`)
      if (!res.ok) {
        throw new Error('Invalid invite code. Please check and try again.')
      }
      const data = await res.json()
      router.push(`/${data.slug}/gallery?code=${trimmed}`)
    } catch (err: any) {
      setJoinCodeError(err.message)
    } finally {
      setJoiningCode(false)
    }
  }

  // Helper to fetch selfie image with auth and return a blob URL
  const fetchAuthenticatedSelfie = async (selfieGuestId: number, authToken?: string) => {
    const tkn = authToken || localStorage.getItem('mv_circle_token')
    if (!tkn) return
    try {
      const res = await fetch(`${apiUrl}/api/gallery/family/selfie/${selfieGuestId}?t=${Date.now()}`, {
        headers: { 'Authorization': `Bearer ${tkn}` }
      })
      if (res.ok) {
        const blob = await res.blob()
        setSelfieUrl(prev => {
          if (prev && prev.startsWith('blob:')) {
            URL.revokeObjectURL(prev)
          }
          return URL.createObjectURL(blob)
        })
      }
    } catch (err) {
      console.error('Failed to load selfie:', err)
    }
  }

  // Cleanup selfieUrl Blob URL on unmount
  useEffect(() => {
    return () => {
      if (selfieUrl && selfieUrl.startsWith('blob:')) {
        URL.revokeObjectURL(selfieUrl)
      }
    }
  }, [selfieUrl])

  // Profile management states
  const [showProfileModal, setShowProfileModal] = useState(false)
  const [editName, setEditName] = useState('')
  const [editPhone, setEditPhone] = useState('')
  const [newSelfieFile, setNewSelfieFile] = useState<File | null>(null)
  const [newSelfiePreview, setNewSelfiePreview] = useState<string | null>(null)

  // Cleanup newSelfiePreview Blob URL on unmount or change
  useEffect(() => {
    return () => {
      if (newSelfiePreview && newSelfiePreview.startsWith('blob:')) {
        URL.revokeObjectURL(newSelfiePreview)
      }
    }
  }, [newSelfiePreview])
  const [updatingProfile, setUpdatingProfile] = useState(false)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const [phoneValidationError, setPhoneValidationError] = useState<string | null>(null)
  const [shakePhone, setShakePhone] = useState(false)

  const [showCameraCaptureModal, setShowCameraCaptureModal] = useState<boolean>(false)
  const [validationStatus, setValidationStatus] = useState<'idle' | 'verifying' | 'accepted' | 'rejected'>('idle')
  const [selfieError, setSelfieError] = useState('')

  const handleCameraCapture = async (dataUrl: string) => {
    setValidationStatus('verifying')
    setSelfieError('')
    try {
      const blobRes = await fetch(dataUrl)
      const blob = await blobRes.blob()
      const file = new File([blob], 'selfie.jpg', { type: 'image/jpeg' })

      const formData = new FormData()
      formData.append('file', file)

      const res = await fetch(`${apiUrl}/api/gallery/public/validate-face`, {
        method: 'POST',
        body: formData
      })
      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.error || 'Failed to validate face on selfie.')
      }

      setValidationStatus('accepted')
      setNewSelfieFile(file)
      setNewSelfiePreview(dataUrl)
    } catch (err: any) {
      setValidationStatus('rejected')
      setSelfieError(err.message || 'Verification failed. Please retake the photo.')
    }
  }

  useEffect(() => {
    if (showProfileModal) {
      document.body.style.overflow = 'hidden'
    } else {
      document.body.style.overflow = ''
      setValidationStatus('idle')
      setSelfieError('')
      setShowCameraCaptureModal(false)
    }
    return () => {
      document.body.style.overflow = ''
    }
  }, [showProfileModal])

  useEffect(() => {
    // Check if circle token exists in localStorage
    const savedToken = localStorage.getItem('mv_circle_token')
    const savedProfile = localStorage.getItem('mv_circle_profile')
    if (savedToken && savedProfile) {
      setToken(savedToken)
      setProfile(JSON.parse(savedProfile))
      fetchEvents(savedToken)
      return
    }

    // Try to auto-login using an existing event guest session
    const existing = findExistingEventToken()
    if (existing) {
      autoLoginFromEventToken(existing.token, existing.key)
    } else {
      setLoading(false)
    }
  }, [])

  // Periodic session watchdog: check if this desktop session was revoked by another login
  useEffect(() => {
    if (!token) return

    const checkSession = async () => {
      try {
        const res = await fetch(`${apiUrl}/api/gallery/family/session-check`, {
          headers: { Authorization: `Bearer ${token}` }
        })
        if (res.status === 401 || res.status === 403) {
          handleLogout()
        }
      } catch (_) {}
    }

    const onFocus = () => {
      checkSession()
    }
    window.addEventListener('focus', onFocus)

    const interval = setInterval(checkSession, 15000)

    return () => {
      window.removeEventListener('focus', onFocus)
      clearInterval(interval)
    }
  }, [token])

  // Listen for global session watchdog logout event
  useEffect(() => {
    const onSessionExpired = () => {
      handleLogout()
    }
    window.addEventListener('mv_session_expired', onSessionExpired)
    return () => {
      window.removeEventListener('mv_session_expired', onSessionExpired)
    }
  }, [])

  // Lock body scroll when profile modal is open
  // Lock body scroll and handle Escape key to close modal
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowProfileModal(false)
      }
    }

    if (showProfileModal) {
      document.body.style.overflow = 'hidden'
      window.addEventListener('keydown', handleKeyDown)
    } else {
      document.body.style.overflow = ''
    }

    return () => {
      document.body.style.overflow = ''
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [showProfileModal])

  const findExistingEventToken = (): { key: string; token: string } | null => {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && key.startsWith('mv_gallery_token_')) {
        const token = localStorage.getItem(key)
        if (token) return { key, token }
      }
    }
    return null
  }

  const autoLoginFromEventToken = async (eventToken: string, tokenKey?: string) => {
    try {
      setLoading(true)
      const res = await fetch(`${apiUrl}/api/gallery/family/auth-from-event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventToken })
      })
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          if (tokenKey) localStorage.removeItem(tokenKey)
        }
        setLoading(false)
        return
      }
      const data = await res.json()
      localStorage.setItem('mv_circle_token', data.token)
      localStorage.setItem('mv_circle_profile', JSON.stringify(data.profile))
      setToken(data.token)
      setProfile(data.profile)
      fetchEvents(data.token)
    } catch (err) {
      setLoading(false)
    }
  }



  const fetchEvents = async (authToken: string) => {
    try {
      setLoading(true)
      const res = await fetch(`${apiUrl}/api/gallery/family/events`, {
        headers: {
          'Authorization': `Bearer ${authToken}`
        }
      })
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          handleLogout()
          throw new Error('Session expired. Please log in again.')
        }
        throw new Error('Failed to load your weddings')
      }
      const data = await res.json()
      setEvents(data.events || [])
      if (data.selfieUrl) {
        if (data.selfieUrl.startsWith('http')) {
          setSelfieUrl(data.selfieUrl)
        } else {
          // Extract guestId from selfie URL path like /api/gallery/family/selfie/123
          const selfieGuestIdMatch = data.selfieUrl.match(/selfie\/(\d+)/)
          if (selfieGuestIdMatch) {
            fetchAuthenticatedSelfie(parseInt(selfieGuestIdMatch[1]), authToken)
          }
        }
      }
      if (data.profile) {
        localStorage.setItem('mv_circle_profile', JSON.stringify(data.profile))
        setProfile(data.profile)
      }
      setError(null)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  const handleLoginSuccess = (profile: any, token: string) => {
    localStorage.setItem('mv_circle_token', token)
    localStorage.setItem('mv_circle_profile', JSON.stringify(profile))
    setToken(token)
    setProfile(profile)
    setShowLoginModal(false)
    fetchEvents(token)
    if (profile.selfieGuestId) {
      fetchAuthenticatedSelfie(profile.selfieGuestId, token)
    }
  }

  const handleLogout = () => {
    if (typeof window !== 'undefined' && (window as any).google?.accounts?.id) {
      (window as any).google.accounts.id.disableAutoSelect()
    }
    localStorage.removeItem('mv_circle_token')
    localStorage.removeItem('mv_circle_profile')
    // Clear all per-slug gallery sessions
    const keysToRemove: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith('mv_gallery_token_') || key?.startsWith('mv_gallery_guest_')) {
        keysToRemove.push(key)
      }
    }
    keysToRemove.forEach(k => localStorage.removeItem(k))
    setToken(null)
    setProfile(null)
    setEvents([])
    setSelfieUrl(null)
    setError(null)
    setShowProfileModal(false)
  }

  const openProfile = () => {
    if (!profile) return
    setEditName(profile.name || '')
    setEditPhone(profile.phoneNumber || '')
    setNewSelfieFile(null)
    setNewSelfiePreview(null)
    setUpdateError(null)
    setPhoneValidationError(null)
    setShakePhone(false)
    setShowProfileModal(true)
  }

  const handleSelfieChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      setNewSelfieFile(file)
      setNewSelfiePreview(URL.createObjectURL(file))
    }
  }

  const handleSaveProfile = async (e?: React.FormEvent, overrideSelfieFile?: File | null): Promise<boolean> => {
    if (e) e.preventDefault()
    if (!token) return false

    setUpdatingProfile(true)
    setUpdateError(null)
    setPhoneValidationError(null)

    // Standard phone number validation
    if (editPhone) {
      const cleanNum = editPhone.replace(/[\s\-\(\)\+]/g, '')
      const looksLikeIndian = cleanNum.length === 10 || (cleanNum.length === 11 && cleanNum.startsWith('0')) || (cleanNum.length === 12 && cleanNum.startsWith('91'))
      
      let isValid = false
      if (looksLikeIndian) {
        isValid = /^(?:91|0)?[6-9]\d{9}$/.test(cleanNum)
      } else {
        isValid = /^[1-9]\d{9,14}$/.test(cleanNum)
      }

      if (!isValid) {
        let errorMsg = 'Please enter a valid mobile number (including country code)'
        if (cleanNum.length === 10 && !/^[6-9]/.test(cleanNum)) {
          errorMsg = 'Invalid Indian number (must start with 6-9). For international numbers, add the country code (e.g. +1...)'
        }
        setPhoneValidationError(errorMsg)
        setShakePhone(true)
        setTimeout(() => setShakePhone(false), 400)
        setUpdatingProfile(false)
        return false
      }
    }

    try {
      const formData = new FormData()
      formData.append('name', editName)
      formData.append('phoneNumber', editPhone)
      
      const fileToUpload = overrideSelfieFile !== undefined ? overrideSelfieFile : newSelfieFile
      if (fileToUpload) {
        formData.append('selfie', fileToUpload)
      }

      const res = await fetch(`${apiUrl}/api/gallery/family/profile/update`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`
        },
        body: formData
      })

      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to update profile')
      }

      const data = await res.json()
      // Save updated profile to localStorage
      localStorage.setItem('mv_circle_profile', JSON.stringify(data.profile))
      setProfile(data.profile)
      setNewSelfieFile(null)
      
      // Update local states
      if (data.profile.selfieGuestId) {
        fetchAuthenticatedSelfie(data.profile.selfieGuestId)
      }

      setShowProfileModal(false)
      // Refresh events to show any newly matched weddings due to selfie change!
      fetchEvents(token)
      return true
    } catch (err: any) {
      setUpdateError(err.message)
      return false
    } finally {
      setUpdatingProfile(false)
    }
  }

  const handleEnterEventGallery = async (ev: CircleEvent) => {
    // 1. Verify that current desktop session is still valid before navigating
    const currentToken = localStorage.getItem('mv_circle_token')
    if (!currentToken) {
      handleLogout()
      return
    }

    try {
      const res = await fetch(`${apiUrl}/api/gallery/family/session-check`, {
        headers: { Authorization: `Bearer ${currentToken}` }
      })
      if (res.status === 401 || res.status === 403) {
        handleLogout()
        return
      }
    } catch (_) {}

    localStorage.setItem(`mv_gallery_token_${ev.slug}`, ev.eventToken)
    const resolvedIsAdmin = Boolean(ev.isUniversalAdmin || ev.guestInfo?.isUniversalAdmin)
    const resolvedRole = (ev.guestInfo?.displayRole || (resolvedIsAdmin ? 'ADMIN' : 'GUEST')).toUpperCase()
    const guestData = {
      ...ev.guestInfo,
      displayRole: resolvedRole,
      isUniversalAdmin: resolvedIsAdmin,
      isBrideOrGroom: resolvedIsAdmin || ['BRIDE', 'GROOM', 'COUPLE', 'ADMIN', 'UNIVERSAL_ADMIN'].includes(resolvedRole),
      hasSelfie: ev.guestInfo.hasSelfie ?? Boolean(selfieUrl || profile?.hasSelfie),
      selfieUrl: ev.guestInfo.selfieUrl || selfieUrl || profile?.selfieUrl || null,
      selfieGuestId: ev.guestInfo.selfieGuestId || profile?.selfieGuestId || profile?.id || null
    }
    localStorage.setItem(`mv_gallery_guest_${ev.slug}`, JSON.stringify(guestData))
    router.push(`/${ev.slug}/gallery/photos`)
  }

  const formatEventDate = (dateStr: string) => {
    try {
      const d = new Date(dateStr)
      return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
    } catch (e) {
      return dateStr
    }
  }

  const getRoleBadgeLabel = (ev: CircleEvent): string | null => {
    const isAdmin = Boolean(ev.isUniversalAdmin || ev.guestInfo?.isUniversalAdmin)
    if (isAdmin) return 'Admin Access'
    const role = String(ev.guestInfo?.displayRole || '').trim().toUpperCase()
    if (role === 'BRIDE') return 'Bride Access'
    if (role === 'GROOM') return 'Groom Access'
    if (role === 'COUPLE') return 'Couple Access'
    return null
  }

  const totalMatchedAcrossEvents = events.reduce((sum, ev) => sum + (ev.matchedCount || 0), 0)
  const firstName = (profile?.name || '').trim().split(/\s+/)[0] || 'Friend'

  // ── Full-Bleed Sanctuary Login Screen (Logged Out) ──
  if (!loading && !token) {
    return (
      <div
        className="force-light mv-sanctuary"
        style={{
          colorScheme: 'light',
          position: 'relative',
          minHeight: '100svh',
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '1.75rem clamp(1.25rem, 4vw, 2.5rem)',
          backgroundColor: '#12100e',
          overflow: 'hidden',
          fontFamily: 'var(--font-jost), Jost, system-ui, sans-serif',
          color: '#ffffff',
        }}
      >
        <img
          src="/sanctuary-bg.webp"
          alt="Wedding evening celebration"
          className="pointer-events-none select-none"
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            objectPosition: 'center 25%',
            opacity: 0.72,
          }}
        />
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'radial-gradient(circle at center, rgba(16,14,12,0.42) 0%, rgba(16,14,12,0.86) 100%)',
          }}
        />

        {/* Top Bar */}
        <header style={{ position: 'relative', zIndex: 2, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <a href="https://www.mistyvisuals.com" target="_blank" rel="noopener noreferrer" style={{ display: 'block' }}>
            <img src="/logo-white.png" alt="Misty Visuals" style={{ height: '38px', width: 'auto', display: 'block' }} />
          </a>
          <a
            href="#mv-store-badges"
            style={{
              color: 'rgba(255,255,255,0.84)',
              fontSize: '0.75rem',
              fontWeight: 500,
              letterSpacing: '0.12em',
              textTransform: 'uppercase',
              textDecoration: 'none',
            }}
          >
            Get the Mobile App
          </a>
        </header>

        {/* Centered Frosted Invitation Card */}
        <main
          style={{
            position: 'relative',
            zIndex: 2,
            margin: 'auto',
            width: '100%',
            maxWidth: '430px',
            background: 'rgba(18, 16, 14, 0.78)',
            backdropFilter: 'blur(24px)',
            WebkitBackdropFilter: 'blur(24px)',
            border: '1px solid rgba(255, 255, 255, 0.16)',
            padding: 'clamp(1.75rem, 5vw, 2.5rem) clamp(1.35rem, 5vw, 2.25rem)',
            color: '#ffffff',
          }}
        >
          <h1
            style={{
              fontFamily: 'var(--font-bodoni), "Bodoni Moda", Georgia, serif',
              fontSize: 'clamp(1.85rem, 3.6vw, 2.25rem)',
              fontWeight: 400,
              lineHeight: 1.12,
              margin: '0 0 0.75rem',
              textAlign: 'center',
              letterSpacing: '-0.01em',
            }}
          >
            Misty Visuals My Circle
          </h1>
          <p
            style={{
              fontSize: '0.875rem',
              color: 'rgba(255,255,255,0.78)',
              textAlign: 'center',
              lineHeight: 1.55,
              margin: '0 0 1.75rem',
            }}
          >
            Sign in once to unlock all your wedding celebrations and find photos of you automatically.
          </p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <button
              type="button"
              onClick={() => setShowLoginModal(true)}
              style={{
                width: '100%',
                padding: '0.88rem 1.15rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.75rem',
                fontSize: '0.8125rem',
                fontWeight: 500,
                letterSpacing: '0.04em',
                background: '#ffffff',
                color: '#1c1a18',
                border: '1px solid #ffffff',
                cursor: 'pointer',
              }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z" />
                <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z" />
                <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z" />
                <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z" />
              </svg>
              <span>Continue with Google</span>
            </button>

            <button
              type="button"
              onClick={() => setShowLoginModal(true)}
              style={{
                width: '100%',
                padding: '0.88rem 1.15rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.75rem',
                fontSize: '0.8125rem',
                fontWeight: 500,
                letterSpacing: '0.04em',
                background: 'rgba(255,255,255,0.1)',
                color: '#ffffff',
                border: '1px solid rgba(255,255,255,0.28)',
                cursor: 'pointer',
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 4.17c.66-.81 1.11-1.93.99-3.06-.96.04-2.13.64-2.82 1.45-.6.7-1.13 1.84-.99 2.94.12 0 .24.01.36.01.9 0 2-.62 2.46-1.34z" />
              </svg>
              <span>Continue with Apple</span>
            </button>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.85rem',
              margin: '1.5rem 0',
              color: 'rgba(255,255,255,0.68)',
              fontSize: '0.75rem',
              letterSpacing: '0.1em',
              textTransform: 'uppercase',
            }}
          >
            <span style={{ flex: 1, height: '1px', background: 'rgba(255,255,255,0.18)' }} />
            <span>or invite code</span>
            <span style={{ flex: 1, height: '1px', background: 'rgba(255,255,255,0.18)' }} />
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault()
              handleJoinByCode()
            }}
            style={{ display: 'flex', gap: '0.5rem', width: '100%' }}
          >
            <input
              id="invite-code-input"
              name="inviteCode"
              aria-label="Enter 6-character invite code"
              autoComplete="off"
              type="text"
              maxLength={6}
              placeholder="A8K2M9"
              value={inviteCodeInput}
              onChange={(e) => {
                setInviteCodeInput(e.target.value.toUpperCase().slice(0, 6))
                if (joinCodeError) setJoinCodeError(null)
              }}
              style={{
                flex: 1,
                minWidth: 0,
                padding: '0.72rem 0.85rem',
                background: 'rgba(255,255,255,0.08)',
                border: '1px solid rgba(255,255,255,0.28)',
                color: '#ffffff',
                fontSize: '0.8125rem',
                fontWeight: 600,
                letterSpacing: '0.2em',
                textTransform: 'uppercase',
                textAlign: 'center',
              }}
            />
            <button
              type="submit"
              disabled={inviteCodeInput.length !== 6 || joiningCode}
              style={{
                padding: '0.72rem 1.25rem',
                background: '#ffffff',
                color: '#161513',
                border: '1px solid #ffffff',
                fontSize: '0.75rem',
                fontWeight: 600,
                letterSpacing: '0.14em',
                textTransform: 'uppercase',
                cursor: inviteCodeInput.length !== 6 ? 'default' : 'pointer',
                opacity: inviteCodeInput.length !== 6 ? 0.55 : 1,
              }}
            >
              {joiningCode ? '...' : 'Enter'}
            </button>
          </form>

          {joinCodeError && (
            <p role="alert" style={{ color: '#fca5a5', fontSize: '0.75rem', margin: '0.65rem 0 0', textAlign: 'center' }}>
              {joinCodeError}
            </p>
          )}
        </main>

        {/* Bottom Store Badges & Verification Note */}
        <footer id="mv-store-badges" style={{ position: 'relative', zIndex: 2, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.75rem' }}>
          <div style={{ display: 'flex', justifyContent: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <a href="https://apps.apple.com/app/id6796633077" target="_blank" rel="noopener noreferrer">
              <img src="/app-store-badge.svg" alt="Download on the App Store" style={{ height: '36px', width: 'auto', display: 'block' }} />
            </a>
            <a href="https://play.google.com/store/apps/details?id=com.mistyvisuals.mycircle" target="_blank" rel="noopener noreferrer">
              <img src="/google-play-badge.svg" alt="Get it on Google Play" style={{ height: '36px', width: 'auto', display: 'block' }} />
            </a>
          </div>
          <p style={{ fontSize: '0.75rem', color: 'rgba(255,255,255,0.72)', margin: 0, textAlign: 'center', maxWidth: '580px' }}>
            Misty Visuals My Circle is a secure private gallery application for wedding guests to access curated celebrations and face-matched photos.
          </p>
        </footer>

        <GuestLoginFlow
          isOpen={showLoginModal}
          onClose={() => setShowLoginModal(false)}
          onSuccess={handleLoginSuccess}
        />
      </div>
    )
  }

  return (
    <div 
      className="force-light"
      style={{
        minHeight: '100vh',
        background: '#faf8f4',
        color: '#1c1a18',
        fontFamily: 'var(--font-jost), Jost, system-ui, sans-serif',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        colorScheme: 'light'
      }}
    >
      {/* ── Global Header Navbar ── */}
      <header style={{
        width: '100%',
        background: '#ffffff',
        borderBottom: '1px solid #ded9cf',
        zIndex: 10,
      }}>
        <div style={{
          maxWidth: '1240px',
          margin: '0 auto',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '1.25rem clamp(1rem, 3vw, 2.25rem)',
        }}>
          <a href="https://www.mistyvisuals.com" target="_blank" rel="noopener noreferrer" style={{ display: 'block' }}>
            <img 
              src="/logo_black.png" 
              alt="Misty Visuals" 
              style={{ height: '38px', width: 'auto', display: 'block', opacity: 1 }} 
            />
          </a>

          {token && profile && (
            <UserAvatarDropdown
              selfieUrl={selfieUrl}
              onProfileClick={openProfile}
              onLogoutClick={handleLogout}
              darkTheme={false}
            />
          )}
        </div>
      </header>

      {/* ── Main Content Container (Editorial Monograph Split) ── */}
      <main style={{
        width: '100%',
        maxWidth: '1240px',
        padding: 'clamp(1.5rem, 4vw, 2.75rem) clamp(1rem, 3vw, 2.25rem) 3rem',
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
      }}>
        {loading ? (
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '6rem 0',
            flex: 1,
          }}>
            <div className="spinner" style={{
              width: '32px',
              height: '32px',
              border: '2px solid #ded9cf',
              borderTop: '2px solid #1c1a18',
              borderRadius: '50%',
              animation: 'spin 1.2s linear infinite',
              marginBottom: '1.25rem'
            }}></div>
            <p style={{ color: '#5c564f', fontSize: '0.75rem', letterSpacing: '0.12em', textTransform: 'uppercase', margin: 0 }}>
              Loading memories...
            </p>
            <style jsx>{`
              @keyframes spin {
                0% { transform: rotate(0deg); }
                100% { transform: rotate(360deg); }
              }
            `}</style>
          </div>
        ) : (
          <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '1.75rem' }}>
            {/* Welcome Row */}
            <div style={{
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'space-between',
              gap: '0.75rem 1.5rem',
              flexWrap: 'wrap',
            }}>
              <h1 style={{
                fontFamily: 'var(--font-bodoni), "Bodoni Moda", Georgia, serif',
                fontSize: 'clamp(1.85rem, 3.2vw, 2.6rem)',
                fontWeight: 400,
                letterSpacing: '-0.02em',
                margin: 0,
                lineHeight: 1.1,
                color: '#1c1a18',
              }}>
                Welcome back, {firstName}
              </h1>
              {events.length > 0 && (
                <p style={{
                  margin: 0,
                  fontSize: '0.875rem',
                  color: '#5c564f',
                }}>
                  {events.length} celebration{events.length > 1 ? 's' : ''} unlocked
                  {totalMatchedAcrossEvents > 0 ? ` · ${totalMatchedAcrossEvents} photos matched to your face` : ''}
                </p>
              )}
            </div>

            {error && (
              <div style={{
                background: '#fff5f5',
                border: '1px solid #feb2b2',
                color: '#c53030',
                padding: '0.85rem 1rem',
                fontSize: '0.8125rem',
                width: '100%',
              }}>
                {error}
              </div>
            )}

            {/* Empty State */}
            {events.length === 0 ? (
              <div style={{
                textAlign: 'center',
                padding: '4.5rem 2rem',
                background: '#ffffff',
                border: '1px dashed #c8c1b4',
                width: '100%',
              }}>
                <h2 style={{
                  fontFamily: 'var(--font-bodoni), "Bodoni Moda", Georgia, serif',
                  fontSize: '1.65rem',
                  fontWeight: 400,
                  margin: '0 0 0.75rem',
                  color: '#1c1a18'
                }}>
                  No celebrations unlocked yet
                </h2>
                <p style={{ color: '#5c564f', fontSize: '0.875rem', lineHeight: 1.6, margin: '0 auto', maxWidth: '46ch' }}>
                  Enter a 6-character invite code below or open a direct wedding link shared by the couple to gather it here.
                </p>
              </div>
            ) : events.length === 1 ? (
              /* ── 1-Gallery Editorial Monograph Split ── */
              (() => {
                const ev = events[0]
                const roleLabel = getRoleBadgeLabel(ev)
                return (
                  <article className="mv-monograph-split" style={{
                    display: 'grid',
                    gridTemplateColumns: '1.35fr 1fr',
                    background: '#ffffff',
                    border: '1px solid #ded9cf',
                    width: '100%',
                  }}>
                    <div
                      onClick={() => handleEnterEventGallery(ev)}
                      className="mv-monograph-media"
                      style={{
                        position: 'relative',
                        minHeight: '460px',
                        overflow: 'hidden',
                        background: '#1c1a18',
                        cursor: 'pointer',
                      }}
                    >
                      {ev.coverPhotoUrl || ev.coverPhotoSquareUrl ? (
                        <img
                          src={ev.coverPhotoUrl || ev.coverPhotoSquareUrl || ''}
                          alt={ev.title}
                          style={{
                            width: '100%',
                            height: '100%',
                            objectFit: 'cover',
                            objectPosition: 'center 25%',
                            display: 'block',
                            transition: 'transform 0.6s cubic-bezier(0.22, 1, 0.36, 1)',
                          }}
                          className="cover-img"
                        />
                      ) : (
                        <div style={{
                          width: '100%',
                          height: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: 'rgba(255,255,255,0.4)',
                        }}>
                          <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
                            <rect x="3" y="5" width="18" height="14" rx="2" />
                            <circle cx="8.5" cy="10" r="1.5" />
                            <path d="M21 15l-5-5L5 19" />
                          </svg>
                        </div>
                      )}

                      {roleLabel && (
                        <span style={{
                          position: 'absolute',
                          top: '1.15rem',
                          left: '1.15rem',
                          background: 'rgba(255,255,255,0.94)',
                          color: '#1c1a18',
                          padding: '0.38rem 0.72rem',
                          fontSize: '0.6875rem',
                          fontWeight: 600,
                          letterSpacing: '0.12em',
                          textTransform: 'uppercase',
                        }}>
                          {roleLabel}
                        </span>
                      )}

                      {ev.allowDownloads === false && !ev.isUniversalAdmin && !ev.guestInfo?.isUniversalAdmin && (
                        <span style={{
                          position: 'absolute',
                          top: '1.15rem',
                          right: '1.15rem',
                          background: 'rgba(20,18,16,0.82)',
                          color: '#fbbf24',
                          padding: '0.38rem 0.72rem',
                          fontSize: '0.6875rem',
                          fontWeight: 600,
                          letterSpacing: '0.1em',
                          textTransform: 'uppercase',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem',
                        }}>
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                            <rect x="3" y="11" width="18" height="11" rx="2" />
                            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                          </svg>
                          App Only
                        </span>
                      )}

                      {ev.matchedCount > 0 && (
                        <span style={{
                          position: 'absolute',
                          bottom: '1.15rem',
                          left: '1.15rem',
                          background: 'rgba(20,18,16,0.8)',
                          backdropFilter: 'blur(8px)',
                          color: '#ffffff',
                          padding: '0.45rem 0.8rem',
                          fontSize: '0.6875rem',
                          fontWeight: 500,
                          letterSpacing: '0.12em',
                          textTransform: 'uppercase',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.4rem',
                        }}>
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                            <path d="M12 2l2.4 7.4H22l-6.2 4.5 2.4 7.4L12 16.8l-6.2 4.5 2.4-7.4L2 9.4h7.6z" />
                          </svg>
                          {ev.matchedCount} Matched Photo{ev.matchedCount > 1 ? 's' : ''}
                        </span>
                      )}
                    </div>

                    <div className="mv-monograph-dossier" style={{
                      padding: 'clamp(1.5rem, 3vw, 2.35rem)',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: '1.5rem',
                    }}>
                      <div>
                        <h2 style={{
                          fontFamily: 'var(--font-bodoni), "Bodoni Moda", Georgia, serif',
                          fontSize: 'clamp(1.75rem, 2.6vw, 2.35rem)',
                          fontWeight: 400,
                          lineHeight: 1.12,
                          letterSpacing: '-0.015em',
                          margin: '0 0 0.5rem',
                          color: '#1c1a18',
                        }}>
                          {ev.title}
                        </h2>
                        <p style={{
                          fontSize: '0.75rem',
                          letterSpacing: '0.14em',
                          textTransform: 'uppercase',
                          color: '#5c564f',
                          margin: 0,
                        }}>
                          {formatEventDate(ev.date)}{ev.stage ? ` · ${ev.stage}` : ''}
                        </p>
                      </div>

                      <div style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(3, 1fr)',
                        borderTop: '1px solid #ded9cf',
                        borderBottom: '1px solid #ded9cf',
                        padding: '1.1rem 0',
                        gap: '0.75rem',
                      }}>
                        <div>
                          <span style={{
                            display: 'block',
                            fontFamily: 'var(--font-bodoni), "Bodoni Moda", Georgia, serif',
                            fontSize: '1.6rem',
                            fontWeight: 500,
                            color: '#1c1a18',
                            lineHeight: 1.1,
                            fontVariantNumeric: 'tabular-nums',
                          }}>
                            {(ev.totalPhotoCount ?? 0).toLocaleString()}
                          </span>
                          <span style={{
                            display: 'block',
                            fontSize: '0.6875rem',
                            letterSpacing: '0.08em',
                            textTransform: 'uppercase',
                            color: '#756e65',
                            marginTop: '0.25rem',
                          }}>
                            Photographs
                          </span>
                        </div>
                        <div>
                          <span style={{
                            display: 'block',
                            fontFamily: 'var(--font-bodoni), "Bodoni Moda", Georgia, serif',
                            fontSize: '1.6rem',
                            fontWeight: 500,
                            color: '#1c1a18',
                            lineHeight: 1.1,
                            fontVariantNumeric: 'tabular-nums',
                          }}>
                            {ev.matchedCount}
                          </span>
                          <span style={{
                            display: 'block',
                            fontSize: '0.6875rem',
                            letterSpacing: '0.08em',
                            textTransform: 'uppercase',
                            color: '#756e65',
                            marginTop: '0.25rem',
                          }}>
                            My Photos
                          </span>
                        </div>
                        <div>
                          <span style={{
                            display: 'block',
                            fontFamily: 'var(--font-bodoni), "Bodoni Moda", Georgia, serif',
                            fontSize: '1.6rem',
                            fontWeight: 500,
                            color: '#1c1a18',
                            lineHeight: 1.1,
                            fontVariantNumeric: 'tabular-nums',
                          }}>
                            {ev.highlightsPhotoCount ?? 0}
                          </span>
                          <span style={{
                            display: 'block',
                            fontSize: '0.6875rem',
                            letterSpacing: '0.08em',
                            textTransform: 'uppercase',
                            color: '#756e65',
                            marginTop: '0.25rem',
                          }}>
                            Highlights
                          </span>
                        </div>
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                        <button
                          type="button"
                          onClick={() => handleEnterEventGallery(ev)}
                          style={{
                            width: '100%',
                            padding: '0.95rem 1.5rem',
                            background: '#1c1a18',
                            color: '#ffffff',
                            border: '1px solid #1c1a18',
                            fontSize: '0.75rem',
                            fontWeight: 500,
                            letterSpacing: '0.16em',
                            textTransform: 'uppercase',
                            cursor: 'pointer',
                          }}
                        >
                          Open Full Gallery
                        </button>
                        <button
                          type="button"
                          onClick={() => handleEnterEventGallery(ev)}
                          style={{
                            width: '100%',
                            padding: '0.92rem 1.5rem',
                            background: 'transparent',
                            color: '#1c1a18',
                            border: '1px solid #c8c1b4',
                            fontSize: '0.75rem',
                            fontWeight: 500,
                            letterSpacing: '0.15em',
                            textTransform: 'uppercase',
                            cursor: 'pointer',
                          }}
                        >
                          {ev.matchedCount > 0 ? `View My ${ev.matchedCount} Matched Photos` : 'Explore Your Gallery'}
                        </button>
                      </div>
                    </div>
                  </article>
                )
              })()
            ) : (
              /* ── Multi-Gallery Editorial Grid ── */
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: '1.75rem',
                width: '100%',
              }} className="stories-grid">
                {events.map((ev) => {
                  const roleLabel = getRoleBadgeLabel(ev)
                  return (
                    <article
                      key={ev.id}
                      onClick={() => handleEnterEventGallery(ev)}
                      style={{
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        background: '#ffffff',
                        border: '1px solid #ded9cf',
                        transition: 'border-color 0.2s ease, transform 0.25s ease',
                      }}
                      className="story-card"
                    >
                      <div style={{
                        aspectRatio: '3/2',
                        overflow: 'hidden',
                        background: '#f0ede6',
                        position: 'relative',
                      }} className="cover-container">
                        {ev.coverPhotoSquareUrl || ev.coverPhotoUrl ? (
                          <img
                            src={ev.coverPhotoSquareUrl || ev.coverPhotoUrl || ''}
                            alt={ev.title}
                            style={{
                              width: '100%',
                              height: '100%',
                              objectFit: 'cover',
                              transition: 'transform 0.4s ease-out',
                              display: 'block',
                            }}
                            className="cover-img"
                          />
                        ) : (
                          <div style={{
                            width: '100%',
                            height: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: '#b5afa5',
                          }}>
                            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
                              <rect x="3" y="5" width="18" height="14" rx="2" />
                              <circle cx="8.5" cy="10" r="1.5" />
                              <path d="M21 15l-5-5L5 19" />
                            </svg>
                          </div>
                        )}

                        {roleLabel && (
                          <span style={{
                            position: 'absolute',
                            top: '0.75rem',
                            left: '0.75rem',
                            background: 'rgba(255,255,255,0.94)',
                            color: '#1c1a18',
                            fontWeight: 600,
                            fontSize: '0.6875rem',
                            letterSpacing: '0.1em',
                            textTransform: 'uppercase',
                            padding: '0.3rem 0.6rem',
                          }}>
                            {roleLabel}
                          </span>
                        )}

                        {ev.allowDownloads === false && !ev.isUniversalAdmin && !ev.guestInfo?.isUniversalAdmin && (
                          <span style={{
                            position: 'absolute',
                            top: '0.75rem',
                            right: '0.75rem',
                            background: 'rgba(20,18,16,0.82)',
                            color: '#fbbf24',
                            fontWeight: 600,
                            fontSize: '0.6875rem',
                            letterSpacing: '0.08em',
                            textTransform: 'uppercase',
                            padding: '0.3rem 0.6rem',
                          }}>
                            App Only
                          </span>
                        )}

                        {ev.matchedCount > 0 && (
                          <span style={{
                            position: 'absolute',
                            bottom: '0.75rem',
                            right: '0.75rem',
                            background: 'rgba(20,18,16,0.8)',
                            backdropFilter: 'blur(4px)',
                            color: '#ffffff',
                            fontWeight: 500,
                            fontSize: '0.6875rem',
                            letterSpacing: '0.08em',
                            textTransform: 'uppercase',
                            padding: '0.35rem 0.65rem',
                          }}>
                            {ev.matchedCount} Matched
                          </span>
                        )}
                      </div>

                      <div style={{ padding: '1.25rem' }}>
                        <h2 style={{
                          fontFamily: 'var(--font-bodoni), "Bodoni Moda", Georgia, serif',
                          fontSize: '1.35rem',
                          fontWeight: 400,
                          color: '#1c1a18',
                          margin: '0 0 0.3rem',
                          lineHeight: 1.2,
                        }}>
                          {ev.title}
                        </h2>
                        <p style={{
                          fontSize: '0.75rem',
                          fontWeight: 400,
                          letterSpacing: '0.1em',
                          textTransform: 'uppercase',
                          color: '#5c564f',
                          margin: 0,
                        }}>
                          {formatEventDate(ev.date)}
                          {ev.totalPhotoCount ? ` · ${ev.totalPhotoCount.toLocaleString()} Photos` : ''}
                        </p>
                      </div>
                    </article>
                  )
                })}
              </div>
            )}

            {/* ── Balanced Bottom Utility Band ── */}
            <div className="mv-utility-band" style={{
              display: 'grid',
              gridTemplateColumns: '1.2fr 1fr',
              gap: '1.25rem',
              width: '100%',
            }}>
              <div style={{
                background: '#ffffff',
                border: '1px solid #ded9cf',
                padding: '1.35rem 1.5rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '1rem',
                flexWrap: 'wrap',
              }}>
                <div>
                  <h3 style={{
                    fontSize: '0.8125rem',
                    fontWeight: 600,
                    letterSpacing: '0.08em',
                    textTransform: 'uppercase',
                    margin: '0 0 0.2rem',
                    color: '#1c1a18',
                  }}>
                    Join Another Wedding
                  </h3>
                  <p style={{ fontSize: '0.8125rem', color: '#5c564f', margin: 0 }}>
                    Enter the 6-character code from your host.
                  </p>
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    handleJoinByCode()
                  }}
                  style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}
                >
                  <input
                    id="invite-code-input"
                    name="inviteCode"
                    aria-label="Enter 6-character invite code"
                    autoComplete="off"
                    type="text"
                    maxLength={6}
                    placeholder="A8K2M9"
                    value={inviteCodeInput}
                    onChange={(e) => {
                      setInviteCodeInput(e.target.value.toUpperCase().slice(0, 6))
                      if (joinCodeError) setJoinCodeError(null)
                    }}
                    style={{
                      width: '148px',
                      padding: '0.68rem 0.85rem',
                      border: '1px solid #c8c1b4',
                      background: '#faf8f4',
                      color: '#1c1a18',
                      fontSize: '0.8125rem',
                      fontWeight: 600,
                      letterSpacing: '0.2em',
                      textTransform: 'uppercase',
                      textAlign: 'center',
                    }}
                  />
                  <button
                    type="submit"
                    disabled={inviteCodeInput.length !== 6 || joiningCode}
                    style={{
                      padding: '0.72rem 1.25rem',
                      background: '#1c1a18',
                      color: '#ffffff',
                      border: '1px solid #1c1a18',
                      fontSize: '0.75rem',
                      fontWeight: 500,
                      letterSpacing: '0.14em',
                      textTransform: 'uppercase',
                      cursor: inviteCodeInput.length !== 6 ? 'default' : 'pointer',
                      opacity: inviteCodeInput.length !== 6 ? 0.45 : 1,
                    }}
                  >
                    {joiningCode ? '...' : 'Join'}
                  </button>
                </form>
                {joinCodeError && (
                  <p role="alert" style={{ color: '#c53030', fontSize: '0.75rem', margin: 0, width: '100%' }}>
                    {joinCodeError}
                  </p>
                )}
              </div>

              <div style={{
                background: '#ffffff',
                border: '1px solid #ded9cf',
                padding: '1.35rem 1.5rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '1rem',
                flexWrap: 'wrap',
              }}>
                <div>
                  <h3 style={{
                    fontSize: '0.8125rem',
                    fontWeight: 600,
                    letterSpacing: '0.08em',
                    textTransform: 'uppercase',
                    margin: '0 0 0.2rem',
                    color: '#1c1a18',
                  }}>
                    My Circle Mobile App
                  </h3>
                  <p style={{ fontSize: '0.8125rem', color: '#5c564f', margin: 0 }}>
                    Instant notifications &amp; offline viewing.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <a href="https://apps.apple.com/app/id6796633077" target="_blank" rel="noopener noreferrer">
                    <img src="/app-store-badge.svg" alt="Download on the App Store" style={{ height: '34px', width: 'auto', display: 'block' }} />
                  </a>
                  <a href="https://play.google.com/store/apps/details?id=com.mistyvisuals.mycircle" target="_blank" rel="noopener noreferrer">
                    <img src="/google-play-badge.svg" alt="Get it on Google Play" style={{ height: '34px', width: 'auto', display: 'block' }} />
                  </a>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
      
      {/* ── Footer / App Info (Required for Google Verification) ── */}
      <footer style={{
        width: '100%',
        borderTop: '1px solid #ded9cf',
        background: '#ffffff',
        padding: '2.25rem clamp(1rem, 3vw, 2.25rem)',
        textAlign: 'center',
      }}>
        <p style={{
          fontSize: '0.75rem',
          color: '#1c1a18',
          fontWeight: 500,
          letterSpacing: '0.1em',
          textTransform: 'uppercase',
          margin: 0
        }}>
          Misty Visuals My Circle
        </p>
        <p style={{
          fontSize: '0.8125rem',
          color: '#5c564f',
          maxWidth: '640px',
          lineHeight: 1.55,
          margin: '0.4rem auto 0'
        }}>
          Misty Visuals My Circle is a secure private gallery application that allows wedding guests to easily access their photos, view curated event galleries, and download high-quality images captured during the wedding celebrations.
        </p>
      </footer>

      

      {/* ── My Profile Modal (Linen Aesthetic) ── */}
      {showProfileModal && profile && (
        <div 
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(28, 26, 24, 0.4)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 100,
            padding: '1rem'
          }}
        >
          <div 
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#ffffff',
              border: '1px solid #ddd8d0',
            borderRadius: '2px',
            width: '100%',
            maxWidth: '480px',
            boxShadow: '0 10px 40px rgba(0, 0, 0, 0.08)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden'
          }}>
            {/* Modal Header */}
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '1.5rem 2rem',
              borderBottom: '1px solid #f0ede8'
            }}>
              <h2 style={{
                fontSize: '0.875rem',
                fontWeight: 600,
                letterSpacing: '0.12em',
                textTransform: 'uppercase',
                margin: 0,
                color: '#1c1a18'
              }}>
                Edit Profile
              </h2>
              <button 
                onClick={() => setShowProfileModal(false)}
                style={{
                  background: 'none',
                  border: 'none',
                  fontSize: '1.25rem',
                  cursor: 'pointer',
                  color: '#8c867e',
                  lineHeight: 1,
                  padding: 0
                }}
              >
                &times;
              </button>
            </div>

            {/* Modal Form */}
            <form onSubmit={handleSaveProfile} style={{ padding: '2rem' }}>
              {updateError && (
                <div style={{
                  background: '#fff5f5',
                  border: '1px solid #feb2b2',
                  color: '#c53030',
                  padding: '0.75rem 1rem',
                  borderRadius: '2px',
                  fontSize: '0.75rem',
                  marginBottom: '1.5rem'
                }}>
                  {updateError}
                </div>
              )}

              {/* Selfie Avatar Section */}
              <div style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                marginBottom: '2rem'
              }}>
                <div style={{
                  width: '90px',
                  height: '90px',
                  borderRadius: '50%',
                  overflow: 'hidden',
                  background: '#f8f7f3',
                  border: '1px solid #ddd8d0',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  position: 'relative',
                  marginBottom: '1rem'
                }}>
                  {newSelfiePreview || selfieUrl ? (
                    <img 
                      src={newSelfiePreview || selfieUrl || ''} 
                      alt="Selfie Preview" 
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                  ) : (
                    <span style={{ fontSize: '2rem', color: '#ddd8d0' }}>👤</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setShowCameraCaptureModal(true)}
                  style={{
                    background: 'none',
                    border: '1px solid #ddd8d0',
                    color: '#1c1a18',
                    padding: '0.4rem 1rem',
                    fontSize: '0.6875rem',
                    fontWeight: 500,
                    letterSpacing: '0.08em',
                    textTransform: 'uppercase',
                    cursor: 'pointer',
                    borderRadius: '2px'
                  }}
                >
                  Change Selfie
                </button>
                <p style={{
                  fontSize: '0.625rem',
                  color: '#8c867e',
                  marginTop: '0.5rem',
                  textAlign: 'center'
                }}>
                  Take a clear close-up selfie using your camera to find your wedding photos automatically.
                </p>
              </div>

              {/* Fields */}
              <div style={{ marginBottom: '1.25rem' }}>
                <label style={{
                  display: 'block',
                  fontSize: '0.625rem',
                  fontWeight: 600,
                  letterSpacing: '0.12em',
                  textTransform: 'uppercase',
                  color: '#8c867e',
                  marginBottom: '0.5rem'
                }}>
                  Email Address
                </label>
                <div style={{
                  width: '100%',
                  padding: '0.75rem 1rem',
                  border: '1px solid #ddd8d0',
                  borderRadius: '2px',
                  fontSize: '0.8125rem',
                  fontFamily: 'Montserrat, sans-serif',
                  color: '#8c867e',
                  background: '#f8f7f3',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  boxSizing: 'border-box'
                }}>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#b5b0aa" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
                    <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
                  </svg>
                  {profile?.email}
                </div>
              </div>

              <div style={{ marginBottom: '1.25rem' }}>
                <label 
                  htmlFor="profile-full-name"
                  style={{
                    display: 'block',
                    fontSize: '0.625rem',
                    fontWeight: 600,
                    letterSpacing: '0.12em',
                    textTransform: 'uppercase',
                    color: '#8c867e',
                    marginBottom: '0.5rem'
                  }}
                >
                  Full Name
                </label>
                <input 
                  id="profile-full-name"
                  name="name"
                  autoComplete="name"
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '0.75rem 1rem',
                    border: '1px solid #ddd8d0',
                    borderRadius: '2px',
                    fontSize: '0.8125rem',
                    fontFamily: 'Montserrat, sans-serif',
                    color: '#1c1a18',
                    background: '#ffffff'
                  }}
                />
              </div>

              <div style={{ marginBottom: '2.5rem' }}>
                <label 
                  htmlFor="profile-phone-number"
                  style={{
                    display: 'block',
                    fontSize: '0.625rem',
                    fontWeight: 600,
                    letterSpacing: '0.12em',
                    textTransform: 'uppercase',
                    color: '#8c867e',
                    marginBottom: '0.5rem'
                  }}
                >
                  Phone Number
                </label>
                <input 
                  id="profile-phone-number"
                  name="phoneNumber"
                  autoComplete="tel"
                  type="text"
                  value={editPhone}
                  onChange={(e) => {
                    setEditPhone(e.target.value)
                    if (phoneValidationError) setPhoneValidationError(null)
                  }}
                  placeholder="e.g. +91 98765 43210"
                  style={{
                    width: '100%',
                    padding: '0.75rem 1rem',
                    border: phoneValidationError ? '1px solid #ff4d4d' : '1px solid #ddd8d0',
                    borderRadius: '2px',
                    fontSize: '0.8125rem',
                    fontFamily: 'Montserrat, sans-serif',
                    color: '#1c1a18',
                    background: '#ffffff',
                    outline: 'none',
                    animation: shakePhone ? 'shake 0.4s ease-in-out' : 'none'
                  }}
                />
                {phoneValidationError && (
                  <div style={{
                    fontFamily: 'Montserrat, sans-serif',
                    fontSize: '0.7rem',
                    color: '#ff4d4d',
                    marginTop: '0.5rem',
                    textAlign: 'left'
                  }}>
                    {phoneValidationError}
                  </div>
                )}
              </div>

              {updateError && (
                <div style={{
                  fontFamily: 'Montserrat, sans-serif',
                  fontSize: '0.75rem',
                  color: '#dc2626',
                  marginBottom: '1rem',
                  textAlign: 'center',
                  background: '#fef2f2',
                  padding: '0.65rem 0.85rem',
                  borderRadius: '2px',
                  border: '1px solid #fecaca'
                }}>
                  {updateError}
                </div>
              )}

              {/* Actions */}
              <div style={{ display: 'flex', gap: '1rem' }}>
                <button
                  type="button"
                  onClick={() => setShowProfileModal(false)}
                  style={{
                    flex: 1,
                    background: 'none',
                    border: '1px solid #ddd8d0',
                    color: '#8c867e',
                    padding: '0.85rem 1.5rem',
                    fontSize: '0.6875rem',
                    fontWeight: 500,
                    letterSpacing: '0.1em',
                    textTransform: 'uppercase',
                    cursor: 'pointer',
                    borderRadius: '2px'
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updatingProfile}
                  style={{
                    flex: 1,
                    background: '#1c1a18',
                    border: '1px solid #1c1a18',
                    color: '#ffffff',
                    padding: '0.85rem 1.5rem',
                    fontSize: '0.6875rem',
                    fontWeight: 500,
                    letterSpacing: '0.1em',
                    textTransform: 'uppercase',
                    cursor: 'pointer',
                    borderRadius: '2px'
                  }}
                >
                  {updatingProfile ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <GuestLoginFlow
        isOpen={showLoginModal}
        onClose={() => setShowLoginModal(false)}
        onSuccess={handleLoginSuccess}
      />

      <CameraCaptureModal
        isOpen={showCameraCaptureModal}
        onClose={() => {
          setShowCameraCaptureModal(false)
          setValidationStatus('idle')
          setSelfieError('')
        }}
        onCapture={handleCameraCapture}
        status={validationStatus}
        feedbackMessage={selfieError}
        onContinue={async () => {
          if (newSelfieFile) {
            const success = await handleSaveProfile(undefined, newSelfieFile)
            if (success) {
              setShowCameraCaptureModal(false)
              setValidationStatus('idle')
              setSelfieError('')
              setShowProfileModal(false)
            } else {
              setValidationStatus('rejected')
              setSelfieError(updateError || 'Failed to save selfie. Please try again.')
            }
          } else {
            setShowCameraCaptureModal(false)
            setValidationStatus('idle')
            setSelfieError('')
            setShowProfileModal(false)
          }
        }}
        onRetake={() => {
          setValidationStatus('idle')
          setSelfieError('')
        }}
      />

      {/* Styled Grid Scaling rules */}
      <style dangerouslySetInnerHTML={{ __html: `
        @media (max-width: 960px) {
          .mv-monograph-split { grid-template-columns: 1fr !important; }
          .mv-monograph-media { min-height: 280px !important; }
          .mv-utility-band { grid-template-columns: 1fr !important; }
          .stories-grid { grid-template-columns: repeat(2, 1fr) !important; }
        }
        @media (max-width: 560px) {
          .stories-grid { grid-template-columns: 1fr !important; }
        }
        
        .story-card:hover {
          border-color: #1c1a18 !important;
          transform: translateY(-2px);
        }
        .story-card:hover .cover-img,
        .mv-monograph-split:hover .cover-img {
          transform: scale(1.02);
        }
        @keyframes shake {
          0%, 100% { transform: translateX(0); }
          20%, 60% { transform: translateX(-6px); }
          40%, 80% { transform: translateX(6px); }
        }
      `}} />
    </div>
  )
}
