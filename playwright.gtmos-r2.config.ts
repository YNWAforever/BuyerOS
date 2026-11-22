import {defineConfig} from '@playwright/test';
import r1 from './playwright.gtmos-r1.config';

export default defineConfig({...r1,testMatch:'gtmos-r2-*.spec.ts'});
