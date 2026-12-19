import { StudioPreview } from '@/features/studio-preview/preview'

export const dynamic = 'force-static'

export default async function StudioPage() {
  const { projects } = await import('@/features/studio-preview/projects')
  return <StudioPreview projects={projects} />
}
