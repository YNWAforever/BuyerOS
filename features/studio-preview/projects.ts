import type { Buyer, ProjectData } from '../live/conversation/guided/model'
import records from './records.json'

// Review fixtures contain no contact lists, credentials or production record IDs.
// Presentation order is illustrative. It is not a verified score or indication of demand.
export const projects:ProjectData[]=[
  {
    brand:{
      id:'golden',name:'Golden Resources',project:'UK · Buyer discovery',market:'UK',product:'Thai rice',
      criteria:'Importers, wholesalers and foodservice distributors',positioning:'Proposed UK pilot',
      tone:'Brief and helpful',exclusions:'No pricing, lead time, certification or brand rights claims.',
    },
    buyers:records.buyers as Buyer[],source:records.source,
  },
  {
    brand:{
      id:'harbour',name:'Harbour Tea',project:'Singapore · Foodservice',market:'Singapore',product:'Loose-leaf oolong tea',
      criteria:'Restaurant groups',positioning:'',tone:'',exclusions:'',
    },
    buyers:[],
  },
]
