import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const drive = vi.fn()
vi.mock('driver.js', () => ({ driver: vi.fn(() => ({ drive })) }))
vi.mock('driver.js/dist/driver.css', () => ({}))
vi.mock('@/hooks/useAuth', () => ({ useUser: () => ({ user: { id: 'u1' } }) }))

import { useFeatureTour } from '../useFeatureTour'

const STEPS = [{ element: '#x', popover: { title: 'T' } }]

beforeEach(() => {
  vi.useFakeTimers()
  drive.mockClear()
  window.localStorage.clear()
})
afterEach(() => vi.useRealTimers())

describe('useFeatureTour auto-start', () => {
  it('starts once for a first-time visitor after the page settles', () => {
    renderHook(() => useFeatureTour('t', STEPS, { auto: true }))
    act(() => vi.advanceTimersByTime(600))
    expect(drive).toHaveBeenCalledTimes(1)
  })

  it('waits while auto is off (e.g. a dialog opened first), then starts once it is back on', () => {
    const { rerender } = renderHook(({ auto }) => useFeatureTour('t', STEPS, { auto }), {
      initialProps: { auto: true },
    })
    act(() => vi.advanceTimersByTime(200))
    rerender({ auto: false }) // dialog opened before the tour fired
    act(() => vi.advanceTimersByTime(1000))
    expect(drive).not.toHaveBeenCalled()

    rerender({ auto: true }) // dialog closed
    act(() => vi.advanceTimersByTime(600))
    expect(drive).toHaveBeenCalledTimes(1)
  })

  it('never auto-starts a tour the user has already seen', () => {
    window.localStorage.setItem('loomlance.tour.t.u1', 'seen')
    renderHook(() => useFeatureTour('t', STEPS, { auto: true }))
    act(() => vi.advanceTimersByTime(600))
    expect(drive).not.toHaveBeenCalled()
  })
})
