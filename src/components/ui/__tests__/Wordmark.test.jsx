import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Wordmark } from '../Wordmark'

describe('Wordmark', () => {
  it('sets the name as loomlance.com does: "Loom" in ink, "Lance" in violet', () => {
    render(<Wordmark />)
    expect(screen.getByText('Loom')).toHaveClass('text-fg')
    expect(screen.getByText('Lance')).toHaveClass('text-primary')
  })

  it('reads as one word and keeps its normal width inside a widened heading', () => {
    const { container } = render(<h1><Wordmark className="text-3xl" /></h1>)
    const mark = container.querySelector('h1 > span')
    expect(mark).toHaveTextContent(/^LoomLance$/)
    expect(mark).toHaveClass('font-bold', 'tracking-tight', '[font-stretch:100%]', 'text-3xl')
  })
})
