import type { ReactNode } from 'react'

export const metadata = {
  title: 'BuyerOS · Studio',
  description: 'BuyerOS Studio in local simulation with sample data.',
  robots: { index: false, follow: false },
}

export default function StudioLayout({ children }: { children: ReactNode }) {
  return <html lang="zh-HK"><body style={{ margin: 0 }}>{children}</body></html>
}
