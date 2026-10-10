import { useNavigate } from 'react-router-dom'
import { WandSparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'

/** "Setup n of 7 complete · Continue": the store's count for the demo, the server's for a signed-in school. */
export function SetupBanner({ done, total }: { done: number; total: number }) {
  const navigate = useNavigate()
  return (
    <section aria-label="Setup progress" className="flex flex-wrap items-center gap-4 rounded-card bg-role-tint px-5 py-3.5 ring-1 ring-role/20 ring-inset">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-paper text-role">
        <WandSparkles className="size-5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold text-ink">
          Setup {done} of {total} complete
        </p>
        <p className="text-xs text-ink3">Finish the setup wizard so every module is ready for the term.</p>
      </div>
      <div
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className="h-2 w-40 overflow-hidden rounded-full bg-paper ring-1 ring-line ring-inset"
      >
        <div className="h-full rounded-full bg-role" style={{ width: `${(done / total) * 100}%` }} />
      </div>
      <Button onClick={() => navigate('/admin/setup')}>Continue</Button>
    </section>
  )
}
