import { Flower2, Maximize2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

export default function RecipeThumbnail({
  imageUrl,
  name,
  caption,
  className = 'size-14',
  expandable = false,
}: {
  imageUrl?: string | null
  name: string
  caption?: string
  className?: string
  expandable?: boolean
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const [isExpanded, setIsExpanded] = useState(false)

  const hasImage = Boolean(imageUrl && imageUrl !== failedUrl)
  const canExpand = Boolean(expandable && hasImage)

  useEffect(() => {
    if (!canExpand || !isExpanded) return

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setIsExpanded(false)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [canExpand, isExpanded])

  return (
    <>
      {canExpand ? (
        <button
          type="button"
          aria-label={`View full image of ${name}`}
          title="Expand image"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            setIsExpanded(true)
          }}
          className={`group relative grid shrink-0 cursor-zoom-in place-items-center overflow-hidden rounded-lg bg-[#fff3f3] text-[#cfa5a7] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#123a2a] ${className}`}
        >
          <img
            src={imageUrl!}
            alt={name}
            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
            onError={() => {
              setFailedUrl(imageUrl!)
              setIsExpanded(false)
            }}
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-1 right-1 flex h-4 w-4 items-center justify-center rounded bg-black/55 text-white opacity-85 transition-opacity group-hover:opacity-100"
          >
            <Maximize2 size={10} />
          </span>
        </button>
      ) : (
        <span className={`grid shrink-0 place-items-center overflow-hidden rounded-lg bg-[#fff3f3] text-[#cfa5a7] ${className}`}>
          {hasImage ? (
            <img src={imageUrl!} alt={name} className="h-full w-full object-cover" onError={() => setFailedUrl(imageUrl!)} />
          ) : (
            <Flower2 size={22} aria-hidden="true" />
          )}
        </span>
      )}

      {canExpand && isExpanded && typeof document !== 'undefined' && createPortal(
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4 backdrop-blur-[2px] sm:p-6"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            if (event.target === event.currentTarget) {
              setIsExpanded(false)
            }
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-label={`${name} full image`}
            onClick={(event) => event.stopPropagation()}
            className="flex max-h-[90dvh] w-full max-w-[min(92vw,760px)] flex-col overflow-hidden rounded-2xl bg-white shadow-[0_24px_80px_rgba(0,0,0,0.45)]"
          >
            <header className="flex items-center justify-between gap-3 border-b border-[#ece7e7] px-4 py-3 sm:px-5">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-semibold text-[#17392d] sm:text-base">{name}</h3>
                {caption && <p className="text-xs text-[#667085]">{caption}</p>}
              </div>
              <button
                type="button"
                aria-label="Close expanded image"
                onClick={() => setIsExpanded(false)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#f5f3f3] text-[#344054] transition-colors hover:bg-[#eae4e4]"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </header>
            <div className="flex min-h-0 flex-1 items-center justify-center bg-[#faf7f7] p-3 sm:p-4">
              <img
                src={imageUrl!}
                alt={name}
                className="max-h-[74dvh] max-w-full rounded-xl object-contain"
              />
            </div>
          </section>
        </div>,
        document.body,
      )}
    </>
  )
}
