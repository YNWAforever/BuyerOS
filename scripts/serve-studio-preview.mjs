import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
const file=process.argv[2]||'test-results/buyeros-studio-preview.html'
const port=Number(process.argv[3]||55212)
const app=createServer((req,res)=>{
  if(!['/','/studio-preview'].includes(req.url)||!['GET','HEAD'].includes(req.method)){
    res.writeHead(404).end()
    return
  }
  try{
    const body=readFileSync(file)
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
      'X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Content-Length':body.length})
    res.end(req.method==='HEAD'?undefined:body)
  }catch{res.writeHead(503).end('Preview unavailable')}
})
app.listen(port,'127.0.0.1',()=>console.log('BuyerOS preview http://127.0.0.1:'+port+'/'))
