import {defineConfig} from '@playwright/test';
import r4 from './playwright.gtmos-r4.config';

const servers=Array.isArray(r4.webServer)?r4.webServer:[];
export default defineConfig({...r4,testMatch:'gtmos-overview.spec.ts',
  webServer:servers.map((server,index)=>index===0?{...server,env:{...server.env,BUYEROS_E2E_CAMPAIGNS:'1',BUYEROS_E2E_CAMPAIGN_DISPATCH:'1'}}:server),
});
