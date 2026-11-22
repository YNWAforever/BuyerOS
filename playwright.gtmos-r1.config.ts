import {defineConfig} from '@playwright/test';
import lead from './playwright.lead-workflow.config';
import {workspace} from './tests/e2e/fixtures/workbench-auth';

const servers=Array.isArray(lead.webServer)?lead.webServer:[];
export default defineConfig({
  ...lead,
  testMatch:'gtmos-r1-*.spec.ts',
  reporter:'line',
  webServer:servers.map((server,index)=>({...server,env:{...server.env,NEXT_PUBLIC_CONVERSATION_HOME:'true',
    ...(index===0?{
      BUYEROS_E2E_GTMOS_R1:'1',BUYEROS_SALES_SKILLS_ENABLED:'true',BUYEROS_SALES_WORKSPACE_IDS:workspace,
      // A minute-compressed multi-role rehearsal exercises saved state, with rate limits covered separately.
      BUYEROS_EXPENSIVE_READ_PER_MINUTE:'600',
    }:{})},
  })),
});
