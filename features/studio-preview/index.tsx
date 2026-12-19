import { createRoot } from 'react-dom/client'
import { projects } from './projects'
import { StudioPreview } from './preview'

createRoot(document.getElementById('studio')!).render(<StudioPreview projects={projects}/>)
