export type MobilePlatform = 'ios' | 'android' | 'other';

export interface MobileDeviceInfo {
  isMobile: boolean;
  platform: MobilePlatform;
}

export const APP_STORE_URL = 'https://apps.apple.com/app/id6796633077';
export const ANDROID_PACKAGE = 'com.mistyvisuals.mycircle';

/**
 * Detects mobile devices even when the browser's "Desktop site" mode is enabled
 * (e.g. Android Chrome sending a Linux x86_64 UA or iPadOS/iOS sending a Macintosh UA).
 */
export function detectMobileDevice(): MobileDeviceInfo {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { isMobile: false, platform: 'other' };
  }

  const ua = navigator.userAgent || navigator.vendor || (window as any).opera || '';
  if ((window as any).MSStream) {
    return { isMobile: false, platform: 'other' };
  }

  const maxTouchPoints = navigator.maxTouchPoints || 0;
  const isTouchMac = /Macintosh/i.test(ua) && maxTouchPoints > 1;
  if (/iPad|iPhone|iPod/i.test(ua) || isTouchMac) {
    return { isMobile: true, platform: 'ios' };
  }

  if (/Android/i.test(ua)) {
    return { isMobile: true, platform: 'android' };
  }

  const uaData = (navigator as any).userAgentData;
  if (uaData?.platform === 'Android' || uaData?.mobile === true) {
    return { isMobile: true, platform: 'android' };
  }

  const hasCoarsePointer =
    typeof window.matchMedia === 'function' &&
    (window.matchMedia('(pointer: coarse)').matches ||
      window.matchMedia('(any-pointer: coarse)').matches);
  const noHover =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(hover: none)').matches;

  // Android Chrome "Desktop site" sends X11; Linux x86_64 while keeping touch + coarse pointer
  const isAndroidDesktopSite =
    /Linux/i.test(ua) &&
    !/CrOS/i.test(ua) &&
    maxTouchPoints > 0 &&
    (hasCoarsePointer || noHover);

  const isTouchOnlyHandheld =
    !/Windows NT|Macintosh|CrOS/i.test(ua) &&
    maxTouchPoints > 0 &&
    hasCoarsePointer &&
    noHover;

  if (isAndroidDesktopSite || isTouchOnlyHandheld) {
    return { isMobile: true, platform: 'android' };
  }

  return { isMobile: false, platform: 'other' };
}

export function buildStoreLinks(slug?: string, code?: string | null) {
  const cleanSlug = slug?.trim();
  const cleanCode = code?.trim();
  const playStoreReferrer = cleanSlug
    ? `slug%3D${encodeURIComponent(cleanSlug)}${cleanCode ? `%26code%3D${encodeURIComponent(cleanCode)}` : ''}`
    : '';

  const playStoreUrl = playStoreReferrer
    ? `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}&referrer=${playStoreReferrer}`
    : `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}`;

  const androidIntentUrl = cleanSlug
    ? `intent://${cleanSlug}${cleanCode ? `?code=${encodeURIComponent(cleanCode)}` : ''}#Intent;scheme=mycircle;package=${ANDROID_PACKAGE};S.market_referrer=${playStoreReferrer};end;`
    : playStoreUrl;

  return {
    appStoreUrl: APP_STORE_URL,
    playStoreUrl,
    androidIntentUrl,
  };
}

export function recordDeferredInvite(apiUrl: string, slug: string, code?: string | null) {
  try {
    fetch(`${apiUrl}/api/gallery/public/record-invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug, code: code || undefined }),
      keepalive: true,
    }).catch(() => {});
  } catch (_) {}
}
