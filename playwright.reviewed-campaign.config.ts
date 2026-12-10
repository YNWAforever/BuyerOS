import {defineConfig} from '@playwright/test';
import r3 from './playwright.gtmos-r3.config';

const servers=Array.isArray(r3.webServer)?r3.webServer:[];
export default defineConfig({...r3,testMatch:['gtmos-r1-handoff.spec.ts','reviewed-campaign-access.spec.ts'],metadata:{reviewedCampaign:true},
  expect:{...r3.expect,timeout:20_000},
  use:{...r3.use,actionTimeout:15_000},
  webServer:servers.map((server,index)=>index===0?{...server,env:{...server.env,BUYEROS_E2E_REVIEWED_CAMPAIGN:'1'}}:server),
});
