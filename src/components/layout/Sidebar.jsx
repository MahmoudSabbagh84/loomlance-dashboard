import { SidebarNav } from './SidebarNav'
import { Wordmark } from '@/components/ui/Wordmark'

export function Sidebar() {
  return (
    <aside className="hidden w-60 shrink-0 flex-col border-r border-border bg-bg-elevated lg:flex">
      <div className="flex h-16 items-center gap-2 border-b border-border px-4">
        <img src="/logo.png" alt="" className="size-10" />
        <Wordmark className="text-lg" />
      </div>
      <SidebarNav />
    </aside>
  )
}
