// Reusable first-visit guided tour, built on Driver.js per the project's guided-tours
// convention: Skip-able (X / Escape / overlay click all dismiss), revisitable on demand, and
// persisted per-user so a dismissal on one browser doesn't force a replay on another.
import { useCallback, useEffect, useRef } from 'react'
import { driver } from 'driver.js'
import 'driver.js/dist/driver.css'
import { useUser } from '@/hooks/useAuth'

function storageKey(tourId, userId) {
  return `loomlance.tour.${tourId}.${userId ?? 'anon'}`
}

function readSeen(tourId, userId) {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(storageKey(tourId, userId)) != null
  } catch {
    return false // private mode — treat as unseen; harmless if it replays
  }
}

function writeSeen(tourId, userId, outcome) {
  try {
    window.localStorage.setItem(storageKey(tourId, userId), outcome)
  } catch {
    /* private mode — no persistence, tour may replay next visit */
  }
}

/**
 * @param {string} tourId stable id, unique per tour (e.g. 'api-tokens')
 * @param {Array} steps Driver.js DriveStep[]
 * @param {{ auto?: boolean }} opts auto=true launches once for a first-time (per-user) visitor;
 *   pass false while something (a dialog) must not be covered — the start waits for true again
 */
export function useFeatureTour(tourId, steps, { auto = true } = {}) {
  const { user } = useUser()
  const autoStartedRef = useRef(false)

  const start = useCallback(() => {
    if (!steps?.length) return
    const d = driver({
      showProgress: true,
      allowClose: true,
      overlayOpacity: 0.55,
      smoothScroll: true,
      skipMissingElement: true,
      popoverClass: 'll-tour-popover',
      nextBtnText: 'Next',
      prevBtnText: 'Back',
      doneBtnText: 'Got it',
      steps,
      onDestroyed: () => writeSeen(tourId, user?.id, 'seen'),
    })
    d.drive()
  }, [steps, tourId, user?.id])

  const hasSeen = useCallback(() => readSeen(tourId, user?.id), [tourId, user?.id])

  useEffect(() => {
    if (!auto || !user || autoStartedRef.current || readSeen(tourId, user.id)) return
    // Let the tab's own content settle (data load, layout) before targeting elements by selector.
    // Mark it started only when it actually starts: if `auto` turns off first (e.g. the user opened
    // a dialog), the pending start is cancelled and retried once `auto` is back on.
    const t = setTimeout(() => {
      autoStartedRef.current = true
      start()
    }, 500)
    return () => clearTimeout(t)
  }, [auto, user, tourId, start])

  return { start, hasSeen }
}
