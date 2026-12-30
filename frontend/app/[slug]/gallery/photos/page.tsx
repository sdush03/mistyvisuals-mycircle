'use client'

import React, { useState, useEffect, useRef, use, useMemo, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { CameraCaptureModal } from '@/components/CameraCaptureModal'
import { UserAvatarDropdown } from '@/components/UserAvatarDropdown'
import { buildStoreLinks, detectMobileDevice } from '@/lib/mobileDevice'


type Props = {
  params: Promise<{ slug: string }>
}

export default function GuestGalleryPhotos({ params }: Props) {
  const { slug } = use(params)
  const router = useRouter()
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || ''
  const fileInputRef = useRef<HTMLInputElement>(null)


  
  const [event, setEvent] = useState<any>(null)
  const [loadingEvent, setLoadingEvent] = useState<boolean>(true)
  const [guest, setGuest] = useState<any>(null)
  const [isProfileSynced, setIsProfileSynced] = useState(false)
  const [photos, setPhotos] = useState<any[]>([])
  const [hasSearched, setHasSearched] = useState(false)
  const [searching, setSearching] = useState(false)
  const [selfiePreview, setSelfiePreview] = useState<string | null>(null)
  const [isMobileDevice, setIsMobileDevice] = useState(false)
  const [devicePlatform, setDevicePlatform] = useState<'ios' | 'android' | 'other'>('other')

  useEffect(() => {
    const { isMobile, platform } = detectMobileDevice()
    if (isMobile) {
      setIsMobileDevice(true)
      setDevicePlatform(platform)
    }
  }, [])

  // Helper to fetch selfie image with auth and return a blob URL
  const fetchAuthenticatedSelfie = async (selfieGuestId: number) => {
    const token = localStorage.getItem(`mv_gallery_token_${slug}`)
    if (!token) return
    try {
      const res = await fetch(`${apiUrl}/api/gallery/family/selfie/${selfieGuestId}?t=${Date.now()}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      })
      if (res.ok) {
        const blob = await res.blob()
        setSelfiePreview(prev => {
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

  // Cleanup selfiePreview Blob URL on unmount
  useEffect(() => {
    return () => {
      if (selfiePreview && selfiePreview.startsWith('blob:')) {
        URL.revokeObjectURL(selfiePreview)
      }
    }
  }, [selfiePreview])

  const handleLogout = useCallback(() => {
    if (typeof window !== 'undefined' && (window as any).google?.accounts?.id) {
      try {
        (window as any).google.accounts.id.disableAutoSelect()
      } catch (_) {}
    }
    // Clear ALL gallery and circle tokens — not just current slug
    const keysToRemove: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (
        key?.startsWith('mv_gallery_token_') ||
        key?.startsWith('mv_gallery_guest_') ||
        key === 'mv_circle_token' ||
        key === 'mv_circle_profile'
      ) {
        keysToRemove.push(key)
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k))
    window.location.replace('/')
  }, [])

  const [activePhoto, setActivePhoto] = useState<any | null>(null)
  const [loadingMatched, setLoadingMatched] = useState(false)

  const isVideoUrl = useCallback((url: any) => {
    if (!url || typeof url !== 'string') return false
    const clean = url.split('?')[0].toLowerCase()
    return clean.endsWith('.mp4') || clean.endsWith('.mov') || clean.endsWith('.m4v') || clean.endsWith('.webm')
  }, [])

  const isVideoItem = useCallback((photo: any) => {
    if (!photo) return false
    if (photo.isVideo) return true
    return isVideoUrl(photo.r2Url) || isVideoUrl(photo.filename) || isVideoUrl(photo.url) || isVideoUrl(photo.file_url)
  }, [isVideoUrl])

  // Dynamically resolve on-the-fly resized image URL for gallery grid
  const getThumbnailUrl = useCallback((photo: any, width = 400) => {
    if (!photo) return ''

    const isVideo = isVideoItem(photo)

    if (isVideo) {
      // For video items, source MUST be an image thumbnail, NEVER a video file!
      const thumb =
        (!isVideoUrl(photo.thumbnailUrl) ? photo.thumbnailUrl : '') ||
        (!isVideoUrl(photo.coverUrl) ? photo.coverUrl : '') ||
        (!isVideoUrl(photo.posterUrl) ? photo.posterUrl : '') ||
        (!isVideoUrl(photo.exif?.coverUrl) ? photo.exif?.coverUrl : '') ||
        (!isVideoUrl(photo.exif?.posterUrl) ? photo.exif?.posterUrl : '') ||
        (!isVideoUrl(photo.exif?.thumbnailUrl) ? photo.exif?.thumbnailUrl : '') ||
        (!isVideoUrl(photo.url) ? photo.url : '') ||
        ''

      if (thumb) {
        if (thumb.startsWith('/api/gallery/resize')) {
          return thumb
        }
        return `/api/gallery/resize?url=${encodeURIComponent(thumb)}&w=${width}&q=75`
      }

      // If no explicit thumbnail URL, derive standard R2 thumbnail path from r2Url
      const videoSrc = photo.r2Url || photo.url || photo.file_url || ''
      if (videoSrc && typeof videoSrc === 'string' && (videoSrc.includes('/photos/') || videoSrc.includes('/videos/'))) {
        const clean = videoSrc.split('?')[0]
        const fn = photo.filename || clean.substring(clean.lastIndexOf('/') + 1)
        const baseName = fn.replace(/\.[^/.]+$/, '')
        const derivedThumb = videoSrc.includes('/videos/')
          ? clean.replace('/videos/' + fn, `/thumbnails/thumb_${baseName}.jpg`)
          : clean.replace('/photos/' + fn, `/thumbnails/thumb_${baseName}.jpg`)
        return `/api/gallery/resize?url=${encodeURIComponent(derivedThumb)}&w=${width}&q=75`
      }

      if (event?.coverPhotoMobileUrl || event?.coverPhotoUrl) {
        return event.coverPhotoMobileUrl || event.coverPhotoUrl
      }

      return ''
    }

    // Normal photos (images) — check for pre-generated R2 thumbnail first.
    // Photos uploaded after the thumb-upload rollout have thumbnailUrl pointing
    // directly to a 600px JPEG on R2; return it straight without the resize proxy.
    const r2Thumb = photo.thumbnailUrl
    if (r2Thumb && typeof r2Thumb === 'string') {
      const t = r2Thumb.trim()
      if (
        t &&
        !t.startsWith('/api/gallery/resize') &&
        !t.startsWith('file:') &&
        !t.startsWith('data:')
      ) {
        return t
      }
    }

    // Direct pre-generated thumbnail derived from R2 photos path:
    const r2Src = photo.r2Url || photo.url || photo.file_url || ''
    if (r2Src && typeof r2Src === 'string' && r2Src.includes('/photos/')) {
      const clean = r2Src.split('?')[0]
      const fn = clean.substring(clean.lastIndexOf('/') + 1)
      return clean.replace('/photos/' + fn, `/thumbnails/thumb_${fn}`)
    }

    // Priority 2: On-the-fly resize fallback for photos without standard /photos/ path
    if (r2Src) {
      return `/api/gallery/resize?url=${encodeURIComponent(r2Src)}&w=${width}&q=75`
    }

    return ''
  }, [isVideoItem, isVideoUrl])

  const handleImageError = useCallback((e: React.SyntheticEvent<HTMLImageElement>, photo: any) => {
    const target = e.currentTarget
    const isVideo = isVideoItem(photo)

    if (isVideo) {
      // For videos, try direct thumbnail image URL without resize proxy
      const directThumb =
        (!isVideoUrl(photo.thumbnailUrl) ? photo.thumbnailUrl : '') ||
        (!isVideoUrl(photo.coverUrl) ? photo.coverUrl : '') ||
        (!isVideoUrl(photo.posterUrl) ? photo.posterUrl : '') ||
        (!isVideoUrl(photo.exif?.coverUrl) ? photo.exif?.coverUrl : '') ||
        (!isVideoUrl(photo.exif?.posterUrl) ? photo.exif?.posterUrl : '') ||
        (!isVideoUrl(photo.exif?.thumbnailUrl) ? photo.exif?.thumbnailUrl : '') ||
        ''

      if (directThumb && target.src !== directThumb) {
        target.src = directThumb
        return
      }

      // Try derived R2 thumbnails
      const videoSrc = photo.r2Url || photo.url || photo.file_url || ''
      if (videoSrc && typeof videoSrc === 'string' && videoSrc.includes('/photos/')) {
        const clean = videoSrc.split('?')[0]
        const fn = photo.filename || clean.substring(clean.lastIndexOf('/') + 1)
        const baseName = fn.replace(/\.[^/.]+$/, '')
        const derived = clean.replace('/photos/' + fn, `/thumbnails/thumb_${baseName}.jpg`)
        if (target.src !== derived) {
          target.src = derived
          return
        }
        const altDerived = clean.replace('/photos/' + fn, `/thumbnails/thumb_${fn}.jpg`)
        if (target.src !== altDerived) {
          target.src = altDerived
          return
        }
      }

      target.classList.add('loaded')
      return
    }

    // Normal photo fallback
    const fallback = photo.r2Url || photo.url || photo.file_url
    if (!fallback) {
      target.classList.add('loaded')
      return
    }

    // Lock to R2 CDN if the photo has an existing R2 thumbnail!
    // Never punish the VPS /api/gallery/resize for client network drops or CDN timeouts.
    const r2Thumb = photo.thumbnailUrl
    const hasCdnThumb = Boolean(
      r2Thumb &&
      typeof r2Thumb === 'string' &&
      !r2Thumb.startsWith('/api/gallery/resize') &&
      !r2Thumb.startsWith('file:') &&
      !r2Thumb.startsWith('data:')
    )

    if (hasCdnThumb) {
      // Photo has a pre-generated R2 thumbnail. Fall back to original high-res R2 URL if needed,
      // but never to /api/gallery/resize!
      if (target.src !== fallback && fallback) {
        target.src = fallback
      } else {
        target.classList.add('loaded')
      }
      return
    }

    const resizeUrl = `/api/gallery/resize?url=${encodeURIComponent(fallback)}&w=400&q=75`

    // Priority 2: Only for photos with NO pre-existing thumbnail, try resize
    if (target.src !== resizeUrl && !target.src.includes('/api/gallery/resize')) {
      target.src = resizeUrl
      return
    }

    // Priority 3: Only if resize also fails, fall back to high-res original
    if (target.src !== fallback) {
      target.src = fallback
    } else {
      target.classList.add('loaded')
    }
  }, [isVideoItem, isVideoUrl])

  // Profile states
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
  
  // Bulk download states
  const [showBulkDownloadModal, setShowBulkDownloadModal] = useState(false)
  const [bulkDownloadPinInput, setBulkDownloadPinInput] = useState('')
  const [bulkDownloadError, setBulkDownloadError] = useState('')
  const [downloadingZip, setDownloadingZip] = useState(false)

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
    if (!showProfileModal) {
      setValidationStatus('idle')
      setSelfieError('')
      setShowCameraCaptureModal(false)
    }
  }, [showProfileModal])

  // Tabs & Views
  const [viewMode, setViewMode] = useState<'matched' | 'all' | 'favorites'>('all')
  const [favoritesList, setFavoritesList] = useState<any[]>([])
  const [loadingFavorites, setLoadingFavorites] = useState(false)
  // Privileged (Bride / Groom / Universal Admin) states
  const [togglingPrivacyIds, setTogglingPrivacyIds] = useState<Record<number, boolean>>({})
  const [photoToDelete, setPhotoToDelete] = useState<any | null>(null)
  const [deletingPhoto, setDeletingPhoto] = useState(false)
  const [deletePhotoError, setDeletePhotoError] = useState('')
  const deleteDialogRef = useRef<HTMLDialogElement | null>(null)
  const canBypassAppOnlyRef = useRef(false)
  // Per-tab photo cache: tabKey -> { photos[], offset, hasMore }
  const [tabCache, setTabCache] = useState<Record<string, { photos: any[], offset: number, hasMore: boolean }>>({})
  const [loadingMore, setLoadingMore] = useState(false)
  const [totalPhotos, setTotalPhotos] = useState(0)
  const [totalMatchedPhotos, setTotalMatchedPhotos] = useState(0)
  const [hasMoreMatched, setHasMoreMatched] = useState(true)
  const [loadingMoreMatched, setLoadingMoreMatched] = useState(false)
  const loadingMatchedRef = useRef(false)
  const [activeAllTab, setActiveAllTab] = useState<string>('')

  // Derived: photos currently visible in the grid
  const allPhotos = tabCache[activeAllTab]?.photos || []
  const hasMore = tabCache[activeAllTab]?.hasMore ?? true

  // Track currently active list of photos for dynamic preload & lightbox
  // With pagination, allPhotos is already tab-filtered (fetched with ?tab=) so no client-side filter needed
  const activePhotosList = useMemo(() => {
    if (viewMode === 'matched') {
      return photos || []
    } else if (viewMode === 'all') {
      return allPhotos
    } else if (viewMode === 'favorites') {
      return favoritesList
    }
    return []
  }, [viewMode, photos, allPhotos, favoritesList])

  // Sentinel ref for IntersectionObserver (infinite scroll trigger)
  const sentinelRef = useRef<HTMLDivElement>(null)

  // Scroll impressions analytics queue and sync flush
  const viewedQueueRef = useRef<Set<number>>(new Set())
  const flushTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const impressionObserverRef = useRef<IntersectionObserver | null>(null)

  const flushViewedQueue = useCallback(() => {
    if (flushTimeoutRef.current) clearTimeout(flushTimeoutRef.current)

    flushTimeoutRef.current = setTimeout(async () => {
      const queue = Array.from(viewedQueueRef.current)
      if (queue.length === 0) return

      const unflushed = queue.filter(id => {
        const key = `flushed_photo_${slug}_${id}`
        return !localStorage.getItem(key)
      })

      if (unflushed.length === 0) return

      const token = localStorage.getItem(`mv_gallery_token_${slug}`)
      if (!token) return

      try {
        const res = await fetch(`${apiUrl}/api/gallery/public/events/${slug}/analytics/viewed`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({ photoIds: unflushed })
        })
        if (res.ok) {
          unflushed.forEach(id => {
            localStorage.setItem(`flushed_photo_${slug}_${id}`, '1')
          })
        }
      } catch (err) {
        console.error('Failed to sync viewed impressions:', err)
      }
    }, 3000)
  }, [slug, apiUrl])

  useEffect(() => {
    return () => {
      if (flushTimeoutRef.current) clearTimeout(flushTimeoutRef.current)
    }
  }, [])

  // Stable intersection observer for scroll impressions
  useEffect(() => {
    if (typeof window === 'undefined') return

    const obs = new IntersectionObserver((entries) => {
      let newlyViewedCount = 0
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          const photoIdStr = entry.target.getAttribute('data-photo-id')
          if (photoIdStr) {
            const photoId = parseInt(photoIdStr, 10)
            if (!isNaN(photoId) && !viewedQueueRef.current.has(photoId)) {
              viewedQueueRef.current.add(photoId)
              newlyViewedCount++
            }
          }
          // Stop observing this element once viewed to free up browser resources
          obs.unobserve(entry.target)
        }
      })

      if (newlyViewedCount > 0) {
        flushViewedQueue()
      }
    }, {
      root: null,
      rootMargin: '0px',
      threshold: 0.1
    })

    impressionObserverRef.current = obs

    return () => {
      obs.disconnect()
      impressionObserverRef.current = null
    }
  }, [flushViewedQueue])

  // Observe newly mounted photos without re-scanning or disconnecting previous ones
  useEffect(() => {
    const obs = impressionObserverRef.current
    if (!obs) return

    const unobserved = document.querySelectorAll('.observed-photo:not([data-observed="true"])')
    unobserved.forEach((el) => {
      el.setAttribute('data-observed', 'true')
      const photoIdStr = el.getAttribute('data-photo-id')
      if (photoIdStr && viewedQueueRef.current.has(parseInt(photoIdStr, 10))) {
        return // Already viewed
      }
      obs.observe(el)
    })
  }, [viewMode, photos.length, allPhotos.length, favoritesList.length])


  
  // Masonry layout and Lightbox navigation states
  const [cols, setCols] = useState(4)
  const [aspects, setAspects] = useState<Record<string, number>>({})

  useEffect(() => {
    if (typeof window === 'undefined') return
    try {
      const saved = sessionStorage.getItem(`mv_aspects_${slug}`)
      if (saved) {
        setAspects(JSON.parse(saved))
      }
    } catch {}
  }, [slug])

  const handleImageLoad = useCallback((e: React.SyntheticEvent<HTMLImageElement>, photo: any) => {
    const img = e.currentTarget
    img.classList.add('loaded')

    if (img.naturalWidth && img.naturalHeight) {
      const key = String(photo.id || photo.r2Url || photo.filename)
      const ratio = img.naturalWidth / img.naturalHeight
      setAspects(prev => {
        if (prev[key] && Math.abs(prev[key] - ratio) < 0.005) return prev
        const next = { ...prev, [key]: ratio }
        try {
          sessionStorage.setItem(`mv_aspects_${slug}`, JSON.stringify(next))
        } catch {}
        return next
      })
    }
  }, [slug])
  const [activePhotoIndex, setActivePhotoIndex] = useState<number | null>(null)
  const [highResLoaded, setHighResLoaded] = useState(false)
  const [zoomScale, setZoomScale] = useState(1)
  const [zoomPosition, setZoomPosition] = useState({ x: 0, y: 0 })

  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
  const initialDistanceRef = useRef<number | null>(null)
  const initialScaleRef = useRef<number>(1)
  const initialPositionRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  const isDraggingRef = useRef(false)
  const dragStartRef = useRef({ x: 0, y: 0 })
  const swipeStartXRef = useRef<number | null>(null)
  const swipeStartYRef = useRef<number | null>(null)
  const gesturePreventLikeRef = useRef(false)
  const lightboxVideoRef = useRef<HTMLVideoElement | null>(null)
  const trackedVideoMilestonesRef = useRef<Set<string>>(new Set())
  const activeVideoPhotoRef = useRef<any>(null)
  const lastActivePhotoKeyRef = useRef<string | null>(null)

  const sendVideoAnalytics = useCallback((action: string, cur: number, dur: number, photo: any) => {
    if (!slug || !photo) return
    const ratio = dur > 0 ? cur / dur : 0
    let user = null
    try {
      const savedGuest = localStorage.getItem(`mv_gallery_guest_${slug}`)
      if (savedGuest) user = JSON.parse(savedGuest)
    } catch {}

    const payload = {
      events: [{
        eventType: 'VIDEO_PLAYBACK',
        mediaId: String(photo.id),
        mediaType: 'VIDEO',
        mediaUrl: photo.r2Url || null,
        action,
        source: 'WEB_LIGHTBOX',
        metrics: {
          watchTimeSeconds: cur,
          totalDurationSeconds: dur,
          completionRatio: ratio
        }
      }],
      user: user ? {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phoneNumber || user.phone
      } : null
    }

    fetch(`${apiUrl}/api/gallery/public/events/${slug}/analytics/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).catch(() => {})
  }, [slug, apiUrl])

  const loadFavoritesList = useCallback(async () => {
    if (event && event.allowDownloads === false && !event.isPreviewMode && !canBypassAppOnlyRef.current) {
      setLoadingFavorites(false)
      return
    }
    setLoadingFavorites(true)
    const token = localStorage.getItem(`mv_gallery_token_${slug}`)
    if (!token) {
      setLoadingFavorites(false)
      return
    }

    try {
      const res = await fetch(`${apiUrl}/api/gallery/public/events/${slug}/favorites`, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      })
      if (!res.ok) throw new Error('Failed to load favorites')
      const data = await res.json()
      setFavoritesList(data.photos || [])
    } catch (err) {
      console.error('Error loading favorites:', err)
    } finally {
      setLoadingFavorites(false)
    }
  }, [slug, apiUrl])

  useEffect(() => {
    // When closing lightbox or navigating to a non-video item, ensure previous video is paused and progress logged
    const activePhoto = activePhotoIndex !== null ? activePhotosList?.[activePhotoIndex] : null
    const photoKey = activePhoto ? String(activePhoto.id || activePhoto.r2Url || activePhoto.filename || '') : null

    // If the active photo did not change (e.g. liking/unliking the photo updates activePhotosList),
    // do NOT reset highResLoaded or zoom, otherwise the photo will turn into the blurred placeholder!
    if (photoKey && photoKey === lastActivePhotoKeyRef.current) {
      return
    }
    lastActivePhotoKeyRef.current = photoKey

    const isVideo = activePhoto && isVideoItem(activePhoto)

    if (!isVideo) {
      if (lightboxVideoRef.current) {
        const cur = lightboxVideoRef.current.currentTime || 0
        const dur = lightboxVideoRef.current.duration || 0
        if (cur > 1.0 && !trackedVideoMilestonesRef.current.has('COMPLETE') && activeVideoPhotoRef.current) {
          sendVideoAnalytics('PROGRESS', cur, dur, activeVideoPhotoRef.current)
        }
        lightboxVideoRef.current.pause()
        lightboxVideoRef.current.currentTime = 0
      }
      trackedVideoMilestonesRef.current.clear()
      activeVideoPhotoRef.current = null
    } else {
      if (activeVideoPhotoRef.current?.id !== activePhoto.id) {
        if (lightboxVideoRef.current && activeVideoPhotoRef.current) {
          const cur = lightboxVideoRef.current.currentTime || 0
          const dur = lightboxVideoRef.current.duration || 0
          if (cur > 1.0 && !trackedVideoMilestonesRef.current.has('COMPLETE')) {
            sendVideoAnalytics('PROGRESS', cur, dur, activeVideoPhotoRef.current)
          }
        }
        trackedVideoMilestonesRef.current.clear()
        activeVideoPhotoRef.current = activePhoto
      }
      // When opening or switching to a video, auto-play immediately!
      const video = lightboxVideoRef.current
      if (video) {
        const p = video.play()
        if (p !== undefined) {
          p.catch(() => {
            video.muted = true
            video.play().catch(() => {})
          })
        }
      }
    }
    setHighResLoaded(false)
    setZoomScale(1)
    setZoomPosition({ x: 0, y: 0 })
  }, [activePhotoIndex, activePhotosList, isVideoItem, sendVideoAnalytics])

  useEffect(() => {
    const updateCols = () => {
      if (typeof window !== 'undefined') {
        if (window.innerWidth <= 640) setCols(2)
        else if (window.innerWidth <= 1024) setCols(3)
        else setCols(4)
      }
    }
    updateCols()
    window.addEventListener('resize', updateCols)
    return () => window.removeEventListener('resize', updateCols)
  }, [])

  const getTabCount = useCallback((tabName: string) => {
    if (!event?.tabCounts || !tabName || typeof tabName !== 'string') return null
    const key = tabName.trim().toUpperCase()
    return event.tabCounts[key] ?? event.tabCounts[tabName] ?? null
  }, [event?.tabCounts])

  const totalPhotosForActiveView = useMemo(() => {
    if (viewMode === 'matched') {
      return totalMatchedPhotos > 0 ? totalMatchedPhotos : (photos?.length || 0)
    } else if (viewMode === 'favorites') {
      return favoritesList?.length || 0
    } else if (viewMode === 'all') {
      if (activeAllTab) {
        const count = getTabCount(activeAllTab)
        if (count !== null) return count
      } else {
        const allCount = event?.tabCounts?.['ALL'] ?? totalPhotos
        if (allCount) return allCount
      }
    }
    return activePhotosList?.length || 0
  }, [viewMode, photos, totalMatchedPhotos, favoritesList, activeAllTab, getTabCount, event?.tabCounts, totalPhotos, activePhotosList])




  useEffect(() => {
    if (typeof document !== 'undefined') {
      if (activePhotoIndex !== null) {
        document.documentElement.classList.add('lightbox-open')
        document.body.style.overflow = 'hidden'
      } else {
        document.documentElement.classList.remove('lightbox-open')
        document.body.style.overflow = ''
      }
    }
    return () => {
      if (typeof document !== 'undefined') {
        document.documentElement.classList.remove('lightbox-open')
        document.body.style.overflow = ''
      }
    }
  }, [activePhotoIndex])

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.currentTarget
    target.setPointerCapture(e.pointerId)
    
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    
    if (pointersRef.current.size === 1) {
      gesturePreventLikeRef.current = false // Reset on new touch session
      isDraggingRef.current = true
      dragStartRef.current = { x: e.clientX - zoomPosition.x, y: e.clientY - zoomPosition.y }
      swipeStartXRef.current = e.clientX
      swipeStartYRef.current = e.clientY
    } else if (pointersRef.current.size === 2) {
      gesturePreventLikeRef.current = true // Multi-touch/pinch zoom prevents double-tap like
      isDraggingRef.current = false
      const pts = Array.from(pointersRef.current.values())
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)
      initialDistanceRef.current = dist
      initialScaleRef.current = zoomScale
      initialPositionRef.current = { ...zoomPosition }
    }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return
    
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    
    if (pointersRef.current.size === 2 && initialDistanceRef.current !== null) {
      gesturePreventLikeRef.current = true // Pinching prevents double-tap like
      const pts = Array.from(pointersRef.current.values())
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)
      
      const newScale = Math.max(1, Math.min(initialScaleRef.current * (dist / initialDistanceRef.current), 4.5))
      setZoomScale(newScale)
      
      if (newScale === 1) {
        setZoomPosition({ x: 0, y: 0 })
      }
    } else if (pointersRef.current.size === 1 && isDraggingRef.current) {
      if (zoomScale > 1) {
        gesturePreventLikeRef.current = true // Panning prevents double-tap like
        const newX = e.clientX - dragStartRef.current.x
        const newY = e.clientY - dragStartRef.current.y
        setZoomPosition({ x: newX, y: newY })
      } else if (swipeStartXRef.current !== null && swipeStartYRef.current !== null) {
        // If user drags finger more than 10px even at 1x zoom, it's a swipe gesture, not a tap
        const dist = Math.hypot(e.clientX - swipeStartXRef.current, e.clientY - swipeStartYRef.current)
        if (dist > 10) {
          gesturePreventLikeRef.current = true
        }
      }
    }
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch (err) {}
    
    pointersRef.current.delete(e.pointerId)
    
    if (pointersRef.current.size === 0) {
      isDraggingRef.current = false
      initialDistanceRef.current = null
      
      // Swipe detection (only if zoomScale is 1)
      if (zoomScale === 1 && swipeStartXRef.current !== null && swipeStartYRef.current !== null) {
        const diffX = e.clientX - swipeStartXRef.current
        const diffY = e.clientY - swipeStartYRef.current
        
        if (Math.abs(diffX) > 50 && Math.abs(diffX) > Math.abs(diffY)) {
          if (diffX > 0) {
            handlePrevPhoto()
          } else {
            handleNextPhoto()
          }
        }
      }
      
      swipeStartXRef.current = null
      swipeStartYRef.current = null
      
      // Constrain position boundaries when zoom is active
      if (zoomScale > 1) {
        const container = e.currentTarget
        if (container) {
          const rect = container.getBoundingClientRect()
          const maxPanX = (rect.width * (zoomScale - 1)) / 2
          const maxPanY = (rect.height * (zoomScale - 1)) / 2
          
          setZoomPosition(prev => ({
            x: Math.max(-maxPanX, Math.min(maxPanX, prev.x)),
            y: Math.max(-maxPanY, Math.min(maxPanY, prev.y)),
          }))
        }
      } else {
        setZoomPosition({ x: 0, y: 0 })
      }
    } else if (pointersRef.current.size === 1) {
      // Transition back to dragging with 1 finger
      const remainingPointer = Array.from(pointersRef.current.values())[0]
      isDraggingRef.current = true
      dragStartRef.current = { x: remainingPointer.x - zoomPosition.x, y: remainingPointer.y - zoomPosition.y }
      initialDistanceRef.current = null
    }
  }

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId)
    if (pointersRef.current.size === 0) {
      isDraggingRef.current = false
      initialDistanceRef.current = null
      swipeStartXRef.current = null
      swipeStartYRef.current = null
      if (zoomScale <= 1) {
        setZoomScale(1)
        setZoomPosition({ x: 0, y: 0 })
      }
    }
  }

  const getBalancedColumns = (photosList: any[]) => {
    const columns: any[][] = Array.from({ length: cols }, () => [])
    const colHeights = Array(cols).fill(0)

    photosList.forEach((photo, index) => {
      const id = String(photo.id || photo.r2Url || photo.filename)
      const isVideo = isVideoItem(photo)

      // 1. Measured aspect ratio of rendered thumbnail/cover takes top priority
      let exactAspect = aspects[id]

      // 2. If not yet measured from DOM:
      if (!exactAspect) {
        if (!isVideo && photo.width && photo.height) {
          exactAspect = photo.width / photo.height
        } else if (isVideo) {
          if (photo.exif?.coverWidth && photo.exif?.coverHeight) {
            exactAspect = photo.exif.coverWidth / photo.exif.coverHeight
          } else if (photo.exif?.posterWidth && photo.exif?.posterHeight) {
            exactAspect = photo.exif.posterWidth / photo.exif.posterHeight
          } else if (photo.cinemaCategory === 'Reel' || /reel/i.test(photo.title || photo.filename || '')) {
            exactAspect = 9 / 16
          } else if (photo.width && photo.height && photo.width < photo.height) {
            exactAspect = photo.width / photo.height
          } else {
            // Standard cinema cover poster in Poster Studio is 3:4 portrait (1080x1440)
            exactAspect = 3 / 4
          }
        }
      }

      let gridAspect: string | number = '2/3'
      if (exactAspect) {
        if (!isVideo && photo.width && photo.height && !aspects[id]) {
          gridAspect = `${photo.width}/${photo.height}`
        } else {
          gridAspect = exactAspect
        }
      } else {
        const cycle = index % 3
        if (cycle === 0) gridAspect = '2/3'
        else if (cycle === 1) gridAspect = '3/4'
        else gridAspect = '4/5'
      }

      const numAspect = typeof gridAspect === 'number'
        ? gridAspect
        : (exactAspect || (gridAspect === '2/3' ? 2/3 : (gridAspect === '3/4' ? 3/4 : 4/5)))
      const heightContribution = 1 / numAspect

      let shortestIdx = 0
      let minHeight = colHeights[0]
      for (let i = 1; i < cols; i++) {
        if (colHeights[i] < minHeight) {
          minHeight = colHeights[i]
          shortestIdx = i
        }
      }

      columns[shortestIdx].push({
        ...photo,
        _gridAspect: gridAspect
      })
      colHeights[shortestIdx] += heightContribution
    })

    return columns
  }

  const resolvedDisplayRole = String(guest?.displayRole || '').trim().toUpperCase()
  const isUniversalAdmin = Boolean(
    guest?.isUniversalAdmin ||
    event?.isAdminAccess ||
    event?.isUniversalAdmin ||
    resolvedDisplayRole === 'ADMIN' ||
    resolvedDisplayRole === 'UNIVERSAL_ADMIN'
  )
  const isBrideOrGroom = Boolean(
    isUniversalAdmin ||
    guest?.isBrideOrGroom ||
    event?.isBrideOrGroom ||
    ['BRIDE', 'GROOM', 'COUPLE'].includes(resolvedDisplayRole)
  )

  useEffect(() => {
    canBypassAppOnlyRef.current = Boolean(isUniversalAdmin || event?.isPreviewMode)
  }, [isUniversalAdmin, event?.isPreviewMode])

  // Derive available tabs directly from event.tabs (no need to scan loaded photos).
  // Hide tabs that have no photos yet only if they've been attempted (hasMore=false, photos=[]).
  // If guest is not full access, only show Highlights.
  const allPhotosTabs = useMemo(() => {
    let tabs: string[] = (event?.tabs || []).filter((t: any) => typeof t === 'string' && t.trim().length > 0)
    if (guest && !guest.hasFullAccess && !isBrideOrGroom) {
      tabs = tabs.filter((t: string) => t.toLowerCase() === 'highlights')
    }
    return tabs
  }, [event, guest, isBrideOrGroom])

  useEffect(() => {
    // 0. Validate global session immediately if present
    const circleToken = typeof window !== 'undefined' ? localStorage.getItem('mv_circle_token') : null
    if (circleToken) {
      fetch(`${apiUrl}/api/gallery/family/session-check`, {
        headers: { Authorization: `Bearer ${circleToken}` }
      }).then(res => {
        if (res.status === 401 || res.status === 403) {
          handleLogout()
        }
      }).catch(() => {})
    }

    const token = typeof window !== 'undefined' ? localStorage.getItem(`mv_gallery_token_${slug}`) : null
    const savedGuest = typeof window !== 'undefined' ? localStorage.getItem(`mv_gallery_guest_${slug}`) : null
    const authHeaderToken = token || circleToken

    // 1. Fetch public event details first (send auth header if present so Universal Admin / Couple status is returned)
    fetch(`${apiUrl}/api/gallery/public/events/${slug}`, {
      headers: authHeaderToken ? { Authorization: `Bearer ${authHeaderToken}` } : undefined
    })
      .then(res => {
        if (!res.ok) throw new Error('Gallery not found')
        return res.json()
      })
      .then(eventData => {
        setEvent(eventData)
        setLoadingEvent(false)

        let parsedGuest: any = null
        if (savedGuest) {
          try {
            parsedGuest = JSON.parse(savedGuest)
          } catch (_) {
            parsedGuest = null
          }
        }

        const initialIsAdmin = Boolean(
          parsedGuest?.isUniversalAdmin ||
          eventData?.isAdminAccess ||
          eventData?.isUniversalAdmin ||
          ['ADMIN', 'UNIVERSAL_ADMIN'].includes(String(parsedGuest?.displayRole || '').trim().toUpperCase())
        )
        canBypassAppOnlyRef.current = Boolean(initialIsAdmin || eventData?.isPreviewMode)

        // If download protection is enabled, non-admin web browsers cannot view photos
        if (eventData && eventData.allowDownloads === false && !eventData.isPreviewMode && !initialIsAdmin) {
          const { isMobile, platform } = detectMobileDevice()
          const { appStoreUrl, playStoreUrl } = buildStoreLinks(slug)
          if (isMobile && platform === 'ios') {
            window.location.href = appStoreUrl
          } else if (isMobile && platform === 'android') {
            window.location.href = playStoreUrl
          }
          return
        }

        // 2. Proceed with guest auth & photo loading
        if (!token || !parsedGuest) {
          router.push(`/${slug}/gallery`)
          return
        }

        // Also inspect circle profile in localStorage to prevent false negatives
        let circleProfile: any = null
        try {
          const circleProfileStr = localStorage.getItem('mv_circle_profile')
          if (circleProfileStr) circleProfile = JSON.parse(circleProfileStr)
        } catch (_) {}

        // Hydrate missing info from circleProfile
        if (!parsedGuest.phoneNumber && circleProfile?.phoneNumber) {
          parsedGuest.phoneNumber = circleProfile.phoneNumber
        }
        if (!parsedGuest.selfieUrl && circleProfile?.selfieUrl) {
          parsedGuest.selfieUrl = circleProfile.selfieUrl
        }
        if (!parsedGuest.selfieGuestId && (circleProfile?.selfieGuestId || circleProfile?.id)) {
          parsedGuest.selfieGuestId = circleProfile.selfieGuestId || circleProfile.id
        }
        if (initialIsAdmin) {
          parsedGuest.isUniversalAdmin = true
          parsedGuest.isBrideOrGroom = true
          parsedGuest.hasFullAccess = true
          if (!parsedGuest.displayRole || parsedGuest.displayRole === 'GUEST') {
            parsedGuest.displayRole = 'ADMIN'
          }
        }

        const hasSelfie = Boolean(
          parsedGuest.hasSelfie || 
          parsedGuest.selfieUrl || 
          circleProfile?.hasSelfie || 
          circleProfile?.selfieUrl
        )
        if (hasSelfie) {
          parsedGuest.hasSelfie = true
        }

        // Set guest immediately so that the UI, avatar, and "My Profile" modal are responsive right away
        setGuest(parsedGuest)

        // Resolve avatar selfie preview immediately
        if (parsedGuest.selfieUrl && typeof parsedGuest.selfieUrl === 'string' && parsedGuest.selfieUrl.startsWith('http')) {
          setSelfiePreview(parsedGuest.selfieUrl)
        } else if (circleProfile?.selfieUrl && typeof circleProfile.selfieUrl === 'string' && circleProfile.selfieUrl.startsWith('http')) {
          setSelfiePreview(circleProfile.selfieUrl)
        } else if (hasSelfie) {
          fetchAuthenticatedSelfie(parsedGuest.selfieGuestId || parsedGuest.id)
        }

        if (!initialIsAdmin && (!parsedGuest.phoneNumber || !hasSelfie)) {
          console.warn('Guest missing phone or selfie, redirecting to splash')
          router.push(`/${slug}/gallery`)
          return
        }

        // Auto-upgrade if they landed directly with a code query parameter
        const searchParams = new URLSearchParams(window.location.search)
        const code = searchParams.get('code')
        const isUpgradingWithCode = Boolean(code && !parsedGuest.hasFullAccess && !initialIsAdmin)

        if (isUpgradingWithCode) {
          fetch(`${apiUrl}/api/gallery/public/events/${slug}/upgrade`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ code })
          })
            .then(res => {
              if (!res.ok) throw new Error('Passcode verification failed')
              return res.json()
            })
            .then(upgradeData => {
              localStorage.setItem(`mv_gallery_token_${slug}`, upgradeData.token)
              const updatedGuest = {
                ...parsedGuest,
                hasFullAccess: true,
                displayRole: upgradeData.guest?.displayRole ?? parsedGuest.displayRole,
                isUniversalAdmin: upgradeData.guest?.isUniversalAdmin ?? parsedGuest.isUniversalAdmin,
                isBrideOrGroom: upgradeData.guest?.isBrideOrGroom ?? parsedGuest.isBrideOrGroom,
              }
              localStorage.setItem(`mv_gallery_guest_${slug}`, JSON.stringify(updatedGuest))
              setGuest(updatedGuest)
              setViewMode('all')
              loadAllPhotos('')
            })
            .catch(err => {
              console.warn('Auto-upgrade from URL parameter failed:', err.message)
              setViewMode('matched')
              loadMatchedPhotos()
            })
        }

        if (parsedGuest.hasFullAccess || initialIsAdmin || isUpgradingWithCode) {
          setViewMode('all')
        } else {
          setViewMode('matched')
        }

        // If upgrading via code, the upgrade handler above will trigger photo loading once verified
        if (!isUpgradingWithCode) {
          loadAllPhotos('')
          loadMatchedPhotos()
        }

        // Sync profile source of truth from database
        fetch(`${apiUrl}/api/gallery/public/events/${slug}/profile`, {
          headers: {
            'Authorization': `Bearer ${token}`
          }
        })
          .then(res => {
            if (!res.ok) {
              if (res.status === 401 || res.status === 403) {
                throw new Error('Session invalid on server')
              }
              // Transient or server error: do not destroy local session, mark synced
              setIsProfileSynced(true)
              return null
            }
            return res.json()
          })
          .then(profileData => {
            if (!profileData) return

            if (profileData && profileData.profile) {
              const resolvedHasSelfie = Boolean(
                profileData.profile.hasSelfie || 
                parsedGuest.hasSelfie || 
                profileData.profile.selfieUrl || 
                parsedGuest.selfieUrl
              )
              const syncedIsAdmin = Boolean(profileData.profile.isUniversalAdmin || initialIsAdmin)
              const syncedRole = (profileData.profile.displayRole || parsedGuest.displayRole || (syncedIsAdmin ? 'ADMIN' : 'GUEST')).toString().trim().toUpperCase()
              const syncedIsBrideOrGroom = Boolean(
                syncedIsAdmin ||
                profileData.profile.isBrideOrGroom ||
                ['BRIDE', 'GROOM', 'COUPLE', 'ADMIN', 'UNIVERSAL_ADMIN'].includes(syncedRole)
              )
              canBypassAppOnlyRef.current = Boolean(syncedIsAdmin || eventData?.isPreviewMode)

              const updatedGuest = {
                ...parsedGuest,
                name: profileData.profile.name || parsedGuest.name,
                phoneNumber: profileData.profile.phoneNumber || parsedGuest.phoneNumber,
                hasSelfie: resolvedHasSelfie,
                hasFullAccess: profileData.profile.hasFullAccess ?? parsedGuest.hasFullAccess,
                displayRole: syncedRole,
                isUniversalAdmin: syncedIsAdmin,
                isBrideOrGroom: syncedIsBrideOrGroom,
                selfieUrl: profileData.profile.selfieUrl || parsedGuest.selfieUrl,
                selfieGuestId: profileData.profile.selfieGuestId || parsedGuest.selfieGuestId
              }
              localStorage.setItem(`mv_gallery_guest_${slug}`, JSON.stringify(updatedGuest))
              setGuest(updatedGuest)
              
              if (profileData.profile.selfieUrl && typeof profileData.profile.selfieUrl === 'string' && profileData.profile.selfieUrl.startsWith('http')) {
                setSelfiePreview(profileData.profile.selfieUrl)
              } else if (profileData.profile.selfieGuestId) {
                fetchAuthenticatedSelfie(profileData.profile.selfieGuestId)
              }

              // Strictly enforce incomplete profile redirect for non-admin guests
              if (!syncedIsAdmin && (!updatedGuest.phoneNumber || !resolvedHasSelfie)) {
                console.warn('Guest profile incomplete (missing phone or selfie), redirecting to gallery splash')
                localStorage.removeItem(`mv_gallery_token_${slug}`)
                localStorage.removeItem(`mv_gallery_guest_${slug}`)
                router.push(`/${slug}/gallery`)
                return
              }

              if (parsedGuest.hasFullAccess !== updatedGuest.hasFullAccess) {
                setViewMode(updatedGuest.hasFullAccess ? 'all' : 'matched')
              }
            }
            loadFavoritesList()
            setIsProfileSynced(true)
          })
          .catch(err => {
            console.error('Failed to sync guest profile, logging out:', err)
            handleLogout()
          })
      })
      .catch((err) => {
        console.error('Failed to fetch event:', err)
        setLoadingEvent(false)
        router.push(`/${slug}/gallery`)
      })
  }, [slug, router, apiUrl, loadFavoritesList])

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



  const [showHeartPop, setShowHeartPop] = useState(false)
  const heartPopTimeoutRef = useRef<NodeJS.Timeout | null>(null)

  const handleLightboxDoubleTap = async (photoId: number, isCurrentlyLiked: boolean) => {
    if (heartPopTimeoutRef.current) {
      clearTimeout(heartPopTimeoutRef.current)
    }
    setShowHeartPop(true)
    heartPopTimeoutRef.current = setTimeout(() => {
      setShowHeartPop(false)
    }, 800)

    if (!isCurrentlyLiked) {
      await toggleLikeOnPhoto(photoId)
    }
  }

  const lastTapRef = useRef(0)
  const lastTouchDoubleTapRef = useRef(0)

  const toggleLikeOnPhoto = async (photoId: number) => {
    const token = localStorage.getItem(`mv_gallery_token_${slug}`)
    if (!token) {
      return
    }

    try {
      const res = await fetch(`${apiUrl}/api/gallery/public/events/${slug}/photos/${photoId}/like`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`
        }
      })
      if (!res.ok) throw new Error('Failed to toggle like')
      const data = await res.json()

      // Update across all cached tabs
      setTabCache(prev => {
        const updated: typeof prev = {}
        for (const tab of Object.keys(prev)) {
          updated[tab] = {
            ...prev[tab],
            photos: prev[tab].photos.map((p: any) =>
              p.id === photoId ? { ...p, isLiked: data.liked, likeCount: data.likeCount } : p
            )
          }
        }
        return updated
      })

      // Update in matched photos state
      setPhotos(prev => prev.map(p => {
        if (p.id === photoId) {
          return { ...p, isLiked: data.liked, likeCount: data.likeCount }
        }
        return p
      }))

      // Update in favoritesList state
      setFavoritesList(prev => {
        const exists = prev.some(p => p.id === photoId)
        if (data.liked) {
          if (exists) {
            return prev.map(p => p.id === photoId ? { ...p, isLiked: true, likeCount: data.likeCount } : p)
          } else {
            // Find photo data in cache or default fallback
            let foundPhoto = null
            for (const tab of Object.keys(tabCache)) {
              const match = tabCache[tab]?.photos.find(p => p.id === photoId)
              if (match) {
                foundPhoto = match
                break
              }
            }
            if (!foundPhoto) {
              foundPhoto = photos.find(p => p.id === photoId)
            }
            const newItem = foundPhoto ? { ...foundPhoto, isLiked: true, likeCount: data.likeCount } : { id: photoId, isLiked: true, likeCount: data.likeCount }
            return [...prev, newItem]
          }
        } else {
          return prev.filter(p => p.id !== photoId)
        }
      })

    } catch (err) {
      console.error('Like toggle error:', err)
    }
  }


  const prefetchNextBatch = useCallback(async (tab: string, nextOffset: number) => {
    const token = localStorage.getItem(`mv_gallery_token_${slug}`)
    try {
      const headers: Record<string, string> = {}
      if (token) headers['Authorization'] = `Bearer ${token}`
      const params = new URLSearchParams({ offset: String(nextOffset), limit: '120', tab })
      const res = await fetch(`${apiUrl}/api/gallery/public/events/${slug}/photos?${params}`, { headers })
      if (!res.ok) return
      const data = await res.json()
      const newPhotos: any[] = data.photos || []
      const hasMoreFromServer: boolean = data.hasMore ?? false
      if (newPhotos.length > 0) {
        setTabCache(prev => {
          const currentPhotos = prev[tab]?.photos || []
          const existingIds = new Set(currentPhotos.map((p: any) => p.id || p.r2Url))
          const filteredNew = newPhotos.filter((p: any) => !existingIds.has(p.id || p.r2Url))
          if (filteredNew.length === 0) return prev
          return {
            ...prev,
            [tab]: {
              photos: [...currentPhotos, ...filteredNew],
              offset: nextOffset + filteredNew.length,
              hasMore: hasMoreFromServer
            }
          }
        })
      }
    } catch (e) {
      // Silent background prefetch fallback
    }
  }, [slug, apiUrl])

  // Refs to allow stable loadAllPhotos without re-creating on every state change
  const loadingMoreRef = useRef(false)
  const tabCacheRef = useRef(tabCache)
  useEffect(() => { tabCacheRef.current = tabCache }, [tabCache])

  // Cache-aware paginated photo loader
  // tab: which tab to load. If already fully loaded (hasMore=false), skips.
  // Uses refs for loadingMore and tabCache so the function identity stays stable
  // and does NOT recreate on every render — preventing the IntersectionObserver cascade loop.
  const loadAllPhotos = useCallback(async (tab: string) => {
    if (event && event.allowDownloads === false && !event.isPreviewMode && !canBypassAppOnlyRef.current) return
    // Don't double-fetch — use ref (not state) to avoid recreating this callback
    if (loadingMoreRef.current) return
    const cached = tabCacheRef.current[tab]
    // Already fully loaded for this tab
    if (cached && !cached.hasMore) return

    const offset = cached?.offset ?? 0
    loadingMoreRef.current = true
    setLoadingMore(true)
    const token = localStorage.getItem(`mv_gallery_token_${slug}`)
    try {
      const headers: Record<string, string> = {}
      if (token) headers['Authorization'] = `Bearer ${token}`
      const params = new URLSearchParams({ offset: String(offset), limit: '120', tab })
      const res = await fetch(`${apiUrl}/api/gallery/public/events/${slug}/photos?${params}`, { headers })
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          handleLogout()
          return
        }
        throw new Error('Failed to load photos')
      }
      const data = await res.json()
      const newPhotos: any[] = data.photos || []
      const hasMoreFromServer: boolean = data.hasMore ?? false
      // Update total count from first load of any tab
      if (data.total && data.total > 0) setTotalPhotos((prev) => Math.max(prev, data.total))
      
      setTabCache(prev => {
        const currentPhotos = prev[tab]?.photos || []
        const existingIds = new Set(currentPhotos.map((p: any) => p.id || p.r2Url))
        const filteredNew = newPhotos.filter((p: any) => !existingIds.has(p.id || p.r2Url))
        return {
          ...prev,
          [tab]: {
            photos: [...currentPhotos, ...filteredNew],
            offset: offset + filteredNew.length,
            hasMore: hasMoreFromServer
          }
        }
      })

      if (hasMoreFromServer && newPhotos.length > 0) {
        const nextOffset = offset + newPhotos.length
        setTimeout(() => {
          prefetchNextBatch(tab, nextOffset)
        }, 300)
      }
    } catch (err) {
      console.error(err)
    } finally {
      loadingMoreRef.current = false
      setLoadingMore(false)
    }
  }, [slug, apiUrl, prefetchNextBatch])
  // NOTE: loadingMore and tabCache intentionally omitted from deps — accessed via refs
  // to keep loadAllPhotos identity stable and prevent IntersectionObserver cascade.

  // Matched photos paginated loader
  const loadMatchedPhotos = useCallback(async (targetOffset = 0) => {
    if (event && event.allowDownloads === false && !event.isPreviewMode && !canBypassAppOnlyRef.current) {
      setLoadingMatched(false)
      return
    }
    if (loadingMatchedRef.current) return
    loadingMatchedRef.current = true
    if (targetOffset === 0) {
      setLoadingMatched(true)
    } else {
      setLoadingMoreMatched(true)
    }

    const token = localStorage.getItem(`mv_gallery_token_${slug}`)
    const savedGuest = localStorage.getItem(`mv_gallery_guest_${slug}`)
    const parsedGuest = savedGuest ? JSON.parse(savedGuest) : null

    try {
      const res = await fetch(`${apiUrl}/api/gallery/public/events/${slug}/matched-photos?offset=${targetOffset}&limit=60`, {
        headers: {
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        }
      })
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          handleLogout()
          return
        }
        throw new Error('Failed to load matched photos')
      }
      const data = await res.json()
      const newMatchedPhotos = data.photos || []
      const totalCount = data.total ?? newMatchedPhotos.length
      const hasMoreServer = data.hasMore ?? false

      setTotalMatchedPhotos(totalCount)
      setHasMoreMatched(hasMoreServer)

      setPhotos(prev => {
        if (targetOffset === 0) return newMatchedPhotos
        const existingIds = new Set(prev.map((p: any) => p.id || p.r2Url))
        const filtered = newMatchedPhotos.filter((p: any) => !existingIds.has(p.id || p.r2Url))
        return [...prev, ...filtered]
      })
      setHasSearched(true)

      // Default to Highlights if they have partial access and no matched photos
      if (targetOffset === 0 && newMatchedPhotos.length === 0 && parsedGuest && !parsedGuest.hasFullAccess) {
        setViewMode('all')
        setActiveAllTab('Highlights')
        loadAllPhotos('Highlights')
      }
    } catch (err) {
      console.error('Failed to load matched photos automatically:', err)
    } finally {
      loadingMatchedRef.current = false
      setLoadingMatched(false)
      setLoadingMoreMatched(false)
    }
  }, [event, slug, apiUrl, handleLogout, loadAllPhotos])

  const [pendingNextInLightbox, setPendingNextInLightbox] = useState(false)

  // Lightbox keyboard arrows handler
  const handlePrevPhoto = () => {
    if (activePhotoIndex !== null && activePhotoIndex > 0) {
      setActivePhotoIndex(activePhotoIndex - 1)
    }
  }

  const handleNextPhoto = useCallback(() => {
    if (activePhotoIndex !== null) {
      if (activePhotoIndex < activePhotosList.length - 1) {
        setActivePhotoIndex(activePhotoIndex + 1)
      } else if (viewMode === 'all' && hasMore && !loadingMore) {
        setPendingNextInLightbox(true)
        loadAllPhotos(activeAllTab)
      } else if (viewMode === 'matched' && hasMoreMatched && !loadingMoreMatched) {
        setPendingNextInLightbox(true)
        loadMatchedPhotos(photos.length)
      }
    }
  }, [activePhotoIndex, activePhotosList.length, viewMode, hasMore, loadingMore, loadAllPhotos, activeAllTab, hasMoreMatched, loadingMoreMatched, loadMatchedPhotos, photos.length])

  // Advance lightbox when next batch finishes loading
  useEffect(() => {
    if (pendingNextInLightbox && activePhotoIndex !== null && activePhotoIndex < activePhotosList.length - 1) {
      setPendingNextInLightbox(false)
      setActivePhotoIndex(prev => (prev !== null ? prev + 1 : null))
    }
  }, [pendingNextInLightbox, activePhotoIndex, activePhotosList.length])

  // FIX #3: Pre-fetch next page when lightbox index approaches end of loaded photos.
  // Guards with lastLightboxRequestedOffsetRef so a completed fetch that returns
  // duplicate/fewer photos does not immediately re-request the same offset (infinite loop).
  const lastLightboxRequestedOffsetRef = useRef(-1)
  useEffect(() => {
    if (activePhotoIndex !== null && viewMode === 'all' && hasMore && !loadingMore) {
      if (activePhotoIndex >= activePhotosList.length - 5) {
        const currentOffset = tabCacheRef.current[activeAllTab]?.offset ?? 0
        if (currentOffset !== lastLightboxRequestedOffsetRef.current) {
          lastLightboxRequestedOffsetRef.current = currentOffset
          loadAllPhotos(activeAllTab)
        }
      }
    } else if (activePhotoIndex !== null && viewMode === 'matched' && hasMoreMatched && !loadingMoreMatched) {
      if (activePhotoIndex >= activePhotosList.length - 5) {
        if (photos.length !== lastLightboxRequestedOffsetRef.current) {
          lastLightboxRequestedOffsetRef.current = photos.length
          loadMatchedPhotos(photos.length)
        }
      }
    }
  }, [activePhotoIndex, viewMode, hasMore, loadingMore, activePhotosList.length, loadAllPhotos, activeAllTab, hasMoreMatched, loadingMoreMatched, loadMatchedPhotos, photos.length])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (activePhotoIndex === null) return
      if (e.key === 'Escape') setActivePhotoIndex(null)
      if (e.key === 'ArrowRight') handleNextPhoto()
      if (e.key === 'ArrowLeft') handlePrevPhoto()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [activePhotoIndex, handleNextPhoto])

  // Stable IntersectionObserver & Scroll Fallback for Infinite Scrolling
  useEffect(() => {
    if (viewMode !== 'all' && viewMode !== 'matched') return
    const sentinel = sentinelRef.current
    if (!sentinel) return

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          if (viewMode === 'all' && !loadingMoreRef.current && hasMore) {
            loadAllPhotos(activeAllTab)
          } else if (viewMode === 'matched' && !loadingMatchedRef.current && hasMoreMatched) {
            loadMatchedPhotos(photos.length)
          }
        }
      },
      { rootMargin: '600px' }
    )
    observer.observe(sentinel)

    // Fallback scroll listener to guarantee pagination triggers smoothly
    const handleScroll = () => {
      const scrollY = window.scrollY || document.documentElement.scrollTop
      const windowHeight = window.innerHeight
      const docHeight = document.documentElement.scrollHeight
      if (scrollY + windowHeight >= docHeight - 800) {
        if (viewMode === 'all' && !loadingMoreRef.current && hasMore) {
          loadAllPhotos(activeAllTab)
        } else if (viewMode === 'matched' && !loadingMatchedRef.current && hasMoreMatched) {
          loadMatchedPhotos(photos.length)
        }
      }
    }
    window.addEventListener('scroll', handleScroll, { passive: true })

    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', handleScroll)
    }
  }, [loadAllPhotos, loadMatchedPhotos, hasMore, hasMoreMatched, activeAllTab, allPhotos.length, photos.length, viewMode])

  const handleBulkDownloadSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setDownloadingZip(true)
    setBulkDownloadError('')

    try {
      // First verify the PIN on the backend
      const res = await fetch(`${apiUrl}/api/gallery/public/events/${slug}/verify-bulk-pin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ pin: bulkDownloadPinInput })
      })

      const data = await res.json()

      if (!res.ok) {
        throw new Error(data.error || 'Failed to verify PIN')
      }

      // PIN is correct! Trigger the ZIP stream download in browser
      window.location.href = `${apiUrl}/api/gallery/public/events/${slug}/bulk-download?pin=${encodeURIComponent(bulkDownloadPinInput)}`
      
      // Close the modal
      setShowBulkDownloadModal(false)
      setBulkDownloadPinInput('')
    } catch (err: any) {
      setBulkDownloadError(err.message || 'Verification failed')
    } finally {
      setDownloadingZip(false)
    }
  }

  const handleDownloadFullGallery = () => {
    const token = localStorage.getItem(`mv_gallery_token_${slug}`)
    if (!token) {
      alert('Authentication token not found. Please refresh or log in again.')
      return
    }
    window.location.href = `${apiUrl}/api/gallery/public/events/${slug}/bulk-download?token=${encodeURIComponent(token)}`
  }

  const handleTogglePhotoPrivacy = async (photo: any) => {
    if (!photo?.id || !isBrideOrGroom || togglingPrivacyIds[photo.id]) return
    const token = localStorage.getItem(`mv_gallery_token_${slug}`)
    if (!token) return

    const nextPrivate = !Boolean(photo.isPrivate || photo.isLocked)
    setTogglingPrivacyIds(prev => ({ ...prev, [photo.id]: true }))

    try {
      const res = await fetch(`${apiUrl}/api/gallery/public/events/${slug}/photos/${photo.id}/privacy`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ isPrivate: nextPrivate })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.error || 'Failed to update photo privacy')
      }

      const patchPhoto = (item: any) =>
        item.id === photo.id ? { ...item, isPrivate: nextPrivate, isLocked: nextPrivate } : item

      if (viewMode === 'all' && activeAllTab === 'LOCKED' && !nextPrivate && activePhotoIndex !== null) {
        const nextLockedLength = activePhotosList.filter((item: any) => item.id !== photo.id).length
        if (nextLockedLength === 0) {
          setActivePhotoIndex(null)
        } else if (activePhotoIndex >= nextLockedLength) {
          setActivePhotoIndex(nextLockedLength - 1)
        }
      }

      setTabCache(prev => {
        const updated: typeof prev = {}
        for (const tabKey of Object.keys(prev)) {
          if (tabKey === 'LOCKED') {
            const currentLocked = prev[tabKey]?.photos || []
            updated[tabKey] = nextPrivate
              ? {
                  ...prev[tabKey],
                  photos: currentLocked.some((item: any) => item.id === photo.id)
                    ? currentLocked.map(patchPhoto)
                    : [{ ...photo, isPrivate: true, isLocked: true }, ...currentLocked]
                }
              : {
                  ...prev[tabKey],
                  photos: currentLocked.filter((item: any) => item.id !== photo.id)
                }
          } else {
            updated[tabKey] = {
              ...prev[tabKey],
              photos: (prev[tabKey]?.photos || []).map(patchPhoto)
            }
          }
        }
        return updated
      })

      setPhotos(prev => prev.map(patchPhoto))
      setFavoritesList(prev => prev.map(patchPhoto))
      setEvent((prev: any) => {
        if (!prev) return prev
        const currentLockedCount = Number(prev.tabCounts?.['LOCKED'] ?? 0)
        const nextLockedCount = Math.max(0, currentLockedCount + (nextPrivate ? 1 : -1))
        return {
          ...prev,
          tabCounts: {
            ...(prev.tabCounts || {}),
            LOCKED: nextLockedCount,
            'LOCKED 🔐': nextLockedCount
          }
        }
      })
    } catch (err: any) {
      alert(err?.message || 'Failed to update photo privacy')
    } finally {
      setTogglingPrivacyIds(prev => {
        const next = { ...prev }
        delete next[photo.id]
        return next
      })
    }
  }

  const openDeleteConfirm = (photo: any) => {
    if (!photo?.id || !isBrideOrGroom) return
    setDeletePhotoError('')
    setPhotoToDelete(photo)
  }

  useEffect(() => {
    const dialog = deleteDialogRef.current
    if (!dialog) return
    if (photoToDelete) {
      if (!dialog.open) {
        dialog.showModal()
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [photoToDelete])

  useEffect(() => {
    const dialog = deleteDialogRef.current
    if (!dialog || ('closedBy' in HTMLDialogElement.prototype)) return
    let pressedOutside = false
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect()
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
    }
    const onDown = (e: PointerEvent) => { pressedOutside = isOutside(e) }
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && !deletingPhoto) {
        dialog.close()
      }
      pressedOutside = false
    }
    dialog.addEventListener('pointerdown', onDown)
    dialog.addEventListener('pointerup', onUp)
    return () => {
      dialog.removeEventListener('pointerdown', onDown)
      dialog.removeEventListener('pointerup', onUp)
    }
  }, [deletingPhoto])

  const handleConfirmDeletePhoto = async () => {
    if (!photoToDelete?.id || deletingPhoto) return
    const token = localStorage.getItem(`mv_gallery_token_${slug}`)
    if (!token) return

    setDeletingPhoto(true)
    setDeletePhotoError('')
    const targetId = photoToDelete.id
    const wasLocked = Boolean(photoToDelete.isPrivate || photoToDelete.isLocked)
    const targetTabName = photoToDelete.tabName ? String(photoToDelete.tabName).trim().toUpperCase() : null

    try {
      const res = await fetch(`${apiUrl}/api/gallery/public/events/${slug}/photos/${targetId}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${token}`
        }
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.error || 'Failed to delete photo')
      }

      const nextActiveLength = activePhotosList.filter((item: any) => item.id !== targetId).length
      if (activePhotoIndex !== null) {
        if (nextActiveLength === 0) {
          setActivePhotoIndex(null)
        } else if (activePhotoIndex >= nextActiveLength) {
          setActivePhotoIndex(nextActiveLength - 1)
        }
      }

      setTabCache(prev => {
        const updated: typeof prev = {}
        for (const tabKey of Object.keys(prev)) {
          updated[tabKey] = {
            ...prev[tabKey],
            photos: (prev[tabKey]?.photos || []).filter((item: any) => item.id !== targetId)
          }
        }
        return updated
      })
      setPhotos(prev => prev.filter(item => item.id !== targetId))
      setFavoritesList(prev => prev.filter(item => item.id !== targetId))
      setTotalPhotos(prev => Math.max(0, prev - 1))
      setTotalMatchedPhotos(prev => (photos.some(item => item.id === targetId) ? Math.max(0, prev - 1) : prev))
      setEvent((prev: any) => {
        if (!prev?.tabCounts) return prev
        const nextCounts = { ...prev.tabCounts }
        if (typeof nextCounts['ALL'] === 'number') nextCounts['ALL'] = Math.max(0, nextCounts['ALL'] - 1)
        if (wasLocked && typeof nextCounts['LOCKED'] === 'number') {
          nextCounts['LOCKED'] = Math.max(0, nextCounts['LOCKED'] - 1)
          nextCounts['LOCKED 🔐'] = nextCounts['LOCKED']
        }
        if (targetTabName && typeof nextCounts[targetTabName] === 'number') {
          nextCounts[targetTabName] = Math.max(0, nextCounts[targetTabName] - 1)
        }
        return { ...prev, tabCounts: nextCounts }
      })

      setPhotoToDelete(null)
    } catch (err: any) {
      setDeletePhotoError(err?.message || 'Failed to delete photo')
    } finally {
      setDeletingPhoto(false)
    }
  }

  const renderPrivilegedCardControls = (p: any) => {
    if (!isBrideOrGroom) return null
    const isLocked = Boolean(p.isPrivate || p.isLocked)
    const isToggling = Boolean(togglingPrivacyIds[p.id])

    return (
      <>
        {isLocked && (
          <div
            className="absolute top-2.5 left-2.5 z-10 pointer-events-none flex items-center gap-1 px-2 py-1"
            style={{
              backgroundColor: 'rgba(15, 15, 15, 0.72)',
              backdropFilter: 'blur(6px)',
              WebkitBackdropFilter: 'blur(6px)',
              color: '#f5f4f0',
              fontFamily: "'Montserrat', system-ui, sans-serif",
              fontSize: '0.5625rem',
              fontWeight: 600,
              letterSpacing: '0.12em',
              textTransform: 'uppercase',
              borderRadius: '2px',
            }}
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
            <span>Locked</span>
          </div>
        )}

        <div
          className={`absolute top-2.5 right-2.5 z-10 flex items-center gap-1.5 transition-opacity ${
            isLocked ? 'opacity-100' : 'opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100'
          }`}
        >
          <button
            type="button"
            disabled={isToggling}
            aria-label={isLocked ? 'Unlock photo' : 'Lock photo'}
            aria-pressed={isLocked}
            onClick={(e) => {
              e.stopPropagation()
              handleTogglePhotoPrivacy(p)
            }}
            className="flex items-center justify-center rounded-[2px] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            style={{
              minWidth: '28px',
              minHeight: '28px',
              backgroundColor: isLocked ? 'rgba(28, 26, 24, 0.85)' : 'rgba(15, 15, 15, 0.65)',
              backdropFilter: 'blur(6px)',
              WebkitBackdropFilter: 'blur(6px)',
              border: '1px solid rgba(255, 255, 255, 0.22)',
              color: isLocked ? '#fbbf24' : '#ffffff',
              opacity: isToggling ? 0.55 : 1,
            }}
          >
            {isLocked ? (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
            ) : (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                <path d="M7 11V7a5 5 0 0 1 9.9-1" />
              </svg>
            )}
          </button>

          <button
            type="button"
            aria-label="Delete photo"
            onClick={(e) => {
              e.stopPropagation()
              openDeleteConfirm(p)
            }}
            className="flex items-center justify-center rounded-[2px] cursor-pointer text-white hover:text-rose-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            style={{
              minWidth: '28px',
              minHeight: '28px',
              backgroundColor: 'rgba(15, 15, 15, 0.65)',
              backdropFilter: 'blur(6px)',
              WebkitBackdropFilter: 'blur(6px)',
              border: '1px solid rgba(255, 255, 255, 0.22)',
            }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
              <path d="M10 11v6" />
              <path d="M14 11v6" />
              <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
            </svg>
          </button>
        </div>
      </>
    )
  }

  const handleDownloadMyPhotos = () => {
    const token = localStorage.getItem(`mv_gallery_token_${slug}`)
    if (!token) {
      alert('Authentication token not found. Please refresh or log in again.')
      return
    }
    window.location.href = `${apiUrl}/api/gallery/public/events/${slug}/download-my-photos?token=${encodeURIComponent(token)}`
  }

  const handleSelfieUploadClick = () => {
    fileInputRef.current?.click()
  }

  const handleDownload = async (url: string, filename: string) => {
    if (event && event.allowDownloads === false && !isUniversalAdmin) {
      alert('Downloads are disabled for this gallery.');
      return;
    }
    if (!url) return;
    const safeFilename = filename || 'photo.jpg';

    const token = localStorage.getItem(`mv_gallery_token_${slug}`) || '';
    const downloadProxyUrl = `${apiUrl}/api/gallery/public/download-proxy?url=${encodeURIComponent(url)}&filename=${encodeURIComponent(safeFilename)}&token=${encodeURIComponent(token)}`;

    try {
      const res = await fetch(downloadProxyUrl);
      if (res.ok) {
        const blob = await res.blob();
        const blobUrl = URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = safeFilename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
        return;
      }
    } catch (err) {
      console.warn('Fetch blob download failed, attempting iframe fallback:', err);
    }

    // Fallback: Trigger navigation/download via background iframe
    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    iframe.src = downloadProxyUrl;
    document.body.appendChild(iframe);
    setTimeout(() => {
      if (document.body.contains(iframe)) {
        document.body.removeChild(iframe);
      }
    }, 15000);
  }

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    // Show preview of selfie
    const reader = new FileReader()
    reader.onloadend = () => {
      setSelfiePreview(reader.result as string)
    }
    reader.readAsDataURL(file)

    setSearching(true)
    setErrorSearch('')
    setViewMode('matched')

    const token = localStorage.getItem(`mv_gallery_token_${slug}`)
    const formData = new FormData()
    formData.append('selfie', file)

    try {
      const res = await fetch(`${apiUrl}/api/gallery/public/events/${slug}/search`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`
        },
        body: formData
      })

      if (!res.ok) throw new Error('Face matching failed. Please try a different photo.')
      const data = await res.json()
      
      setPhotos(data.photos || [])
      setTotalMatchedPhotos(data.total ?? (data.photos?.length || 0))
      setHasMoreMatched(data.hasMore ?? false)
      setHasSearched(true)
    } catch (err: any) {
      setErrorSearch(err.message)
    } finally {
      setSearching(false)
    }
  }

  const [errorSearch, setErrorSearch] = useState('')



  const openProfile = () => {
    if (!guest) return
    setEditName(guest.name || '')
    setEditPhone(guest.phoneNumber || '')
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

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault()
    const token = localStorage.getItem(`mv_gallery_token_${slug}`)
    if (!token) return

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
        return
      }
    }

    try {
      const formData = new FormData()
      formData.append('name', editName)
      formData.append('phoneNumber', editPhone)
      if (newSelfieFile) {
        formData.append('selfie', newSelfieFile)
      }

      const res = await fetch(`${apiUrl}/api/gallery/public/events/${slug}/profile/update`, {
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
        // Update local storage guest data
      const updatedGuest = {
        ...guest,
        name: data.profile.name,
        phoneNumber: data.profile.phoneNumber,
        hasSelfie: data.profile.hasSelfie,
        hasFullAccess: data.profile.hasFullAccess !== undefined ? data.profile.hasFullAccess : guest.hasFullAccess,
        displayRole: data.profile.displayRole ?? guest.displayRole,
        isUniversalAdmin: data.profile.isUniversalAdmin ?? guest.isUniversalAdmin,
        isBrideOrGroom: data.profile.isBrideOrGroom ?? guest.isBrideOrGroom,
        selfieUrl: data.profile.selfieUrl || guest.selfieUrl,
        selfieGuestId: data.profile.selfieGuestId || guest.selfieGuestId
      }
      localStorage.setItem(`mv_gallery_guest_${slug}`, JSON.stringify(updatedGuest))
      setGuest(updatedGuest)

      // Also keep mv_circle_profile in sync so home page updates seamlessly
      try {
        const circleProfStr = localStorage.getItem('mv_circle_profile')
        if (circleProfStr) {
          const cp = JSON.parse(circleProfStr)
          localStorage.setItem('mv_circle_profile', JSON.stringify({ ...cp, ...data.profile }))
        }
      } catch (_) {}

      // Re-load selfie image preview URL
      if (data.profile.selfieUrl && typeof data.profile.selfieUrl === 'string' && data.profile.selfieUrl.startsWith('http')) {
        setSelfiePreview(data.profile.selfieUrl)
      } else if (data.profile.selfieGuestId) {
        fetchAuthenticatedSelfie(data.profile.selfieGuestId)
      }

      setShowProfileModal(false)
      // Reload matched photos since selfie has changed!
      loadMatchedPhotos()
    } catch (err: any) {
      setUpdateError(err.message)
    } finally {
      setUpdatingProfile(false)
    }
  }



  const renderSkeletons = () => (
    <div style={{ display: 'flex', gap: '12px', width: '100%', padding: '16px clamp(0.75rem, 3vw, 2.5rem) 32px', background: '#fff' }} className="story-masonry">
      {[1, 2, 3].map((colIdx) => {
        const aspects = colIdx === 1 ? ['2/3', '3/4', '2/3'] :
                        colIdx === 2 ? ['3/4', '2/3', '3/4'] :
                                       ['2/3', '2/3', '3/4'];
        return (
          <div key={colIdx} style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {aspects.map((aspect, idx) => (
              <div 
                key={idx}
                className="skeleton-card"
                style={{ aspectRatio: aspect }}
              />
            ))}
          </div>
        );
      })}
    </div>
  );

  if (loadingEvent) {
    return (
      <div 
        className="force-light flex min-h-screen w-full flex-col items-center justify-center bg-[#111111] text-white select-none"
        style={{ colorScheme: 'light', background: '#111111' }}
      >
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-solid border-white/20 border-t-white mb-4"></div>
        <p className="font-sans text-xs tracking-widest uppercase text-neutral-400">Loading gallery...</p>
      </div>
    )
  }

  const isDownloadBlocked = Boolean(
    event &&
    event.allowDownloads === false &&
    !event.isPreviewMode &&
    !event.isAdminAccess &&
    !event.isUniversalAdmin &&
    !guest?.isUniversalAdmin
  );

  if (isMobileDevice || isDownloadBlocked) {
    const handleOpenAppFromGate = () => {
      const { appStoreUrl, androidIntentUrl } = buildStoreLinks(slug)

      if (devicePlatform === 'ios') {
        window.location.href = appStoreUrl
      } else if (devicePlatform === 'android') {
        window.location.href = androidIntentUrl
      } else {
        window.location.href = appStoreUrl
      }
    }

    return (
      <div 
        className="force-light relative flex min-h-screen w-full flex-col items-center justify-center p-4 text-center select-none overflow-hidden"
        style={{
          colorScheme: 'light',
          backgroundColor: '#0a0a0a',
          color: '#ffffff',
          fontFamily: '"Montserrat", system-ui, sans-serif',
          cursor: 'default'
        }}
      >
        {/* Full-bleed Cover Photo in background */}
        {event?.coverPhotoUrl && (
          <picture>
            {event?.coverPhotoMobileUrl && (
              <source media="(max-width: 767px)" srcSet={encodeURI(event.coverPhotoMobileUrl)} />
            )}
            <img
              src={event.coverPhotoUrl}
              alt={event?.title || 'Wedding Gallery'}
              onDragStart={(e) => e.preventDefault()}
              className="pointer-events-none select-none absolute inset-0 w-full h-full object-cover object-center"
            />
          </picture>
        )}
        {/* Subtle dark overlay with backdrop blur */}
        <div 
          className="absolute inset-0 bg-black/60 backdrop-blur-md"
          style={{ zIndex: 1, cursor: 'default' }}
        />

        {/* Small Dialog Box (Matching selfie dialog box style) */}
        <div 
          className="relative z-10 flex w-full max-w-[390px] flex-col items-center"
          style={{
            backgroundColor: 'rgba(15, 15, 15, 0.72)',
            backdropFilter: 'blur(30px)',
            WebkitBackdropFilter: 'blur(30px)',
            borderRadius: '0px',
            border: '1px solid rgba(255, 255, 255, 0.12)',
            boxShadow: '0 40px 80px rgba(0, 0, 0, 0.55)',
            padding: '2.5rem 1.75rem 2rem',
            cursor: 'default'
          }}
        >
          {/* Close 'X' Button returning to cover */}
          <button
            onClick={() => router.push(`/${slug}/gallery`)}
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

          {isMobileDevice ? (
            <button
              onClick={handleOpenAppFromGate}
              style={{
                fontFamily: '"Montserrat", system-ui, sans-serif',
                fontSize: '0.75rem',
                fontWeight: 600,
                letterSpacing: '0.15em',
                textTransform: 'uppercase',
                backgroundColor: '#ffffff',
                color: '#000000',
                padding: '0.9rem 1.75rem',
                border: 'none',
                width: '100%',
                cursor: 'pointer',
                boxShadow: '0 4px 14px rgba(0,0,0,0.4)'
              }}
              className="hover:bg-neutral-200 active:scale-98 transition-all"
            >
              Open in Misty Visuals App
            </button>
          ) : (
            <>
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

              {/* Return to Cover */}
              <button
                onClick={() => router.push(`/${slug}/gallery`)}
                style={{
                  marginTop: '1.5rem',
                  background: 'none',
                  border: 'none',
                  color: 'rgba(255, 255, 255, 0.45)',
                  fontFamily: '"Montserrat", system-ui, sans-serif',
                  fontSize: '0.65rem',
                  letterSpacing: '0.12em',
                  textTransform: 'uppercase',
                  cursor: 'pointer',
                  textDecoration: 'underline'
                }}
                className="hover:text-white transition-colors"
              >
                ← Return to Gallery Cover
              </button>
            </>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="relative min-h-screen w-full text-[#111111] flex flex-col justify-between force-light" style={{ colorScheme: 'light', background: '#ffffff' }}>
      <style dangerouslySetInnerHTML={{ __html: `
        @keyframes heartPop {
          0% { transform: scale(0); opacity: 0; }
          15% { transform: scale(1.2); opacity: 0.9; }
          30% { transform: scale(1); opacity: 0.9; }
          80% { transform: scale(1); opacity: 0.9; }
          100% { transform: scale(1.4); opacity: 0; }
        }
        .animate-heart-pop {
          animation: heartPop 0.8s cubic-bezier(0.175, 0.885, 0.32, 1.275) forwards;
        }
        .gallery-item img {
          opacity: 0;
          transition: opacity 0.5s ease, transform 0.4s ease-out !important;
        }
        .gallery-item img.loaded {
          opacity: 1;
        }
        .gallery-item:hover img.loaded {
          transform: scale(1.02) !important;
        }
        html.lightbox-open,
        html.lightbox-open body {
          overflow: hidden !important;
        }
        #gallery-tabs-row::-webkit-scrollbar {
          display: none;
        }
        #gallery-tabs-row {
          -ms-overflow-style: none;
          scrollbar-width: none;
        }
        .skeleton-card {
          width: 100%;
          background: #eae8e3;
          position: relative;
          overflow: hidden;
          border-radius: 0px;
        }
        .skeleton-card::after {
          content: "";
          position: absolute;
          top: 0; right: 0; bottom: 0; left: 0;
          background: linear-gradient(
            90deg,
            rgba(255, 255, 255, 0) 0%,
            rgba(255, 255, 255, 0.5) 50%,
            rgba(255, 255, 255, 0) 100%
          );
          transform: translateX(-100%);
          animation: shimmer-anim 1.6s infinite;
        }
        @keyframes shimmer-anim {
          100% {
            transform: translateX(100%);
          }
        }
      `}} />
      
      {/* ── Full-bleed Cover ── */}
      <div style={{
        position: 'relative',
        width: '100%',
        height: '100svh',
        minHeight: '560px',
        overflow: 'hidden',
        background: '#111',
      }}>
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
        }} />

        {/* My Circle back link — top left */}
        <Link href="/" style={{
          position: 'absolute', top: 'clamp(1rem, 3.5vw, 2.25rem)', left: 'clamp(1rem, 4vw, 2.5rem)',
          display: 'flex', alignItems: 'center', gap: '0.5rem',
          fontFamily: "'Montserrat', system-ui, sans-serif", fontSize: '0.5625rem',
          letterSpacing: '0.25em', textTransform: 'uppercase',
          color: '#fff', textDecoration: 'none',
          fontWeight: 500, opacity: 1,
          transition: 'color 0.2s',
          zIndex: 40,
        }} className="back-link">
          <svg width="12" height="10" viewBox="0 0 12 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round">
            <polyline points="5,1 1,5 5,9" /><line x1="1" y1="5" x2="11" y2="5" />
          </svg>
          My Circle
        </Link>

        {/* Brand & Sign Out button — top right */}
        <div style={{
          position: 'absolute', top: 'clamp(1rem, 3.5vw, 2.25rem)', right: 'clamp(1rem, 4vw, 2.5rem)',
          display: 'flex', alignItems: 'center', gap: 'clamp(0.5rem, 2vw, 1rem)',
          zIndex: 40,
        }}>

          <UserAvatarDropdown
            selfieUrl={selfiePreview}
            onProfileClick={openProfile}
            onLogoutClick={handleLogout}
            darkTheme={true}
          />
        </div>

        <div style={{
          position: 'absolute', inset: 0,
          display: 'flex', flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          padding: '0 2rem',
          justifyContent: 'center'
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
              marginBottom: '2.5rem',
            }}>
              {new Date(event.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}
            </p>
          )}

          {/* Scroll CTA */}
          <a
            href="#details"
            onClick={(e) => {
              e.preventDefault();
              const el = document.getElementById('details');
              if (el) {
                el.scrollIntoView({ behavior: 'smooth' });
              }
            }}
            style={{
              display: 'inline-block',
              fontFamily: 'var(--font-sans)',
              fontSize: '0.5625rem',
              fontWeight: 500,
              letterSpacing: '0.25em',
              textTransform: 'uppercase',
              color: '#fff',
              border: '1px solid #fff',
              padding: '0.9rem 2.25rem',
              textDecoration: 'none',
              transition: 'background 0.3s, border-color 0.3s',
            }}
            className="cover-cta"
          >
            View Gallery
          </a>
        </div>

        {/* Photo count — bottom left */}
        {allPhotos.length > 0 && (
          <div style={{
            position: 'absolute', bottom: '1.75rem', left: 'clamp(0.75rem, 3vw, 2.5rem)',
            fontFamily: "'Montserrat', system-ui, sans-serif",
            fontSize: 'clamp(0.5rem, 1vw, 0.5875rem)',
            letterSpacing: '0.22em', color: '#fff',
            textTransform: 'uppercase',
            fontWeight: 300,
            zIndex: 10,
          }}>
            {totalPhotos > 0 ? totalPhotos : allPhotos.length > 0 ? allPhotos.length : ''} {(totalPhotos > 0 || allPhotos.length > 0) ? 'photographs' : ''}
          </div>
        )}

        {/* Logo — static, centred, slightly above the arrow, clickable */}
        <a href="https://www.mistyvisuals.com" target="_blank" rel="noopener noreferrer" style={{
          position: 'absolute', bottom: '4rem', left: '50%',
          transform: 'translateX(-50%)',
          width: '112px', zIndex: 10,
          display: 'block'
        }}>
          <img
            src="/logo-white.png"
            alt="Misty Visuals"
            style={{ width: '100%', display: 'block', opacity: 1 }}
          />
        </a>

        {/* Scroll down chevron */}
        <div className="scroll-chevron" style={{
          position: 'absolute', bottom: '1.75rem', left: '50%', transform: 'translateX(-50%)',
        }}>
          <svg width="14" height="8" viewBox="0 0 14 8" fill="none" stroke="#fff" strokeWidth="1.2" strokeLinecap="round">
            <polyline points="1,1 7,7 13,1" />
          </svg>
        </div>
      </div>

      {/* ── Couple Details ── */}
      <div id="details" style={{ 
        background: '#fff', 
        padding: 'clamp(2rem, 4vh, 4rem) clamp(0.75rem, 3vw, 2.5rem)',
        textAlign: 'left',
        maxWidth: '800px',
        margin: '0',
        width: '100%',
      }}>
        <link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@100..900&display=swap" rel="stylesheet" />
        <h1 style={{
          fontFamily: "'Montserrat', system-ui, sans-serif",
          fontSize: 'clamp(1.25rem, 2.5vw, 2rem)',
          fontWeight: 400,
          letterSpacing: '0.15em',
          textTransform: 'uppercase',
          color: '#1c1a18',
          margin: '0 0 0.5rem 0',
          lineHeight: '1.2',
        }}>
          {(event?.title || '').replace(/'s\s+Wedding/gi, '').replace('&', '').replace(/\s+/g, ' ').trim()}
        </h1>
        
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          {event?.date && (
            <p style={{
              fontFamily: "'Montserrat', system-ui, sans-serif",
              fontSize: '0.625rem',
              fontWeight: 500,
              letterSpacing: '0.25em',
              textTransform: 'uppercase',
              color: '#4a4540',
              margin: '0',
            }}>
              {new Date(event.date).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}
            </p>
          )}
          {isBrideOrGroom && (
            <span style={{
              fontFamily: "'Montserrat', system-ui, sans-serif",
              fontSize: '0.5625rem',
              fontWeight: 600,
              letterSpacing: '0.16em',
              textTransform: 'uppercase',
              color: '#1c1a18',
              backgroundColor: '#f5f4f0',
              border: '1px solid #ddd8d0',
              padding: '0.2rem 0.55rem',
              borderRadius: '2px',
            }}>
              {isUniversalAdmin
                ? 'Admin Access'
                : resolvedDisplayRole === 'BRIDE'
                  ? 'Bride'
                  : resolvedDisplayRole === 'GROOM'
                    ? 'Groom'
                    : 'Couple'}
            </span>
          )}
        </div>
      </div>

      {/* Navigation Tabs */}
      <div id="gallery-tabs" className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-t border-neutral-100 w-full" style={{ padding: '1.5rem 0 0.5rem' }}>
        <div className="flex items-center justify-between w-full px-[clamp(0.75rem,3vw,2.5rem)] gap-4">
          <div id="gallery-tabs-row" className="flex gap-6 md:gap-12 justify-start overflow-x-auto whitespace-nowrap" style={{ WebkitOverflowScrolling: 'touch' }}>
          {/* ALL Tab */}
          {(guest?.hasFullAccess || isBrideOrGroom) && (
            <button 
              onClick={() => {
                setViewMode('all');
                setActiveAllTab('');
                if (!tabCacheRef.current['']?.photos?.length) {
                  loadAllPhotos('');
                }
              }}
              style={{
                background: 'none', border: 'none', cursor: 'pointer',
                fontFamily: "'Montserrat', system-ui, sans-serif", fontSize: '0.6875rem',
                letterSpacing: '0.15em', textTransform: 'uppercase',
                color: (viewMode === 'all' && activeAllTab === '') ? '#1c1a18' : '#8c867e',
                paddingBottom: '0.25rem',
                borderBottom: (viewMode === 'all' && activeAllTab === '') ? '1px solid #1c1a18' : '1px solid transparent',
                transition: 'all 0.2s',
                fontWeight: 400,
                flexShrink: 0
              }}
            >
              All {event?.tabCounts?.['ALL'] ? `(${event.tabCounts['ALL']})` : (totalPhotos > 0 ? `(${totalPhotos})` : '')}
            </button>
          )}

          {/* MY PHOTOS Tab */}
          <button 
            onClick={() => {
              setViewMode('matched');
            }}
            style={{
              background: 'none', border: 'none', cursor: 'pointer',
              fontFamily: "'Montserrat', system-ui, sans-serif", fontSize: '0.6875rem',
              letterSpacing: '0.15em', textTransform: 'uppercase',
              color: viewMode === 'matched' ? '#1c1a18' : '#8c867e',
              paddingBottom: '0.25rem',
              borderBottom: viewMode === 'matched' ? '1px solid #1c1a18' : '1px solid transparent',
              transition: 'all 0.2s',
              fontWeight: 400,
              flexShrink: 0
            }}
          >
            My Photos {totalMatchedPhotos > 0 ? `(${totalMatchedPhotos})` : (photos.length > 0 ? `(${photos.length})` : '')}
          </button>

          {/* MY FAVOURITES Tab */}
          {favoritesList.length > 0 && (
            <button 
              onClick={() => {
                setViewMode('favorites');
              }}
              style={{
                background: 'none', border: 'none', cursor: 'pointer',
                fontFamily: "'Montserrat', system-ui, sans-serif", fontSize: '0.6875rem',
                letterSpacing: '0.15em', textTransform: 'uppercase',
                color: viewMode === 'favorites' ? '#1c1a18' : '#8c867e',
                paddingBottom: '0.25rem',
                borderBottom: viewMode === 'favorites' ? '1px solid #1c1a18' : '1px solid transparent',
                transition: 'all 0.2s',
                fontWeight: 400,
                flexShrink: 0
              }}
            >
              My Favourites {favoritesList.length > 0 ? `(${favoritesList.length})` : ''}
            </button>
          )}

          {/* Dynamic Event Tabs */}
          {allPhotosTabs.map(tab => {
            const count = getTabCount(tab)
            return (
              <button
                key={tab}
                onClick={() => {
                  setViewMode('all');
                  setActiveAllTab(tab);
                  if (!tabCacheRef.current[tab]?.photos?.length) {
                    loadAllPhotos(tab);
                  }
                }}
                style={{
                  background: 'none', border: 'none', cursor: 'pointer',
                  fontFamily: "'Montserrat', system-ui, sans-serif", fontSize: '0.6875rem',
                  letterSpacing: '0.15em', textTransform: 'uppercase',
                  color: (viewMode === 'all' && activeAllTab === tab) ? '#1c1a18' : '#8c867e',
                  paddingBottom: '0.25rem',
                  borderBottom: (viewMode === 'all' && activeAllTab === tab) ? '1px solid #1c1a18' : '1px solid transparent',
                  transition: 'all 0.2s',
                  fontWeight: 400,
                  flexShrink: 0
                }}
              >
                {tab} {count !== null ? `(${count})` : ''}
              </button>
            )
          })}

          {/* Locked Vault Tab (Bride, Groom, Couple & Universal Admin only) */}
          {isBrideOrGroom && (() => {
            const lockedCount = getTabCount('LOCKED') ?? (tabCache['LOCKED']?.photos?.length || null)
            return (
              <button
                onClick={() => {
                  setViewMode('all')
                  setActiveAllTab('LOCKED')
                  if (!tabCacheRef.current['LOCKED']?.photos?.length) {
                    loadAllPhotos('LOCKED')
                  }
                }}
                style={{
                  background: 'none', border: 'none', cursor: 'pointer',
                  fontFamily: "'Montserrat', system-ui, sans-serif", fontSize: '0.6875rem',
                  letterSpacing: '0.15em', textTransform: 'uppercase',
                  color: (viewMode === 'all' && activeAllTab === 'LOCKED') ? '#1c1a18' : '#8c867e',
                  paddingBottom: '0.25rem',
                  borderBottom: (viewMode === 'all' && activeAllTab === 'LOCKED') ? '1px solid #1c1a18' : '1px solid transparent',
                  transition: 'all 0.2s',
                  fontWeight: 400,
                  flexShrink: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem'
                }}
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
                Locked {lockedCount !== null && lockedCount > 0 ? `(${lockedCount})` : ''}
              </button>
            )
          })()}
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
          {/* Matched Photos Download Button (only in My Photos tab) */}
          {viewMode === 'matched' && (event?.allowDownloads !== false || isUniversalAdmin) && photos.length > 1 && (
            <button
              onClick={handleDownloadMyPhotos}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.4rem',
                background: 'none',
                border: '1px solid #ddd8d0',
                borderRadius: '2px',
                color: '#1c1a18',
                padding: '0.5rem 1rem',
                fontSize: '0.5625rem',
                fontWeight: 600,
                letterSpacing: '0.15em',
                textTransform: 'uppercase',
                cursor: 'pointer',
                fontFamily: "'Montserrat', system-ui, sans-serif",
                transition: 'all 0.2s',
                flexShrink: 0
              }}
              onMouseOver={e => {
                e.currentTarget.style.backgroundColor = '#1c1a18'
                e.currentTarget.style.color = '#ffffff'
                e.currentTarget.style.borderColor = '#1c1a18'
              }}
              onMouseOut={e => {
                e.currentTarget.style.backgroundColor = 'transparent'
                e.currentTarget.style.color = '#1c1a18'
                e.currentTarget.style.borderColor = '#ddd8d0'
              }}
            >
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              {isBrideOrGroom ? 'Download My Photos' : 'Download All'}
            </button>
          )}
          {/* Full Gallery ZIP Download Button (Bride, Groom, Couple & Universal Admin only) */}
          {isBrideOrGroom && (event?.allowDownloads !== false || isUniversalAdmin) && (totalPhotos > 0 || allPhotos.length > 0) && (
            <button
              onClick={handleDownloadFullGallery}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.4rem',
                background: 'none',
                border: '1px solid #1c1a18',
                borderRadius: '2px',
                color: '#1c1a18',
                padding: '0.5rem 1rem',
                fontSize: '0.5625rem',
                fontWeight: 600,
                letterSpacing: '0.15em',
                textTransform: 'uppercase',
                cursor: 'pointer',
                fontFamily: "'Montserrat', system-ui, sans-serif",
                transition: 'all 0.2s',
                flexShrink: 0
              }}
              onMouseOver={e => {
                e.currentTarget.style.backgroundColor = '#1c1a18'
                e.currentTarget.style.color = '#ffffff'
              }}
              onMouseOut={e => {
                e.currentTarget.style.backgroundColor = 'transparent'
                e.currentTarget.style.color = '#1c1a18'
              }}
            >
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              Download All
            </button>
          )}
          </div>

        </div>
      </div>

      {/* Main Container */}
      <main className="flex-1 w-full pb-8 pt-0 flex flex-col items-stretch">
        {!isProfileSynced ? (
          <div className="py-20 flex flex-col items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-solid border-[#0f172a] border-t-transparent mb-4"></div>
            <p className="font-sans text-xs text-neutral-500">Checking access...</p>
          </div>
        ) : (
          <>
            {/* VIEW MODE: MATCHED */}
            {viewMode === 'matched' && (
          <div className="w-full flex flex-col items-center animate-waterfall">
            {loadingMatched ? (
              renderSkeletons()
            ) : photos.length > 0 ? (
              <>
              <div style={{ display: 'flex', gap: '12px', width: '100%', background: '#fff', padding: '16px clamp(0.75rem, 3vw, 2.5rem) 32px' }} className="story-masonry">
                {getBalancedColumns(photos).map((colPhotos, colIdx) => (
                  <div key={colIdx} style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    {colPhotos.map((p: any) => {
                      const globalIdx = photos.findIndex(item => item.r2Url === p.r2Url)
                      return (
                        <div
                          key={p.r2Url}
                          onClick={() => setActivePhotoIndex(globalIdx)}
                          onContextMenu={(e) => e.preventDefault()}
                          style={{
                            cursor: 'pointer',
                            overflow: 'hidden',
                            lineHeight: 0,
                            aspectRatio: aspects[String(p.id || p.r2Url || p.filename)] || p._gridAspect || '2/3',
                            position: 'relative',
                            userSelect: 'none',
                            WebkitTouchCallout: 'none'
                          }}
                          className="gallery-item group observed-photo"
                          data-photo-id={p.id}
                        >
                          <img
                            src={getThumbnailUrl(p, 400)}
                            alt=""
                            loading="lazy"
                            onLoad={(e) => handleImageLoad(e, p)}
                            onError={(e) => handleImageError(e, p)}
                            onDragStart={(e) => e.preventDefault()}
                            className="pointer-events-none select-none"
                            style={{
                              width: '100%',
                              height: '100%',
                              objectFit: isVideoItem(p) ? 'contain' : 'cover',
                              display: 'block',
                              imageOrientation: 'none',
                              backgroundColor: isVideoItem(p) ? '#000' : 'transparent',
                            }}
                          />
                          {/* ▶ Play badge for videos */}
                          {isVideoItem(p) && (
                            <div className="pointer-events-none" style={{
                              position: 'absolute', inset: 0,
                              display: 'flex', alignItems: 'center', justifyContent: 'center',
                            }}>
                              <div style={{
                                width: '40px', height: '40px', borderRadius: '50%',
                                background: 'rgba(0,0,0,0.55)',
                                backdropFilter: 'blur(4px)',
                                WebkitBackdropFilter: 'blur(4px)',
                                border: '1.5px solid rgba(255,255,255,0.55)',
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                              }}>
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="white" style={{ marginLeft: '2px' }}>
                                  <path d="M8 5v14l11-7z"/>
                                </svg>
                              </div>
                            </div>
                          )}
                          {/* Bottom-Right Controls (Download & Heart/Like) */}
                          {renderPrivilegedCardControls(p)}
                          <div 
                            className="absolute bottom-3 right-3 z-10 flex items-center gap-3"
                            style={{ transition: 'all 0.2s' }}
                          >
                            {/* Download Button */}
                            {(event?.allowDownloads !== false || isUniversalAdmin) && (
                              <div 
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDownload(p.r2Url || p.url || p.file_url || '', p.filename);
                                }}
                                className="cursor-pointer select-none opacity-0 group-hover:opacity-100 transition-opacity"
                                style={{ transition: 'all 0.2s' }}
                              >
                                <svg 
                                  className="w-5 h-5" 
                                  viewBox="0 0 24 24" 
                                  fill="none" 
                                  stroke="white" 
                                  strokeWidth="2.2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  style={{ filter: 'drop-shadow(0px 1px 3px rgba(0,0,0,0.85))' }}
                                >
                                  <line x1="12" y1="3" x2="12" y2="16" />
                                  <polyline points="6 10 12 16 18 10" />
                                  <line x1="4" y1="21" x2="20" y2="21" />
                                </svg>
                              </div>
                            )}

                            {/* Heart/Like Badge */}
                            <div 
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleLikeOnPhoto(p.id);
                              }}
                              className={`flex items-center gap-1.5 cursor-pointer select-none ${
                                p.likeCount > 0 || p.isLiked 
                                  ? 'opacity-100' 
                                  : 'opacity-0 group-hover:opacity-100'
                              }`}
                              style={{ transition: 'all 0.2s' }}
                            >
                              {p.isLiked ? (
                                <svg className="w-5 h-5 drop-shadow-[0_1px_2px_rgba(0,0,0,0.5)] fill-current text-red-500" viewBox="0 0 24 24">
                                  <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
                                </svg>
                              ) : (
                                <svg 
                                  className="w-5 h-5" 
                                  viewBox="0 0 24 24" 
                                  fill="none" 
                                  stroke="white" 
                                  strokeWidth="2.2"
                                  style={{ filter: 'drop-shadow(0px 1px 3px rgba(0,0,0,0.85))' }}
                                >
                                  <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
                                </svg>
                              )}
                              {p.likeCount > 0 && (
                                <span 
                                  style={{ 
                                    color: 'white', 
                                    textShadow: '0 1px 3px rgba(0,0,0,0.9), 0 1px 1px rgba(0,0,0,0.9)',
                                    fontFamily: 'system-ui, sans-serif'
                                  }} 
                                  className="text-xs font-bold"
                                >
                                  {p.likeCount}
                                </span>
                              )}
                            </div>
                          </div>
                          

                        </div>
                      )
                    })}
                  </div>
                ))}
              </div>

              {/* Infinite scroll sentinel + loading indicator for Matched Photos */}
              <div ref={sentinelRef} style={{ width: '100%', minHeight: '60px' }}>
                {loadingMoreMatched && (
                  <div className="flex py-10 items-center justify-center">
                    <div className="h-6 w-6 animate-spin rounded-full border-4 border-solid border-[#0f172a] border-t-transparent"></div>
                  </div>
                )}
                {!hasMoreMatched && photos.length > 0 && (
                  <div className="text-center py-8" style={{ fontFamily: "'Montserrat', system-ui, sans-serif", fontSize: '0.6rem', letterSpacing: '0.2em', textTransform: 'uppercase', color: '#b0a89e' }}>
                    All photos loaded
                  </div>
                )}
              </div>
              </>
            ) : (
              <div className="text-center py-20">
                <p className="font-lora text-lg text-neutral-600 mb-2">We couldn't find your photos from this event</p>
                <p className="font-sans text-xs text-neutral-400 max-w-xs mx-auto">
                  If more photos are uploaded later, we'll scan them automatically and notify you!
                </p>
              </div>
            )}
          </div>
        )}

        {/* VIEW MODE: MY FAVORITES */}
        {viewMode === 'favorites' && (
          <div className="w-full flex flex-col items-center animate-waterfall">
            {favoritesList.length > 0 ? (
              <div style={{ display: 'flex', gap: '12px', width: '100%', background: '#fff', padding: '16px clamp(0.75rem, 3vw, 2.5rem) 32px' }} className="story-masonry">
                {getBalancedColumns(favoritesList).map((colPhotos, colIdx) => (
                  <div key={colIdx} style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    {colPhotos.map((p: any) => {
                      const globalIdx = favoritesList.findIndex(item => item.r2Url === p.r2Url)
                      return (
                        <div
                          key={p.r2Url}
                          onClick={() => setActivePhotoIndex(globalIdx)}
                          onContextMenu={(e) => e.preventDefault()}
                          style={{
                            cursor: 'pointer',
                            overflow: 'hidden',
                            lineHeight: 0,
                            aspectRatio: aspects[String(p.id || p.r2Url || p.filename)] || p._gridAspect || '2/3',
                            position: 'relative',
                            userSelect: 'none',
                            WebkitTouchCallout: 'none'
                          }}
                          className="gallery-item group observed-photo"
                          data-photo-id={p.id}
                        >
                          <img
                            src={getThumbnailUrl(p, 400)}
                            alt=""
                            loading="lazy"
                            onLoad={(e) => handleImageLoad(e, p)}
                            onError={(e) => handleImageError(e, p)}
                            onDragStart={(e) => e.preventDefault()}
                            className="pointer-events-none select-none"
                            style={{
                              width: '100%',
                              height: '100%',
                              objectFit: isVideoItem(p) ? 'contain' : 'cover',
                              display: 'block',
                              imageOrientation: 'none',
                              backgroundColor: isVideoItem(p) ? '#000' : 'transparent',
                            }}
                          />
                          {/* ▶ Play badge for videos */}
                          {isVideoItem(p) && (
                            <div className="pointer-events-none" style={{
                              position: 'absolute', inset: 0,
                              display: 'flex', alignItems: 'center', justifyContent: 'center',
                            }}>
                              <div style={{
                                width: '40px', height: '40px', borderRadius: '50%',
                                background: 'rgba(0,0,0,0.55)',
                                backdropFilter: 'blur(4px)',
                                WebkitBackdropFilter: 'blur(4px)',
                                border: '1.5px solid rgba(255,255,255,0.55)',
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                              }}>
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="white" style={{ marginLeft: '2px' }}>
                                  <path d="M8 5v14l11-7z"/>
                                </svg>
                              </div>
                            </div>
                          )}
                          {/* Bottom-Right Controls (Download & Heart/Like) */}
                          {renderPrivilegedCardControls(p)}
                          <div 
                            className="absolute bottom-3 right-3 z-10 flex items-center gap-3"
                            style={{ transition: 'all 0.2s' }}
                          >
                            {/* Download Button */}
                            {(event?.allowDownloads !== false || isUniversalAdmin) && (
                              <div 
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDownload(p.r2Url || p.url || p.file_url || '', p.filename);
                                }}
                                className="cursor-pointer select-none opacity-0 group-hover:opacity-100 transition-opacity"
                                style={{ transition: 'all 0.2s' }}
                              >
                                <svg 
                                  className="w-5 h-5" 
                                  viewBox="0 0 24 24" 
                                  fill="none" 
                                  stroke="white" 
                                  strokeWidth="2.2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  style={{ filter: 'drop-shadow(0px 1px 3px rgba(0,0,0,0.85))' }}
                                >
                                  <line x1="12" y1="3" x2="12" y2="16" />
                                  <polyline points="6 10 12 16 18 10" />
                                  <line x1="4" y1="21" x2="20" y2="21" />
                                </svg>
                              </div>
                            )}

                            {/* Heart/Like Badge */}
                            <div 
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleLikeOnPhoto(p.id);
                              }}
                              className={`flex items-center gap-1.5 cursor-pointer select-none ${
                                p.likeCount > 0 || p.isLiked 
                                  ? 'opacity-100' 
                                  : 'opacity-0 group-hover:opacity-100'
                              }`}
                              style={{ transition: 'all 0.2s' }}
                            >
                              {p.isLiked ? (
                                <svg className="w-5 h-5 drop-shadow-[0_1px_2px_rgba(0,0,0,0.5)] fill-current text-red-500" viewBox="0 0 24 24">
                                  <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
                                </svg>
                              ) : (
                                <svg 
                                  className="w-5 h-5" 
                                  viewBox="0 0 24 24" 
                                  fill="none" 
                                  stroke="white" 
                                  strokeWidth="2.2"
                                  style={{ filter: 'drop-shadow(0px 1px 3px rgba(0,0,0,0.85))' }}
                                >
                                  <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
                                </svg>
                              )}
                              {p.likeCount > 0 && (
                                <span 
                                  style={{ 
                                    color: 'white', 
                                    textShadow: '0 1px 3px rgba(0,0,0,0.9), 0 1px 1px rgba(0,0,0,0.9)',
                                    fontFamily: 'system-ui, sans-serif'
                                  }} 
                                  className="text-xs font-bold"
                                >
                                  {p.likeCount}
                                </span>
                              )}
                            </div>
                          </div>
                          

                        </div>
                      )
                    })}
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-center py-20">
                <p className="font-lora text-lg text-neutral-600 mb-2">No favourites selected yet</p>
                <p className="font-sans text-xs text-neutral-400 max-w-xs mx-auto">
                  Double-tap any photo in the viewer to add it to your favourites!
                </p>
              </div>
            )}
          </div>
        )}


        {/* VIEW MODE: BROWSE ALL PHOTOS */}
        {viewMode === 'all' && (
          <div className="w-full flex flex-col items-center animate-waterfall">
            {allPhotos.length === 0 && loadingMore ? (
              renderSkeletons()
            ) : allPhotos.length > 0 ? (
              <>
                {/* Masonry Grid — allPhotos is already tab-filtered by backend */}
                <div style={{ display: 'flex', gap: '12px', width: '100%', background: '#fff', padding: '16px clamp(0.75rem, 3vw, 2.5rem) 32px' }} className="story-masonry">
                  {getBalancedColumns(allPhotos).map((colPhotos, colIdx) => (
                    <div key={colIdx} style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      {colPhotos.map((p: any) => {
                        const globalIdx = allPhotos.findIndex(item => item.r2Url === p.r2Url)
                        return (
                          <div
                            key={p.r2Url}
                            onClick={() => setActivePhotoIndex(globalIdx)}
                            onContextMenu={(e) => e.preventDefault()}
                            style={{
                              cursor: 'pointer',
                              overflow: 'hidden',
                              lineHeight: 0,
                              aspectRatio: aspects[String(p.id || p.r2Url || p.filename)] || p._gridAspect || '2/3',
                              position: 'relative',
                              userSelect: 'none',
                              WebkitTouchCallout: 'none'
                            }}
                            className="gallery-item group observed-photo"
                            data-photo-id={p.id}
                          >
                            <img
                              src={getThumbnailUrl(p, 400)}
                              alt=""
                              loading="lazy"
                              onLoad={(e) => handleImageLoad(e, p)}
                              onError={(e) => handleImageError(e, p)}
                              onDragStart={(e) => e.preventDefault()}
                              className="pointer-events-none select-none"
                              style={{
                                width: '100%',
                                height: '100%',
                                objectFit: isVideoItem(p) ? 'contain' : 'cover',
                                display: 'block',
                                imageOrientation: 'none',
                                backgroundColor: isVideoItem(p) ? '#000' : 'transparent',
                              }}
                            />
                            {/* ▶ Play badge for videos */}
                            {isVideoItem(p) && (
                              <div className="pointer-events-none" style={{
                                position: 'absolute', inset: 0,
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                              }}>
                                <div style={{
                                  width: '40px', height: '40px', borderRadius: '50%',
                                  background: 'rgba(0,0,0,0.55)',
                                  backdropFilter: 'blur(4px)',
                                  WebkitBackdropFilter: 'blur(4px)',
                                  border: '1.5px solid rgba(255,255,255,0.55)',
                                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                                }}>
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="white" style={{ marginLeft: '2px' }}>
                                    <path d="M8 5v14l11-7z"/>
                                  </svg>
                                </div>
                              </div>
                            )}
                            {/* Bottom-Right Controls (Download & Heart/Like) */}
                            {renderPrivilegedCardControls(p)}
                            <div 
                              className="absolute bottom-3 right-3 z-10 flex items-center gap-3"
                              style={{ transition: 'all 0.2s' }}
                            >
                              {/* Download Button */}
                              {(event?.allowDownloads !== false || isUniversalAdmin) && (
                                <div 
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleDownload(p.r2Url || p.url || p.file_url || '', p.filename);
                                  }}
                                  className="cursor-pointer select-none opacity-0 group-hover:opacity-100 transition-opacity"
                                  style={{ transition: 'all 0.2s' }}
                                >
                                  <svg 
                                    className="w-5 h-5" 
                                    viewBox="0 0 24 24" 
                                    fill="none" 
                                    stroke="white" 
                                    strokeWidth="2.2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    style={{ filter: 'drop-shadow(0px 1px 3px rgba(0,0,0,0.85))' }}
                                  >
                                    <line x1="12" y1="3" x2="12" y2="16" />
                                    <polyline points="6 10 12 16 18 10" />
                                    <line x1="4" y1="21" x2="20" y2="21" />
                                  </svg>
                                </div>
                              )}

                              {/* Heart/Like Badge */}
                              <div 
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleLikeOnPhoto(p.id);
                                }}
                                className={`flex items-center gap-1.5 cursor-pointer select-none ${
                                  p.likeCount > 0 || p.isLiked 
                                    ? 'opacity-100' 
                                    : 'opacity-0 group-hover:opacity-100'
                                }`}
                                style={{ transition: 'all 0.2s' }}
                              >
                                {p.isLiked ? (
                                  <svg className="w-5 h-5 drop-shadow-[0_1px_2px_rgba(0,0,0,0.5)] fill-current text-red-500" viewBox="0 0 24 24">
                                    <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
                                  </svg>
                                ) : (
                                  <svg 
                                    className="w-5 h-5" 
                                    viewBox="0 0 24 24" 
                                    fill="none" 
                                    stroke="white" 
                                    strokeWidth="2.2"
                                    style={{ filter: 'drop-shadow(0px 1px 3px rgba(0,0,0,0.85))' }}
                                  >
                                    <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
                                  </svg>
                                )}
                                {p.likeCount > 0 && (
                                  <span 
                                    style={{ 
                                      color: 'white', 
                                      textShadow: '0 1px 3px rgba(0,0,0,0.9), 0 1px 1px rgba(0,0,0,0.9)',
                                      fontFamily: 'system-ui, sans-serif'
                                    }} 
                                    className="text-xs font-bold"
                                  >
                                    {p.likeCount}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  ))}
                </div>

                {/* Infinite scroll sentinel + loading indicator */}
                <div ref={sentinelRef} style={{ width: '100%', minHeight: '60px' }}>
                  {loadingMore && (
                    <div className="flex py-10 items-center justify-center">
                      <div className="h-6 w-6 animate-spin rounded-full border-4 border-solid border-[#0f172a] border-t-transparent"></div>
                    </div>
                  )}
                  {!hasMore && allPhotos.length > 0 && (
                    <div className="text-center py-8" style={{ fontFamily: "'Montserrat', system-ui, sans-serif", fontSize: '0.6rem', letterSpacing: '0.2em', textTransform: 'uppercase', color: '#b0a89e' }}>
                      All photos loaded
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="text-center py-16">
                <p className="font-lora text-lg text-neutral-600 mb-2">
                  {activeAllTab === 'LOCKED'
                    ? 'No locked photos yet'
                    : (event?.allowDownloads === false && !event?.isPreviewMode && !isUniversalAdmin ? 'App-Only Protected Gallery' : 'No photos in this gallery yet')}
                </p>
                <p className="font-sans text-xs text-neutral-400">
                  {activeAllTab === 'LOCKED'
                    ? 'Use the lock button on any photo to hide it from other guests.'
                    : (event?.allowDownloads === false && !event?.isPreviewMode && !isUniversalAdmin
                      ? 'This gallery can only be viewed in the Misty Visuals mobile app.'
                      : 'Photos from this event will appear here once published.')}
                </p>
              </div>
            )}
          </div>
        )}
          </>
        )}
      </main>

      

      {/* Lightbox / View Modal */}
      {activePhotoIndex !== null && activePhotosList[activePhotoIndex] && (
        <div
          role="dialog"
          aria-modal
          style={{
            position: 'fixed', inset: 0, zIndex: 300,
            background: 'rgba(8,6,4,0.97)',
            display: 'flex', flexDirection: 'column',
          }}
          onClick={() => setActivePhotoIndex(null)}
        >
          {/* Top bar — locked badge (left) & close (right) */}
          {(activePhotosList[activePhotoIndex].isPrivate || activePhotosList[activePhotoIndex].isLocked) && (
            <div
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                zIndex: 310,
                padding: '1.35rem 1.5rem',
                pointerEvents: 'none',
              }}
            >
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                  background: 'rgba(255,255,255,0.08)',
                  border: '1px solid rgba(251, 191, 36, 0.4)',
                  color: '#fbbf24',
                  padding: '0.35rem 0.7rem',
                  borderRadius: '2px',
                  fontFamily: "'Montserrat', system-ui, sans-serif",
                  fontSize: '0.5625rem',
                  fontWeight: 600,
                  letterSpacing: '0.16em',
                  textTransform: 'uppercase',
                }}
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
                Locked
              </span>
            </div>
          )}
          <div
            style={{
              position: 'absolute',
              top: 0,
              right: 0,
              zIndex: 310,
              padding: '1.25rem 1.5rem',
            }}
            onClick={e => e.stopPropagation()}
          >
            <button
              onClick={() => setActivePhotoIndex(null)}
              aria-label="Close"
              style={{
                width: '38px', height: '38px', borderRadius: '50%',
                background: 'rgba(255,255,255,0.07)',
                border: '1px solid rgba(255,255,255,0.1)',
                cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                color: 'rgba(255,255,255,0.6)', transition: 'background 0.2s',
              }}
              onMouseOver={e => (e.currentTarget.style.background = 'rgba(255,255,255,0.14)')}
              onMouseOut={e => (e.currentTarget.style.background = 'rgba(255,255,255,0.07)')}
            >
              <svg width="11" height="11" viewBox="0 0 11 11" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
                <line x1="1" y1="1" x2="10" y2="10"/><line x1="10" y1="1" x2="1" y2="10"/>
              </svg>
            </button>
          </div>

          {/* Image area */}
          <div
            style={{
              flex: 1,
              position: 'relative',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden',
              minHeight: 0,
              paddingTop: '60px', // leave some space on top
              paddingBottom: '20px', // leave some space above the bottom bar
            }}
          >
            {/* Static Prev arrow in left corner */}
            {zoomScale === 1 && activePhotoIndex > 0 && (
              <button
                onClick={e => { e.stopPropagation(); handlePrevPhoto() }}
                onPointerDown={e => e.stopPropagation()}
                onPointerUp={e => e.stopPropagation()}
                aria-label="Previous"
                style={{
                  position: 'absolute',
                  left: '1.5rem',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  zIndex: 100,
                  width: '44px',
                  height: '44px',
                  borderRadius: '50%',
                  background: 'rgba(15, 15, 15, 0.45)',
                  backdropFilter: 'blur(8px)',
                  WebkitBackdropFilter: 'blur(8px)',
                  border: '1px solid rgba(255, 255, 255, 0.15)',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#ffffff',
                  transition: 'background 0.2s, transform 0.2s',
                  flexShrink: 0,
                }}
                onMouseOver={e => {
                  e.currentTarget.style.background = 'rgba(15, 15, 15, 0.65)';
                  e.currentTarget.style.transform = 'translateY(-50%) scale(1.05)';
                }}
                onMouseOut={e => {
                  e.currentTarget.style.background = 'rgba(15, 15, 15, 0.45)';
                  e.currentTarget.style.transform = 'translateY(-50%) scale(1)';
                }}
              >
                <svg width="9" height="15" viewBox="0 0 9 15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="8,1 1,7.5 8,14"/>
                </svg>
              </button>
            )}

            {/* Image + heart pop wrapper */}
            <div
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerCancel}
              style={{
                position: 'relative',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                transform: `translate(${zoomPosition.x}px, ${zoomPosition.y}px) scale(${zoomScale})`,
                transformOrigin: 'center center',
                transition: zoomScale === 1 ? 'transform 0.15s ease-out' : 'none',
                touchAction: 'none',
                userSelect: 'none',
                WebkitTouchCallout: 'none',
              }}
              onClick={e => e.stopPropagation()}
            >
              {/* ── Video or Image ── */}
              {isVideoItem(activePhotosList[activePhotoIndex]) ? (
                /* Native video player — no zoom/swipe overlay so browser controls work */
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <video
                    ref={(el) => {
                      lightboxVideoRef.current = el
                      if (el) {
                        const p = el.play()
                        if (p !== undefined) {
                          p.catch(() => {
                            el.muted = true
                            el.play().catch(() => {})
                          })
                        }
                      }
                    }}
                    key={activePhotosList[activePhotoIndex].r2Url}
                    src={activePhotosList[activePhotoIndex].r2Url}
                    poster={getThumbnailUrl(activePhotosList[activePhotoIndex], 1200)}
                    controls
                    autoPlay
                    playsInline
                    preload="auto"
                    onLoadedMetadata={(e) => {
                      const v = e.currentTarget
                      const p = v.play()
                      if (p !== undefined) {
                        p.catch(() => {
                          v.muted = true
                          v.play().catch(() => {})
                        })
                      }
                    }}
                    onCanPlay={(e) => {
                      const v = e.currentTarget
                      if (v.paused) {
                        const p = v.play()
                        if (p !== undefined) {
                          p.catch(() => {
                            v.muted = true
                            v.play().catch(() => {})
                          })
                        }
                      }
                    }}
                    onPlay={(e) => {
                      const v = e.currentTarget
                      const activePhoto = activePhotosList?.[activePhotoIndex]
                      if (activePhoto && !trackedVideoMilestonesRef.current.has('START')) {
                        trackedVideoMilestonesRef.current.add('START')
                        sendVideoAnalytics('START', v.currentTime || 0, v.duration || 0, activePhoto)
                      }
                    }}
                    onTimeUpdate={(e) => {
                      const v = e.currentTarget
                      const activePhoto = activePhotosList?.[activePhotoIndex]
                      const cur = v.currentTime || 0
                      const dur = v.duration || 0
                      if (activePhoto && dur > 0 && cur > 0) {
                        const ratio = cur / dur
                        if (ratio >= 0.25 && !trackedVideoMilestonesRef.current.has('25')) {
                          trackedVideoMilestonesRef.current.add('25')
                          sendVideoAnalytics('MILESTONE_25', cur, dur, activePhoto)
                        }
                        if (ratio >= 0.50 && !trackedVideoMilestonesRef.current.has('50')) {
                          trackedVideoMilestonesRef.current.add('50')
                          sendVideoAnalytics('MILESTONE_50', cur, dur, activePhoto)
                        }
                        if (ratio >= 0.75 && !trackedVideoMilestonesRef.current.has('75')) {
                          trackedVideoMilestonesRef.current.add('75')
                          sendVideoAnalytics('MILESTONE_75', cur, dur, activePhoto)
                        }
                      }
                    }}
                    onEnded={(e) => {
                      const v = e.currentTarget
                      const activePhoto = activePhotosList?.[activePhotoIndex]
                      if (activePhoto && !trackedVideoMilestonesRef.current.has('COMPLETE')) {
                        trackedVideoMilestonesRef.current.add('COMPLETE')
                        sendVideoAnalytics('COMPLETE', v.duration || 0, v.duration || 0, activePhoto)
                      }
                    }}
                    onClick={e => e.stopPropagation()}
                    onContextMenu={e => e.preventDefault()}
                    style={{
                      maxWidth: '96vw',
                      maxHeight: 'calc(100vh - 148px)',
                      borderRadius: '3px',
                      display: 'block',
                      background: '#000',
                      outline: 'none',
                    }}
                  />
                </div>
              ) : (
                <>
                  {/* Blurred thumbnail placeholder visible while high-res loads */}
                  {!highResLoaded && (
                    <img
                      key={`placeholder-${activePhotosList[activePhotoIndex].id || activePhotosList[activePhotoIndex].r2Url}`}
                      src={getThumbnailUrl(activePhotosList[activePhotoIndex], 600)}
                      alt=""
                      onError={(e) => handleImageError(e, activePhotosList[activePhotoIndex])}
                      onDragStart={(e) => e.preventDefault()}
                      className="pointer-events-none select-none"
                      style={{
                        position: 'absolute',
                        inset: 0,
                        width: '100%',
                        height: '100%',
                        objectFit: 'contain',
                        borderRadius: '3px',
                        filter: 'blur(10px)',
                        transform: 'scale(1.02)',
                        imageOrientation: 'from-image',
                      }}
                    />
                  )}

                  <div style={{ position: 'relative', display: 'block', userSelect: 'none', WebkitTouchCallout: 'none' }}>
                    {/* Transparent overlay capturing all pointer events to prevent right click & touch hold menus */}
                    <div
                      onDoubleClick={() => {
                        const now = Date.now();
                        if (now - lastTouchDoubleTapRef.current < 500) {
                          return;
                        }
                        if (!gesturePreventLikeRef.current) {
                          handleLightboxDoubleTap(activePhotosList[activePhotoIndex].id, activePhotosList[activePhotoIndex].isLiked)
                        }
                      }}
                      onTouchEnd={e => {
                        if (gesturePreventLikeRef.current) {
                          return;
                        }
                        const now = Date.now();
                        if (now - lastTapRef.current < 300) {
                          lastTouchDoubleTapRef.current = now;
                          handleLightboxDoubleTap(activePhotosList[activePhotoIndex].id, activePhotosList[activePhotoIndex].isLiked);
                        }
                        lastTapRef.current = now;
                      }}
                      onContextMenu={(e) => e.preventDefault()}
                      style={{
                        position: 'absolute',
                        inset: 0,
                        zIndex: 10,
                        cursor: 'pointer',
                        userSelect: 'none',
                        WebkitTouchCallout: 'none'
                      }}
                    />
                    <img
                      ref={(el) => {
                        if (el && el.complete && el.naturalWidth > 0 && !highResLoaded) {
                          setHighResLoaded(true)
                        }
                      }}
                      key={`main-${activePhotosList[activePhotoIndex].id || activePhotosList[activePhotoIndex].r2Url}`}
                      src={activePhotosList[activePhotoIndex].r2Url}
                      alt=""
                      onLoad={() => setHighResLoaded(true)}
                      onDragStart={(e) => e.preventDefault()}
                      onContextMenu={(e) => e.preventDefault()}
                      className="pointer-events-none select-none lightbox-main-img"
                      style={{
                        maxWidth: '96vw',
                        maxHeight: 'calc(100vh - 148px)',
                        objectFit: 'contain',
                        userSelect: 'none',
                        borderRadius: '3px',
                        display: 'block',
                        opacity: highResLoaded ? 1 : 0,
                        transition: 'opacity 0.35s ease',
                        position: 'relative',
                        zIndex: 2,
                        imageOrientation: 'from-image',
                        WebkitTouchCallout: 'none',
                      }}
                    />
                  </div>
                </>
              )}

              {showHeartPop && (
                <div
                  className="animate-heart-pop"
                  style={{
                    position: 'absolute', top: '50%', left: '50%',
                    marginTop: '-40px', marginLeft: '-40px',
                    pointerEvents: 'none', color: 'white',
                    filter: 'drop-shadow(0 4px 12px rgba(0,0,0,0.35))',
                    zIndex: 350,
                  }}
                >
                  <svg className="w-20 h-20 fill-current text-white/95" viewBox="0 0 24 24">
                    <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
                  </svg>
                </div>
              )}
            </div>

            {/* Static Next arrow in right corner */}
            {zoomScale === 1 && (activePhotoIndex < activePhotosList.length - 1 || (viewMode === 'all' && hasMore) || (viewMode === 'matched' && hasMoreMatched)) && (
              <button
                onClick={e => { e.stopPropagation(); handleNextPhoto() }}
                onPointerDown={e => e.stopPropagation()}
                onPointerUp={e => e.stopPropagation()}
                aria-label="Next"
                style={{
                  position: 'absolute',
                  right: '1.5rem',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  zIndex: 100,
                  width: '44px',
                  height: '44px',
                  borderRadius: '50%',
                  background: 'rgba(15, 15, 15, 0.45)',
                  backdropFilter: 'blur(8px)',
                  WebkitBackdropFilter: 'blur(8px)',
                  border: '1px solid rgba(255, 255, 255, 0.15)',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#ffffff',
                  transition: 'background 0.2s, transform 0.2s',
                  flexShrink: 0,
                }}
                onMouseOver={e => {
                  e.currentTarget.style.background = 'rgba(15, 15, 15, 0.65)';
                  e.currentTarget.style.transform = 'translateY(-50%) scale(1.05)';
                }}
                onMouseOut={e => {
                  e.currentTarget.style.background = 'rgba(15, 15, 15, 0.45)';
                  e.currentTarget.style.transform = 'translateY(-50%) scale(1)';
                }}
              >
                <svg width="9" height="15" viewBox="0 0 9 15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="1,1 8,7.5 1,14"/>
                </svg>
              </button>
            )}
          </div>

          {/* Bottom action bar */}
          <div
            style={{
              flexShrink: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              height: '68px',
              background: 'rgba(255,255,255,0.03)',
              borderTop: '1px solid rgba(255,255,255,0.07)',
              overflowX: 'auto',
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Download */}
            {(event?.allowDownloads !== false || isUniversalAdmin) && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const currentPhoto = activePhotosList[activePhotoIndex];
                    if (currentPhoto) {
                      const photoUrl = currentPhoto.r2Url || currentPhoto.url || currentPhoto.file_url || '';
                      handleDownload(photoUrl, currentPhoto.filename);
                    }
                  }}
                  style={{
                    display: 'flex', alignItems: 'center', gap: '0.55rem',
                    padding: '0 1.5rem', height: '100%',
                    background: 'none', border: 'none', cursor: 'pointer',
                    color: 'rgba(255,255,255,0.45)',
                    fontFamily: "'Montserrat', system-ui, sans-serif",
                    fontSize: '0.5rem', letterSpacing: '0.22em', textTransform: 'uppercase', fontWeight: 600,
                    transition: 'color 0.2s',
                    whiteSpace: 'nowrap',
                  }}
                  onMouseOver={e => (e.currentTarget.style.color = 'rgba(255,255,255,0.9)')}
                  onMouseOut={e => (e.currentTarget.style.color = 'rgba(255,255,255,0.45)')}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM17 13l-5 5-5-5h3V9h4v4h3z"/>
                  </svg>
                  Download
                </button>
                <div style={{ width: '1px', height: '18px', background: 'rgba(255,255,255,0.1)', flexShrink: 0 }} />
              </>
            )}

            {/* Counter */}
            <span style={{
              padding: '0 1.5rem',
              color: 'rgba(255,255,255,0.2)',
              fontFamily: "'Montserrat', system-ui, sans-serif",
              fontSize: '0.5rem', letterSpacing: '0.28em', textTransform: 'uppercase', fontWeight: 500,
              whiteSpace: 'nowrap',
            }}>
              {activePhotoIndex + 1}&nbsp;/&nbsp;{totalPhotosForActiveView}
            </span>

            {/* Divider */}
            <div style={{ width: '1px', height: '18px', background: 'rgba(255,255,255,0.1)', flexShrink: 0 }} />

            {/* Like */}
            <button
              type="button"
              onClick={() => toggleLikeOnPhoto(activePhotosList[activePhotoIndex].id)}
              style={{
                display: 'flex', alignItems: 'center', gap: '0.55rem',
                padding: '0 1.5rem', height: '100%',
                background: 'none', border: 'none', cursor: 'pointer',
                color: activePhotosList[activePhotoIndex].isLiked ? '#ff6b81' : 'rgba(255,255,255,0.45)',
                fontFamily: "'Montserrat', system-ui, sans-serif",
                fontSize: '0.5rem', letterSpacing: '0.22em', textTransform: 'uppercase', fontWeight: 600,
                transition: 'color 0.2s',
                whiteSpace: 'nowrap',
              }}
              onMouseOver={e => { if (!activePhotosList[activePhotoIndex].isLiked) e.currentTarget.style.color = 'rgba(255,255,255,0.9)' }}
              onMouseOut={e => { if (!activePhotosList[activePhotoIndex].isLiked) e.currentTarget.style.color = 'rgba(255,255,255,0.45)' }}
            >
              <svg
                width="13" height="13"
                viewBox="0 0 24 24"
                fill={activePhotosList[activePhotoIndex].isLiked ? 'currentColor' : 'none'}
                stroke="currentColor"
                strokeWidth={activePhotosList[activePhotoIndex].isLiked ? '0' : '1.8'}
                aria-hidden="true"
              >
                <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
              </svg>
              {activePhotosList[activePhotoIndex].isLiked ? 'Liked' : 'Like'}
              {(activePhotosList[activePhotoIndex].likeCount ?? 0) > 0 && (
                <span style={{ opacity: 0.6 }}>({activePhotosList[activePhotoIndex].likeCount})</span>
              )}
            </button>

            {/* Lock / Unlock & Delete (Bride, Groom, Couple & Universal Admin only) */}
            {isBrideOrGroom && (() => {
              const currentPhoto = activePhotosList[activePhotoIndex]
              const isLocked = Boolean(currentPhoto?.isPrivate || currentPhoto?.isLocked)
              const isToggling = Boolean(togglingPrivacyIds[currentPhoto?.id])
              return (
                <>
                  <div style={{ width: '1px', height: '18px', background: 'rgba(255,255,255,0.1)', flexShrink: 0 }} />
                  <button
                    type="button"
                    disabled={isToggling}
                    aria-pressed={isLocked}
                    onClick={() => handleTogglePhotoPrivacy(currentPhoto)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: '0.55rem',
                      padding: '0 1.5rem', height: '100%',
                      background: 'none', border: 'none', cursor: isToggling ? 'wait' : 'pointer',
                      color: isLocked ? '#fbbf24' : 'rgba(255,255,255,0.45)',
                      fontFamily: "'Montserrat', system-ui, sans-serif",
                      fontSize: '0.5rem', letterSpacing: '0.22em', textTransform: 'uppercase', fontWeight: 600,
                      transition: 'color 0.2s',
                      whiteSpace: 'nowrap',
                      opacity: isToggling ? 0.55 : 1,
                    }}
                    onMouseOver={e => { if (!isLocked) e.currentTarget.style.color = 'rgba(255,255,255,0.9)' }}
                    onMouseOut={e => { if (!isLocked) e.currentTarget.style.color = 'rgba(255,255,255,0.45)' }}
                  >
                    {isLocked ? (
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                      </svg>
                    ) : (
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                        <path d="M7 11V7a5 5 0 0 1 9.9-1" />
                      </svg>
                    )}
                    {isLocked ? 'Unlock' : 'Lock'}
                  </button>

                  <div style={{ width: '1px', height: '18px', background: 'rgba(255,255,255,0.1)', flexShrink: 0 }} />
                  <button
                    type="button"
                    onClick={() => openDeleteConfirm(currentPhoto)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: '0.55rem',
                      padding: '0 1.5rem', height: '100%',
                      background: 'none', border: 'none', cursor: 'pointer',
                      color: 'rgba(255,255,255,0.45)',
                      fontFamily: "'Montserrat', system-ui, sans-serif",
                      fontSize: '0.5rem', letterSpacing: '0.22em', textTransform: 'uppercase', fontWeight: 600,
                      transition: 'color 0.2s',
                      whiteSpace: 'nowrap',
                    }}
                    onMouseOver={e => (e.currentTarget.style.color = '#fb7185')}
                    onMouseOut={e => (e.currentTarget.style.color = 'rgba(255,255,255,0.45)')}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <polyline points="3 6 5 6 21 6" />
                      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                      <path d="M10 11v6" />
                      <path d="M14 11v6" />
                    </svg>
                    Delete
                  </button>
                </>
              )
            })()}
          </div>
        </div>
      )}

      {/* ── My Profile Modal (Linen Aesthetic) ── */}
      {showProfileModal && guest && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(28, 26, 24, 0.4)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 350,
          padding: '1rem'
        }}>
          <div style={{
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
                fontFamily: 'Montserrat, sans-serif',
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
                  marginBottom: '1.5rem',
                  fontFamily: 'Montserrat, sans-serif'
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
                  {newSelfiePreview || selfiePreview ? (
                    <img 
                      src={newSelfiePreview || selfiePreview || ''} 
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
                    borderRadius: '2px',
                    fontFamily: 'Montserrat, sans-serif'
                  }}
                >
                  Change Selfie
                </button>
                <p style={{
                  fontSize: '0.625rem',
                  color: '#8c867e',
                  marginTop: '0.5rem',
                  textAlign: 'center',
                  fontFamily: 'Montserrat, sans-serif'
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
                  marginBottom: '0.5rem',
                  fontFamily: 'Montserrat, sans-serif'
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
                  {guest.email}
                </div>
              </div>

              <div style={{ marginBottom: '1.25rem' }}>
                <label 
                  htmlFor="gallery-profile-full-name"
                  style={{
                    display: 'block',
                    fontSize: '0.625rem',
                    fontWeight: 600,
                    letterSpacing: '0.12em',
                    textTransform: 'uppercase',
                    color: '#8c867e',
                    marginBottom: '0.5rem',
                    fontFamily: 'Montserrat, sans-serif'
                  }}
                >
                  Full Name
                </label>
                <input 
                  id="gallery-profile-full-name"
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
                  htmlFor="gallery-profile-phone-number"
                  style={{
                    display: 'block',
                    fontSize: '0.625rem',
                    fontWeight: 600,
                    letterSpacing: '0.12em',
                    textTransform: 'uppercase',
                    color: '#8c867e',
                    marginBottom: '0.5rem',
                    fontFamily: 'Montserrat, sans-serif'
                  }}
                >
                  Phone Number
                </label>
                <input 
                  id="gallery-profile-phone-number"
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
                    borderRadius: '2px',
                    fontFamily: 'Montserrat, sans-serif'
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
                    borderRadius: '2px',
                    fontFamily: 'Montserrat, sans-serif'
                  }}
                >
                  {updatingProfile ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Bulk Download PIN Modal (Linen Aesthetic) ── */}
      {showBulkDownloadModal && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(28, 26, 24, 0.4)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 350,
          padding: '1rem'
        }}>
          <div style={{
            background: '#ffffff',
            border: '1px solid #ddd8d0',
            borderRadius: '2px',
            width: '100%',
            maxWidth: '440px',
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
              padding: '1.25rem 1.5rem',
              borderBottom: '1px solid #f5f2eb',
              background: '#faf9f6'
            }}>
              <h3 style={{
                fontFamily: 'Montserrat, sans-serif',
                fontSize: '0.75rem',
                fontWeight: 600,
                letterSpacing: '0.15em',
                textTransform: 'uppercase',
                color: '#1c1a18',
                margin: 0
              }}>
                Download All Photos
              </h3>
              <button 
                onClick={() => {
                  setShowBulkDownloadModal(false)
                  setBulkDownloadPinInput('')
                  setBulkDownloadError('')
                }}
                style={{
                  background: 'none',
                  border: 'none',
                  fontSize: '1rem',
                  cursor: 'pointer',
                  color: '#8c867e',
                  lineHeight: 1
                }}
              >
                ✕
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleBulkDownloadSubmit} style={{ padding: '1.5rem' }}>
              <p style={{
                fontFamily: 'Montserrat, sans-serif',
                fontSize: '0.75rem',
                color: '#8c867e',
                lineHeight: 1.5,
                marginBottom: '1.5rem'
              }}>
                Enter the download PIN shared by the event admin to download all high-resolution photos of this event as a ZIP file.
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', marginBottom: '1.5rem' }}>
                <label 
                  htmlFor="bulk-download-pin"
                  style={{
                    fontSize: '0.625rem',
                    fontWeight: 600,
                    letterSpacing: '0.12em',
                    textTransform: 'uppercase',
                    color: '#8c867e',
                    marginBottom: '0.5rem',
                    fontFamily: 'Montserrat, sans-serif'
                  }}
                >
                  Enter Download PIN
                </label>
                <input 
                  id="bulk-download-pin"
                  name="bulkPin"
                  autoComplete="current-password"
                  type="password"
                  value={bulkDownloadPinInput}
                  onChange={(e) => {
                    setBulkDownloadPinInput(e.target.value)
                    if (bulkDownloadError) setBulkDownloadError('')
                  }}
                  placeholder="Enter PIN"
                  required
                  style={{
                    width: '100%',
                    padding: '0.75rem 1rem',
                    border: bulkDownloadError ? '1px solid #ff4d4d' : '1px solid #ddd8d0',
                    borderRadius: '2px',
                    fontSize: '0.8125rem',
                    fontFamily: 'Montserrat, sans-serif',
                    color: '#1c1a18',
                    background: '#ffffff',
                    outline: 'none'
                  }}
                />
                {bulkDownloadError && (
                  <div style={{
                    fontFamily: 'Montserrat, sans-serif',
                    fontSize: '0.7rem',
                    color: '#ff4d4d',
                    marginTop: '0.5rem',
                    textAlign: 'left'
                  }}>
                    {bulkDownloadError}
                  </div>
                )}
              </div>

              {/* Actions */}
              <div style={{ display: 'flex', gap: '1rem' }}>
                <button
                  type="button"
                  onClick={() => {
                    setShowBulkDownloadModal(false)
                    setBulkDownloadPinInput('')
                    setBulkDownloadError('')
                  }}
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
                    borderRadius: '2px',
                    fontFamily: 'Montserrat, sans-serif'
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={downloadingZip}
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
                    borderRadius: '2px',
                    fontFamily: 'Montserrat, sans-serif'
                  }}
                >
                  {downloadingZip ? 'Verifying...' : 'Download ZIP'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}


      {/* Native Top-Layer Delete Photo Confirmation Dialog */}
      <dialog
        ref={deleteDialogRef}
        aria-labelledby="delete-photo-title"
        {...({ closedby: deletingPhoto ? 'none' : 'any' } as any)}
        onCancel={(e) => {
          if (deletingPhoto) {
            e.preventDefault()
          }
        }}
        onClose={() => {
          if (deleteDialogRef.current) {
            deleteDialogRef.current.returnValue = ''
          }
          if (!deletingPhoto) {
            setPhotoToDelete(null)
            setDeletePhotoError('')
          }
        }}
        className="mv-confirm-dialog"
        style={{
          margin: 'auto',
          padding: 0,
          border: '1px solid #ddd8d0',
          borderRadius: '2px',
          background: '#ffffff',
          color: '#1c1a18',
          width: 'min(92vw, 420px)',
          boxShadow: '0 20px 50px rgba(0, 0, 0, 0.2)',
        }}
      >
        <div style={{ padding: '1.75rem 1.75rem 1.5rem' }}>
          <h1
            id="delete-photo-title"
            style={{
              fontFamily: 'Montserrat, sans-serif',
              fontSize: '0.875rem',
              fontWeight: 600,
              letterSpacing: '0.12em',
              textTransform: 'uppercase',
              margin: '0 0 0.75rem 0',
              color: '#1c1a18',
            }}
          >
            Delete Photo?
          </h1>
          <p
            style={{
              fontFamily: 'Montserrat, sans-serif',
              fontSize: '0.75rem',
              color: '#6b655e',
              lineHeight: 1.6,
              margin: '0 0 1.25rem 0',
            }}
          >
            This permanently removes the photo from the gallery for everyone. This action cannot be undone.
          </p>
          {deletePhotoError && (
            <p
              role="alert"
              style={{
                fontFamily: 'Montserrat, sans-serif',
                fontSize: '0.75rem',
                color: '#dc2626',
                margin: '0 0 1rem 0',
              }}
            >
              {deletePhotoError}
            </p>
          )}
          <div style={{ display: 'flex', gap: '0.75rem' }}>
            <button
              type="button"
              autoFocus
              disabled={deletingPhoto}
              onClick={() => setPhotoToDelete(null)}
              style={{
                flex: 1,
                background: 'none',
                border: '1px solid #ddd8d0',
                color: '#1c1a18',
                padding: '0.8rem 1rem',
                fontSize: '0.6875rem',
                fontWeight: 500,
                letterSpacing: '0.1em',
                textTransform: 'uppercase',
                cursor: 'pointer',
                borderRadius: '2px',
                fontFamily: 'Montserrat, sans-serif',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={deletingPhoto}
              onClick={handleConfirmDeletePhoto}
              style={{
                flex: 1,
                background: '#dc2626',
                border: '1px solid #dc2626',
                color: '#ffffff',
                padding: '0.8rem 1rem',
                fontSize: '0.6875rem',
                fontWeight: 600,
                letterSpacing: '0.1em',
                textTransform: 'uppercase',
                cursor: deletingPhoto ? 'wait' : 'pointer',
                borderRadius: '2px',
                fontFamily: 'Montserrat, sans-serif',
                opacity: deletingPhoto ? 0.7 : 1,
              }}
            >
              {deletingPhoto ? 'Deleting...' : 'Delete'}
            </button>
          </div>
        </div>
      </dialog>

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
        onContinue={() => {
          setShowCameraCaptureModal(false)
          setValidationStatus('idle')
          setSelfieError('')
        }}
        onRetake={() => {
          setValidationStatus('idle')
          setSelfieError('')
        }}
      />



      <style jsx global>{`
        dialog.mv-confirm-dialog:modal {
          overscroll-behavior: contain;
        }
        dialog.mv-confirm-dialog::backdrop {
          background: rgba(28, 26, 24, 0.55);
          backdrop-filter: blur(4px);
          overflow: hidden;
          overscroll-behavior: contain;
        }
        @keyframes scan {
          0% { top: 0%; opacity: 0.8; }
          50% { top: 100%; opacity: 0.8; }
          100% { top: 0%; opacity: 0.8; }
        }
        .cover-cta:hover {
          background: #fff !important;
          border-color: #fff !important;
          color: #000 !important;
        }
        .scroll-chevron {
          animation: bounce 2.2s ease-in-out infinite;
        }
        @keyframes bounce {
          0%, 100% { transform: translateX(-50%) translateY(0); }
          50% { transform: translateX(-50%) translateY(5px); }
        }
        @keyframes shake {
          0%, 100% { transform: translateX(0); }
          20%, 60% { transform: translateX(-6px); }
          40%, 80% { transform: translateX(6px); }
        }
        @media (max-width: 640px) {
          .story-masonry { gap: 6px !important; padding: 8px 12px 24px !important; }
          .story-masonry > div { gap: 6px !important; }
        }
        @media (max-width: 900px) {
          .footer-grid { grid-template-columns: 1fr 1fr !important; }
        }
        @media (max-width: 500px) {
          .footer-grid { grid-template-columns: 1fr !important; }
        }
      `}</style>
    </div>
  )
}
