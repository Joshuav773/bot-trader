import { useState, useRef, useEffect } from 'react'
import { prepareImage, MAX_IMAGES, MAX_TOTAL_BASE64_CHARS, type ImageAttachment } from '../lib/images'

interface Props {
  onSend: (text: string, images: ImageAttachment[]) => void
  disabled: boolean
}

export default function ChatInput({ onSend, disabled }: Props) {
  const [value, setValue] = useState('')
  const [focused, setFocused] = useState(false)
  const [images, setImages] = useState<ImageAttachment[]>([])
  const [processing, setProcessing] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!disabled) ref.current?.focus()
  }, [disabled])

  async function addFiles(files: File[]) {
    const imageFiles = files.filter((f) => f.type.startsWith('image/'))
    if (!imageFiles.length) return
    setNotice(null)
    const room = MAX_IMAGES - images.length - processing
    if (room <= 0) {
      setNotice(`Up to ${MAX_IMAGES} images per message.`)
      return
    }
    const accepted = imageFiles.slice(0, room)
    if (imageFiles.length > room) setNotice(`Up to ${MAX_IMAGES} images per message; extra images were skipped.`)
    setProcessing((n) => n + accepted.length)
    for (const file of accepted) {
      try {
        const img = await prepareImage(file)
        setImages((prev) => {
          const total = prev.reduce((sum, i) => sum + i.data.length, 0) + img.data.length
          if (total > MAX_TOTAL_BASE64_CHARS) {
            setNotice('These images are too large to send together. Remove one and try again.')
            return prev
          }
          return [...prev, img]
        })
      } catch (err) {
        setNotice(err instanceof Error ? err.message : 'Could not read that image.')
      } finally {
        setProcessing((n) => n - 1)
      }
    }
  }

  function handlePaste(e: React.ClipboardEvent) {
    const files = Array.from(e.clipboardData.items)
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((f): f is File => !!f)
    if (!files.length) return // plain text paste: let the textarea handle it
    // Copying from some apps puts both an image and its text on the clipboard; keep the text.
    if (!e.clipboardData.getData('text/plain')) e.preventDefault()
    void addFiles(files)
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      submit()
    }
  }

  function submit() {
    const trimmed = value.trim()
    if ((!trimmed && !images.length) || disabled || processing > 0) return
    onSend(trimmed, images)
    setValue('')
    setImages([])
    setNotice(null)
    if (ref.current) ref.current.style.height = 'auto'
  }

  function autoResize() {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 160) + 'px'
  }

  const canSend = (!!value.trim() || images.length > 0) && !disabled && processing === 0

  return (
    <div>
      {notice && <div className="text-[12px] text-amber-300/90 mb-1.5 px-1">{notice}</div>}
      <div
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types).includes('Files')) {
            e.preventDefault()
            setDragging(true)
          }
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return
          e.preventDefault()
          setDragging(false)
          void addFiles(Array.from(e.dataTransfer.files))
        }}
        className={`
          relative flex flex-col
          bg-surface rounded-2xl border transition-all duration-200
          ${focused || dragging ? 'border-white/20 shadow-[0_0_0_1px_rgba(255,255,255,0.08),0_2px_12px_rgba(0,0,0,0.4)]' : 'border-border'}
          ${disabled ? 'opacity-60' : ''}
        `}
      >
        {(images.length > 0 || processing > 0) && (
          <div className="flex flex-wrap gap-2 px-3 pt-3">
            {images.map((img) => (
              <div key={img.id} className="relative">
                <img src={img.previewUrl} alt="Attached" className="h-16 w-16 object-cover rounded-lg border border-white/10" />
                <button
                  onClick={() => setImages((prev) => prev.filter((i) => i.id !== img.id))}
                  aria-label="Remove image"
                  className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-black/80 border border-white/20 text-white text-[11px] leading-none flex items-center justify-center cursor-pointer"
                >
                  ×
                </button>
              </div>
            ))}
            {Array.from({ length: processing }).map((_, i) => (
              <div key={`p${i}`} className="h-16 w-16 rounded-lg border border-white/10 bg-white/[0.04] animate-pulse" />
            ))}
          </div>
        )}
        <div className="flex items-end gap-0">
          <div className="pl-2 pb-2 pt-1 flex-shrink-0">
            <button
              onClick={() => fileRef.current?.click()}
              disabled={disabled}
              aria-label="Attach image"
              title="Attach image (you can also paste or drop one)"
              className="w-8 h-8 flex items-center justify-center rounded-full text-text-muted hover:text-text hover:bg-white/[0.06] transition-colors cursor-pointer disabled:cursor-default"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <rect x="2" y="3" width="12" height="10" rx="2" stroke="currentColor" strokeWidth="1.5" />
                <circle cx="6" cy="7" r="1.25" fill="currentColor" />
                <path d="M3 12l3.5-3.5L9 11l2-2 3 3" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
              </svg>
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                void addFiles(Array.from(e.target.files ?? []))
                e.target.value = ''
              }}
            />
          </div>
          <textarea
            ref={ref}
            value={value}
            onChange={(e) => {
              setValue(e.target.value)
              autoResize()
            }}
            onPaste={handlePaste}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={handleKeyDown}
            disabled={disabled}
            rows={1}
            placeholder="Message... (paste an image to attach it)"
            className="
              flex-1 resize-none bg-transparent
              pl-2 pr-2 py-3 text-[16px] md:text-[14px] text-text placeholder:text-text-muted
              focus:outline-none
              disabled:cursor-default font-[inherit]
              leading-[1.5]
            "
          />
          <div className="pr-2 pb-2 pt-1 flex-shrink-0">
            <button
              onClick={submit}
              disabled={!canSend}
              aria-label="Send"
              className={`
                w-8 h-8 flex items-center justify-center rounded-full
                transition-all duration-200 cursor-pointer
                ${canSend
                  ? 'bg-white text-black hover:bg-white/90 scale-100'
                  : 'bg-white/10 text-text-muted scale-95 cursor-default'
                }
              `}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                <path d="M8 13V3M8 3L4 7M8 3L12 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
