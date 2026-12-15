import type Anthropic from '@anthropic-ai/sdk'

// Images pasted or attached in the chat box. The browser downscales and re-encodes them before
// sending (see src/lib/images.ts), so these limits are a server-side backstop, not the normal
// path: they keep a hand-built request from sending something the API would reject or that
// would blow up the stored session.
export const MAX_IMAGES_PER_MESSAGE = 4
// The Messages API rejects an image over 5 MB. Vercel also caps a request body at 4.5 MB, so in
// practice the whole message has to fit under that; this is the per-image ceiling.
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024

const ALLOWED_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const
type AllowedMediaType = (typeof ALLOWED_MEDIA_TYPES)[number]

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/

export type ParsedImages =
  | { ok: true; images: Anthropic.ImageBlockParam[] }
  | { ok: false; message: string }

/** Validates the `images` field of a chat request: an array of {media_type, data} with base64 data. */
export function parseImageAttachments(raw: unknown): ParsedImages {
  if (raw === undefined || raw === null) return { ok: true, images: [] }
  if (!Array.isArray(raw)) return { ok: false, message: 'images must be an array' }
  if (raw.length > MAX_IMAGES_PER_MESSAGE) {
    return { ok: false, message: `At most ${MAX_IMAGES_PER_MESSAGE} images per message.` }
  }
  const images: Anthropic.ImageBlockParam[] = []
  for (const [i, item] of raw.entries()) {
    const n = i + 1
    if (!item || typeof item !== 'object') return { ok: false, message: `Image ${n} is malformed.` }
    const { media_type, data } = item as { media_type?: unknown; data?: unknown }
    if (typeof media_type !== 'string' || !ALLOWED_MEDIA_TYPES.includes(media_type as AllowedMediaType)) {
      return { ok: false, message: `Image ${n}: only JPEG, PNG, GIF and WebP are supported.` }
    }
    if (typeof data !== 'string' || data.length === 0 || !BASE64_RE.test(data)) {
      return { ok: false, message: `Image ${n} is not valid base64 data.` }
    }
    const bytes = Math.floor((data.length * 3) / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
    if (bytes > MAX_IMAGE_BYTES) {
      return { ok: false, message: `Image ${n} is larger than 5 MB.` }
    }
    images.push({
      type: 'image',
      source: { type: 'base64', media_type: media_type as AllowedMediaType, data },
    })
  }
  return { ok: true, images }
}
