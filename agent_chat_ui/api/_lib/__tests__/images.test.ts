import { describe, it, expect } from 'vitest'
import { parseImageAttachments, MAX_IMAGES_PER_MESSAGE } from '../images.js'

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

describe('parseImageAttachments', () => {
  it('treats a missing field as no images', () => {
    expect(parseImageAttachments(undefined)).toEqual({ ok: true, images: [] })
  })

  it('turns valid attachments into image blocks', () => {
    const r = parseImageAttachments([{ media_type: 'image/png', data: PNG_1PX }])
    expect(r).toEqual({
      ok: true,
      images: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_1PX } }],
    })
  })

  it('rejects too many images', () => {
    const many = Array.from({ length: MAX_IMAGES_PER_MESSAGE + 1 }, () => ({ media_type: 'image/png', data: PNG_1PX }))
    expect(parseImageAttachments(many).ok).toBe(false)
  })

  it('rejects an unsupported media type', () => {
    const r = parseImageAttachments([{ media_type: 'image/svg+xml', data: PNG_1PX }])
    expect(r.ok).toBe(false)
  })

  it('rejects a data URL or other non-base64 data', () => {
    const r = parseImageAttachments([{ media_type: 'image/png', data: `data:image/png;base64,${PNG_1PX}` }])
    expect(r.ok).toBe(false)
  })

  it('rejects an image over 5 MB', () => {
    const big = 'A'.repeat(Math.ceil((5 * 1024 * 1024 + 10) / 3) * 4)
    const r = parseImageAttachments([{ media_type: 'image/jpeg', data: big }])
    expect(r).toEqual({ ok: false, message: 'Image 1 is larger than 5 MB.' })
  })

  it('rejects a non-array', () => {
    expect(parseImageAttachments('nope').ok).toBe(false)
  })
})
