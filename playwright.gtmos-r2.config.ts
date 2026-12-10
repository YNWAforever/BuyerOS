import {defineConfig} from '@playwright/test';
import r1 from './playwright.gtmos-r1.config';

const servers=Array.isArray(r1.webServer)?r1.webServer:[];
export default defineConfig({
  ...r1,testMatch:'gtmos-r2-*.spec.ts',
  webServer:servers.map((server,index)=>index===0?{...server,env:{...server.env,
    BUYEROS_E2E_SEED_DRAFTS:'1',BUYEROS_E2E_SEED_DRAFT_APPROVAL:'1',BUYEROS_E2E_SEED_EXPORTS:'1',
  }}:server),
});
