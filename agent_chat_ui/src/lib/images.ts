// Pasted/attached images are downscaled and re-encoded in the browser before upload. Phone
// screenshots are often 3-6 MB; Vercel rejects request bodies over 4.5 MB, and Claude resizes
// anything with a long edge above ~1568px anyway, so sending more pixels only costs time.
export const MAX_IMAGES = 4
const MAX_EDGE = 1568
const JPEG_QUALITY = 0.85
// Leave headroom under Vercel's 4.5 MB body limit for the prompt and JSON overhead.
export const MAX_TOTAL_BASE64_CHARS = 4_000_000

export interface ImageAttachment {
  id: string
  /** data: URL, used for the thumbnail preview */
  previewUrl: string
  mediaType: 'image/jpeg' | 'image/png'
  /** base64 payload without the data: prefix */
  data: string
}

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Could not read that image.'))
    }
    img.src = url
  })
}

/** Resizes to at most MAX_EDGE on the long side and encodes. PNG stays PNG (sharp text in chart
 *  screenshots) unless JPEG is much smaller; everything else becomes JPEG. */
export async function prepareImage(file: Blob): Promise<ImageAttachment> {
  const img = await loadImage(file)
  const scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight))
  const w = Math.max(1, Math.round(img.naturalWidth * scale))
  const h = Math.max(1, Math.round(img.naturalHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not process that image.')

  let dataUrl: string | null = null
  if (file.type === 'image/png') {
    ctx.drawImage(img, 0, 0, w, h)
    const png = canvas.toDataURL('image/png')
    // Keep the PNG only when it is reasonably small; large photos-as-PNG go to JPEG.
    if (png.length < 1_200_000) dataUrl = png
  }
  if (!dataUrl) {
    // JPEG has no alpha: paint a white backdrop so transparent areas don't turn black.
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)
    dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY)
  }

  const mediaType = dataUrl.startsWith('data:image/png') ? 'image/png' : 'image/jpeg'
  return {
    id: crypto.randomUUID(),
    previewUrl: dataUrl,
    mediaType,
    data: dataUrl.slice(dataUrl.indexOf(',') + 1),
  }
}
