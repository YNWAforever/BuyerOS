import type { ReactNode } from 'react'

export const metadata={title:'BuyerOS · Studio preview',robots:{index:false,follow:false}}
export default function ReviewLayout({children}:{children:ReactNode}){
  return <html lang="zh-HK"><body style={{margin:0}}>{children}</body></html>
}
