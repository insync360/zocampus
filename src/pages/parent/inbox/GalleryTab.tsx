import { useEffect, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Image, Images } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useT } from '@/i18n'
import { useChildConsent, useChildPrivacy, useMyPrivacy } from '@/data/privacy'
import { consentEffectLines } from '@/components/parent/consentEffect'
import { formatDate, parseISODate } from '@/lib/format'
import { galleryAlbums } from '@/mock'
import { Dialog, EmptyState, Skeleton, toast } from '@/components/app'
import { Button } from '@/components/ui/button'

/** Photo albums from school events. Photos are placeholders in this UI-only build. */
export function GalleryTab({ childId, childName }: { childId: string; childName: string }) {
  const t = useT('parentInbox')
  const c = useT('common')
  const p = useT('privacy')
  const navigate = useNavigate()
  // Prompt 35 (CMP-1): photographs of a child are shown only with a parent's consent. Withdrawing it in "My data"
  // turns the gallery off for that child at once.
  const photographs = useChildConsent(childId, 'photographs')
  const privacy = useMyPrivacy()
  const childPrivacy = useChildPrivacy(childId)
  const [albumId, setAlbumId] = useState<string | null>(null)
  const [photo, setPhoto] = useState<number | null>(null)
  const album = galleryAlbums.find((a) => a.id === albumId)

  // ← / → move through photos while the lightbox is open.
  useEffect(() => {
    if (photo == null || !album) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') setPhoto((p) => (p == null ? p : Math.max(1, p - 1)))
      if (e.key === 'ArrowRight') setPhoto((p) => (p == null ? p : Math.min(album.photoCount, p + 1)))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [photo, album])

  // Until the answer is known (still loading, or it could not be read), no photograph is shown.
  if (photographs === 'unknown') {
    return privacy.isError ? (
      <EmptyState
        module="com"
        icon={Images}
        title={p('gallery.unknown.title')}
        description={p('gallery.unknown.description')}
        action={{ label: p('gallery.unknown.action'), onClick: () => void privacy.refetch() }}
      />
    ) : (
      <Skeleton className="h-48 w-full" />
    )
  }
  if (photographs === 'off') {
    return (
      <EmptyState
        module="com"
        icon={Images}
        title={p('gallery.off.title', { name: childName })}
        description={consentEffectLines(p, childPrivacy?.effect.photographs, childPrivacy?.consents.photographs).join(' ')}
        action={{ label: p('gallery.off.action'), onClick: () => navigate('/parent/privacy') }}
      />
    )
  }
  if (galleryAlbums.length === 0) {
    return <EmptyState module="com" icon={Images} title={t('gallery.empty.title')} description={t('gallery.empty.description')} />
  }

  if (!album) {
    return (
      <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
        {galleryAlbums.map((a) => (
          <button
            key={a.id}
            type="button"
            onClick={() => setAlbumId(a.id)}
            className="group cursor-pointer overflow-hidden rounded-card border border-line bg-paper text-left transition hover:shadow-md"
          >
            <span className="relative flex aspect-[4/3] items-center justify-center bg-paper2">
              <Images className="size-12 text-ink3/50 transition-transform group-hover:scale-105" aria-hidden />
              <span className="absolute right-3 bottom-3 rounded-full bg-paper px-2.5 py-0.5 text-xs font-semibold text-ink2 shadow-sm">
                {t('gallery.photos', { count: a.photoCount })}
              </span>
            </span>
            <span className="block p-4">
              <span className="block text-base font-bold text-ink">{a.title}</span>
              <span className="block text-xs text-ink3">{formatDate(parseISODate(a.date), { year: true })}</span>
              <span className="mt-1.5 line-clamp-2 block text-sm text-ink2">{a.description}</span>
            </span>
          </button>
        ))}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <Button variant="outline" size="sm" onClick={() => setAlbumId(null)}>
            <ArrowLeft />
            {t('gallery.allAlbums')}
          </Button>
          <div className="min-w-0">
            <h3 className="text-lg font-bold text-ink">{album.title}</h3>
            <p className="text-xs text-ink3">
              {formatDate(parseISODate(album.date), { year: true })} · {t('gallery.photos', { count: album.photoCount })}
            </p>
          </div>
        </div>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
        {Array.from({ length: album.photoCount }, (_, i) => i + 1).map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => setPhoto(n)}
            aria-label={t('gallery.openPhoto', { n, total: album.photoCount })}
            className="relative flex aspect-square cursor-pointer items-center justify-center rounded-control bg-paper2 ring-1 ring-line ring-inset hover:ring-2 hover:ring-role"
          >
            <Image className="size-8 text-ink3/50" aria-hidden />
            <span className="absolute bottom-1.5 left-2 text-[11px] font-semibold text-ink3">{n}</span>
          </button>
        ))}
      </div>

      <Dialog
        open={photo != null}
        onOpenChange={(o) => !o && setPhoto(null)}
        size="lg"
        title={album.title}
        description={photo != null ? t('gallery.photoOf', { n: photo, total: album.photoCount }) : undefined}
        footer={
          <>
            <Button variant="outline" disabled={photo === 1} onClick={() => setPhoto((p) => (p == null ? p : p - 1))}>
              <ChevronLeft />
              {c('previous')}
            </Button>
            <Button variant="outline" disabled={photo === album.photoCount} onClick={() => setPhoto((p) => (p == null ? p : p + 1))}>
              {c('next')}
              <ChevronRight />
            </Button>
            <Button onClick={() => toast.success(t('gallery.downloaded'), { description: t('gallery.downloadedDesc', { album: album.title, n: photo ?? '' }) })}>
              <Download />
              {c('download')}
            </Button>
          </>
        }
      >
        <div className="flex aspect-video items-center justify-center rounded-card bg-paper2">
          <Image className="size-16 text-ink3/50" aria-hidden />
        </div>
        <p className="mt-2 text-center text-xs text-ink3">{t('gallery.keys')}</p>
      </Dialog>
    </div>
  )
}
