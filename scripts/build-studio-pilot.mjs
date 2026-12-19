// No production auth or model variables are read or baked into the isolated pilot.
import { build } from 'vite'
import { fileURLToPath } from 'node:url'
import { mkdirSync,writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root=fileURLToPath(new URL('../',import.meta.url))
const target=process.argv.includes('--cohort')?'cohort-':process.argv.includes('--browser-check')?'browser-':process.argv.includes('--qa')?'qa-':''
const out=resolve(root,`test-results/studio-assistant-${target}build`)
const built=await build({
  root,configFile:false,publicDir:false,envFile:false,logLevel:'warn',
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
  build:{write:false,cssCodeSplit:false,assetsInlineLimit:1000000,target:'es2022',
    rolldownOptions:{input:resolve(root,'features/studio-pilot/index.tsx'),output:{format:'iife',codeSplitting:false}}},
})
const scripts=built.output.filter(a=>a.type==='chunk')
const styles=built.output.filter(a=>a.fileName.endsWith('.css'))
if(scripts.length!==1||styles.length!==1||built.output.length!==2)throw Error('Unexpected pilot assets')
mkdirSync(out,{recursive:true})
writeFileSync(resolve(out,'app.js'),scripts[0].code)
writeFileSync(resolve(out,'app.css'),'body{margin:0}'+styles[0].source)
writeFileSync(resolve(out,'index.html'),`<!doctype html><html lang="zh-HK"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow"><link rel="icon" href="data:,">
<title>BuyerOS · Private Studio</title><link rel="stylesheet" href="/app.css">
</head><body><div id="studio"></div><script src="/app.js"></script></body></html>`)
console.log('Built local pilot',out)
