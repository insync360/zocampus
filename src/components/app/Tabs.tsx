import { useCallback, type ComponentProps, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { cn } from '@/lib/utils'
import {
  Tabs as UITabs,
  TabsContent as UITabsContent,
  TabsList as UITabsList,
  TabsTrigger as UITabsTrigger,
} from '@/components/ui/tabs'

/**
 * Keeps the active tab in the URL (?tab=marks) so tabs survive reloads and can be linked.
 * The default tab is left out of the URL.
 */
export function useTabParam<T extends string>(defaultValue: T, param = 'tab'): [T, (value: string) => void] {
  const [params, setParams] = useSearchParams()
  const value = (params.get(param) ?? defaultValue) as T
  const setValue = useCallback(
    (next: string) => {
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev)
          if (next === defaultValue) p.delete(param)
          else p.set(param, next)
          return p
        },
        { replace: true },
      )
    },
    [setParams, param, defaultValue],
  )
  return [value, setValue]
}

export function Tabs({ className, ...props }: ComponentProps<typeof UITabs>) {
  return <UITabs className={cn('gap-4', className)} {...props} />
}

/** Underline tab bar across the full width, active tab in the role accent. */
export function TabsList({ className, ...props }: ComponentProps<typeof UITabsList>) {
  return (
    <UITabsList
      variant="line"
      className={cn(
        'w-full justify-start gap-4 rounded-none border-b border-line p-0 group-data-[orientation=horizontal]/tabs:h-auto',
        // Phones and tablets: the bar scrolls sideways instead of clipping tabs that don't fit (Prompt 34).
        'overflow-x-auto [scrollbar-width:none] lg:gap-6 lg:overflow-x-visible [&::-webkit-scrollbar]:hidden',
        className,
      )}
      {...props}
    />
  )
}

interface TabsTriggerProps extends ComponentProps<typeof UITabsTrigger> {
  count?: ReactNode
}

export function TabsTrigger({ className, count, children, ...props }: TabsTriggerProps) {
  return (
    <UITabsTrigger
      className={cn(
        'group/trigger h-auto flex-none cursor-pointer rounded-none border-0 px-0.5 pt-1 pb-3 text-sm font-semibold text-ink3 hover:text-ink',
        'data-[state=active]:text-role after:bg-role group-data-[orientation=horizontal]/tabs:after:bottom-[-1px]',
        className,
      )}
      {...props}
    >
      {children}
      {count !== undefined && (
        <span className="rounded-full bg-paper2 px-1.5 py-px text-[11px] font-bold text-ink2 tabular-nums group-data-[state=active]/trigger:bg-role-tint group-data-[state=active]/trigger:text-role">
          {count}
        </span>
      )}
    </UITabsTrigger>
  )
}

export function TabsContent(props: ComponentProps<typeof UITabsContent>) {
  return <UITabsContent {...props} />
}
