import { cn } from './cn'

// The LoomLance name, set exactly as on loomlance.com: "Loom" in ink, "Lance" in violet, bold.
// The width is pinned to normal so it reads the same inside an h1, which is set wide.
export function Wordmark({ className }) {
  return (
    <span className={cn('font-bold tracking-tight [font-stretch:100%]', className)}>
      <span className="text-fg">Loom</span>
      <span className="text-primary">Lance</span>
    </span>
  )
}
