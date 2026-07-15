import { describe, it, expect } from 'vitest'
import { FEATURES as EDGE } from '../tier.ts'
import { FEATURES as SRC } from '../../../../src/lib/tier.js'

describe('edge FEATURES mirrors src FEATURES', () => {
  it('has identical keys and values', () => {
    expect({ ...EDGE }).toEqual({ ...SRC })
  })
})
