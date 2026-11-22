export const destinationLabels = {
  overview: 'Overview',
  gtmOverview: 'GTM overview',
  studio: 'Conversation Studio',
  offer: 'Offer & ideal customer profile',
  runs: 'Research runs',
  prospects: 'Prospect review',
  lists: 'Buyer Lists',
  outreach: 'Outreach preparations',
  documents: 'Documents',
  results: 'Results',
  settings: 'Settings',
  operations: 'Operations',
} as const;

export const destinationLabelsZh: Record<string, string> = {
  [destinationLabels.overview]: '總覽',
  [destinationLabels.gtmOverview]: '市場拓展總覽',
  [destinationLabels.studio]: '對話工作室',
  [destinationLabels.offer]: '產品方案與理想客戶輪廓',
  [destinationLabels.runs]: '研究進度',
  [destinationLabels.prospects]: '潛在客戶審閱',
  [destinationLabels.lists]: '買家名單',
  [destinationLabels.outreach]: '聯絡準備',
  [destinationLabels.documents]: '文件',
  [destinationLabels.results]: '結果',
  [destinationLabels.settings]: '設定',
  [destinationLabels.operations]: '營運工作台',
};
