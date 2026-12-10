import {defineConfig} from '@playwright/test';
import r1 from './playwright.gtmos-r1.config';

const servers=Array.isArray(r1.webServer)?r1.webServer:[];
export default defineConfig({...r1,testMatch:'gtmos-r4-*.spec.ts',
  webServer:servers.map((server,index)=>index===0?{...server,env:{...server.env,BUYEROS_E2E_CRM_MATCHING:'1',BUYEROS_E2E_ORDER_FINANCE:'1'}}:server),
});
