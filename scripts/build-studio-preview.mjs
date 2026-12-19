// Compile the same review page into a single offline, network-disabled artifact.
import { build } from 'vite'
import { fileURLToPath } from 'node:url'
import { writeFileSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'

const root=fileURLToPath(new URL('../',import.meta.url))
const destination=resolve(root,process.argv[2]||'test-results/buyeros-studio-preview.html')
const result=await build({
  root,configFile:false,publicDir:false,logLevel:'warn',
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
  build:{write:false,cssCodeSplit:false,assetsInlineLimit:1000000,target:'es2022',
    rolldownOptions:{input:resolve(root,'features/studio-preview/index.tsx'),output:{format:'iife',codeSplitting:false}}},
})
const out=result.output
const scripts=out.filter(a=>a.type==='chunk')
const styles=out.filter(a=>a.fileName.endsWith('.css'))
if(scripts.length!==1||styles.length!==1||out.length!==2)throw Error('Offline build produced unexpected assets')
const css=styles[0].source
const js=scripts[0].code.replace(/<\/script/gi,'<\\/script')
const html=`<!doctype html><html lang="zh-HK"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'">
<title>BuyerOS · Studio preview</title><style>body{margin:0}${css}</style>
</head><body><div id="studio"></div><script>${js}</script></body></html>`
mkdirSync(dirname(destination),{recursive:true})
writeFileSync(destination,html)
console.log('Built',destination,Buffer.byteLength(html),'bytes')
