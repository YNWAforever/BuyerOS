import {defineConfig} from '@playwright/test';
import r1 from './playwright.gtmos-r1.config';

const servers=Array.isArray(r1.webServer)?r1.webServer:[];
export default defineConfig({...r1,testMatch:'gtmos-r1-handoff.spec.ts',metadata:{rolloutRollback:true},
  webServer:servers.map((server,index)=>index===0?{...server,env:{...server.env,BUYEROS_E2E_CAMPAIGNS:'1',
    BUYEROS_E2E_CAMPAIGN_DISPATCH:'1',BUYEROS_E2E_CRM_MATCHING:'1',BUYEROS_E2E_ROLLOUT_ROLLBACK:'1'}}:server),
});
