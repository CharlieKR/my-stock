import { join } from 'node:path';
import { mkdir, writeFile, rename } from 'node:fs/promises';
import Decimal from 'decimal.js';
import { dataDir } from './config.mjs';
import { sourceDatabase, digest, readJSON } from './database.mjs';
import { performanceWithPeriods, calculationVersion } from './performance.mjs';

const sum=(rows,key)=>rows.some(r=>r[key]===null||r[key]===undefined)?null:rows.reduce((a,r)=>a.plus(r[key]),new Decimal(0)).toString();
const number=value=>Number(value).toLocaleString('ko-KR',{maximumFractionDigits:2});
const orderType=order=>order.actualOrderType??order.order_type??order.orderType??order.type??'';
const orderTypeLabel=value=>({MARKET:'시장가',MOC:'시장가(MOC)',LIMIT:'지정가',LOC:'LOC',LIT:'LIT'})[String(value).trim().toUpperCase()]??value;
function submittedOrderType(order,batch){
  if(order?.actualOrderType)return order.actualOrderType;
  // HYXL's KRX executor submits a market order only for a null price; a
  // strategy LOC plan is submitted as a normal priced KRX limit order.
  if(batch.investment==='HYXL'&&order&&Object.hasOwn(order,'limit_price'))return order.limit_price===null?'MARKET':'LIMIT';
  return order?orderType(order):'';
}
function groupedOrderLines(orders,suffix){
  const groups=new Map();
  for(const order of orders){
    const note=typeof suffix==='function'?suffix(order):suffix;
    const key=JSON.stringify([order.symbol,order.side,order.limit_price??order.order_price??order.price,orderType(order),order.currency,note]);
    const current=groups.get(key);
    if(current)current.order.qty+=Number(order.qty??order.quantity??0);
    else groups.set(key,{order:{...order,qty:Number(order.qty??order.quantity??0)},note});
  }
  return [...groups.values()].map(({order,note})=>orderLine(order,order.currency,note));
}
function orderLine(order,currency,suffix=''){
  const side=String(order.side??'').toUpperCase()==='BUY'?'매수':String(order.side??'').toUpperCase()==='SELL'?'매도':order.side??'';
  const rawSymbol=order.symbol??order.name??'SOXL';
  const symbol=({'0193T0':'KODEX','0194T0':'ACE'})[rawSymbol.replace(/\.KS$/u,'')]??rawSymbol;
  const qty=Number(order.qty??order.quantity??0);
  const price=order.limit_price??order.order_price??order.price;
  const type=orderTypeLabel(orderType(order));
  const note=[type,suffix].filter(Boolean).join(' · ');
  const market=['MARKET','MOC'].includes(String(orderType(order)).trim().toUpperCase());
  // Zero is an unspecified order price, never a zero-dollar sale. A market
  // order has no fixed value until filled; filled rows use broker evidence.
  const priced=price!==null&&price!==undefined&&Number.isFinite(Number(price))&&Number(price)>0;
  if(!priced||(market&&suffix!=='체결 완료')){
    return `- ${side} ${symbol} ${number(qty)}주 @ ${market?'시장가':'가격 미정'} / 금액 미정${note?` ${note}`:''}`;
  }
  const mark=currency==='KRW'?'₩':'$';
  const amount=new Decimal(price).times(qty);
  return `- ${side} ${symbol} ${number(qty)}주 @ ${mark}${number(price)} / ${mark}${number(amount)}${note?` ${note}`:''}`;
}
function withPlannedMarketType(order,batch,day){
  if(batch.investment!=='SOXL'||orderType(order)||Number(order.order_price??order.price)>0)return order;
  // LST execution rows may omit the order method. Use a plan only when every
  // matching side/symbol/quantity agrees on a market method; never infer LOC.
  const side=value=>({'매수':'BUY','매도':'SELL'})[value]??String(value).toUpperCase();
  const matches=day.filter(b=>b.stage==='plan'&&b.portfolioId===batch.portfolioId)
    .flatMap(dailyOrders).filter(p=>String(p.symbol).toUpperCase()===String(order.symbol).toUpperCase()&&
      side(p.side)===side(order.side)&&Number(p.qty??p.quantity)===Number(order.qty??order.quantity));
  const types=[...new Set(matches.map(p=>String(orderType(p)).trim().toUpperCase()))];
  return types.length===1&&['MARKET','MOC'].includes(types[0])?{...order,order_type:types[0]}:order;
}
const statusLabel=status=>{
  const value=String(status??'').toUpperCase();
  if(['SENT','SUBMITTED','OPEN','READY'].includes(value))return value==='READY'?'예정':'제출 완료';
  if(['SUCCESS','FILLED','DONE'].includes(value))return '체결 완료';
  if(['REJECTED','FAILED'].includes(value))return '거부';
  if(['CANCELED','CANCELLED','SKIPPED'].includes(value))return '취소';
  return status??'';
};
function submissionLabel(order,investment){
  if(investment!=='SOXL')return priceLimitIssue(order,'미전송')??lsSellIssue(order,'미전송')??lsBasicDepositRejection(order)??(statusLabel(order.status)||'제출');
  // Registration is a historical event. A later fill/cancellation cannot undo
  // the broker's acceptance; its outcome belongs in the result card.
  const status=String(order.status??'').toUpperCase();
  const brokerId=String(order.kis_order_no??order.broker_order_id??'').trim();
  if((brokerId&&brokerId!=='0')||['SENT','SUBMITTED','OPEN','SUCCESS','FILLED','DONE'].includes(status))return '제출 완료';
  if(['REJECTED','FAILED'].includes(status))return '거부';
  if(['SKIPPED','CANCELED','CANCELLED'].includes(status))return '미제출';
  return '제출 대기';
}
function priceLimitIssue(order,outcome){
  if(order.status!=='CANCELED'||order.broker_order_id||Number(order.filled_qty)>0)return null;
  switch(order.price_limit_issue){
    case 'above_upper': return outcome+' · 상한가 초과';
    case 'below_lower': return outcome+' · 하한가 미만';
    case 'unavailable': return outcome+' · 가격제한폭 확인 불가';
    default: return null;
  }
}
function lsSellIssue(order,outcome){
  if(order.portfolioId!=='ls_main'||order.side!=='SELL'||order.broker_order_id||Number(order.filled_qty)>0)return null;
  switch(order.sell_issue){
    case 'LS_SELL_READ_LIMIT': return outcome+' · LS 잔고 조회 제한';
    case 'LS_SELL_WINDOW_CLOSED': return outcome+' · 종가 주문 시간 종료';
    case 'LS_SELL_ACK_PENDING': return '접수 확인 필요 · 재전송 보류';
    default: return null;
  }
}
function lsBasicDepositRejection(order){
  return order.portfolioId==='ls_main'&&String(order.side).toUpperCase()==='BUY'&&
    String(order.status).toUpperCase()==='REJECTED'&&order.rejection_code==='03662'
    ?'거부 · 기본예탁금 부족':null;
}
function cmaPlanIssue(text){
  if(typeof text!=='string')return null;
  const shortage=text.match(/기준 부족 예상 ([\d,]+)원/u)?.[1];
  if(shortage)return `예탁금 부족 예상 ${shortage}원`;
  const adjustedQty=text.match(/예상 전송 ([\d,]+)주/u)?.[1];
  if(adjustedQty)return `${adjustedQty}주로 조정 예상`;
  if(text.includes('출금가능금액 확인 불가'))return '예탁금 확인 필요';
  return null;
}
function dailyOrders(batch){
  return (batch.orders??[]).filter(o=>(!o.us_date||o.us_date===batch.date)&&
    (batch.investment!=='SOXL'||String(o.symbol).toUpperCase()==='SOXL'));
}
function dailyFills(batch){
  const ids=new Set(dailyOrders(batch).filter(o=>o.id!=null).map(o=>String(o.id)));
  return (batch.evidence?.fills??[]).filter(f=>{
    const id=Array.isArray(f)?f[0]:f.order_id;
    const qty=Number(Array.isArray(f)?f[1]?.matchedQty:f.qty);
    return ids.has(String(id))&&Number.isFinite(qty)&&qty>0;
  });
}
export function closingQuotes(quotes,date,investment){
  const allowed=investment==='SOXL'?['SOXL']:['0193T0'];
  const bySymbol=new Map();
  for(const q of quotes??[]){
    const symbol=String(q.symbol??'').replace(/\.KS$/u,'').toUpperCase();
    if(q.date!==date||!allowed.includes(symbol)||!Number.isFinite(Number(q.close))||Number(q.close)<=0)continue;
    const previous=Number(q.previousClose)>0?new Decimal(q.previousClose):null;
    const close=new Decimal(q.close),change=previous?close.minus(previous):null;
    bySymbol.set(symbol,{symbol,name:q.name??symbol,date,currency:investment==='SOXL'?'USD':'KRW',close:close.toNumber(),
      change:change?.toNumber()??null,changePercent:change?change.div(previous).times(100).toNumber():null});
  }
  return allowed.flatMap(symbol=>bySymbol.has(symbol)?[bySymbol.get(symbol)]:[]);
}
function timelineMessages(day){
  const messages=[];
  for(const stage of ['plan','execution','settled']){
    const batches=day.filter(b=>b.stage===stage);
    if(!batches.length)continue;
    const date=batches.map(b=>b.activityAt??(stage==='execution'
      ? dailyOrders(b).map(o=>o.submitted_at??o.created_at).filter(Boolean).sort().at(-1)??b.capturedAt
      : b.capturedAt)).sort().at(-1);
    const orders=batches.flatMap(b=>dailyOrders(b).map(o=>({...withPlannedMarketType(o,b,day),currency:b.currency,portfolioId:b.portfolioId})));
    if(stage==='plan'&&orders.length){
      const cmaIssue=cmaPlanIssue(batches.find(b=>b.investment==='HYXL'&&b.portfolioId==='ls_main')
        ?.details?.find(d=>d.id==='ls-cma-buy-check')?.text);
      const planLabel=order=>cmaIssue&&order.portfolioId==='ls_main'&&String(order.symbol).replace(/\.KS$/u,'')==='0193T0'&&
        String(order.side).toUpperCase()==='BUY'&&String(order.status).toUpperCase()==='READY'
        ?cmaIssue:'예정';
      messages.push({id:'plan-orders',date,text:'주문표 생성\n'+groupedOrderLines(orders,planLabel).join('\n')});
    }
    if(stage==='execution'&&orders.length){
      const soxl=batches.every(b=>b.investment==='SOXL');
      messages.push({id:'execution-orders',date,
        ...(soxl?{allOrdersCancelled:orders.every(o=>['SKIPPED','CANCELED','CANCELLED'].includes(String(o.status).toUpperCase()))}:{}),
        text:'주문 제출\n'+groupedOrderLines(orders,o=>submissionLabel(o,soxl?'SOXL':'HYXL')).join('\n')});
    }
    if(stage==='settled'){
      const fills=batches.flatMap(b=>dailyFills(b).map(f=>({fill:f,batch:b})));
      const fillLines=fills.flatMap(({fill,batch})=>{
        if(Array.isArray(fill)){
          const order=batch.orders?.find(o=>String(o.id)===String(fill[0]));
          if(!order)return [];
          const parts=fill[1].executions;
          // Split mixed execution methods only when their quantities and values
          // reconcile to the original fill summary. Never duplicate a fill.
          const complete=Array.isArray(parts)&&parts.length&&parts.every(p=>Number(p.qty)>0&&Number(p.amount)>0)&&
            new Decimal(parts.reduce((n,p)=>n+Number(p.qty),0)).eq(fill[1].matchedQty)&&
            new Decimal(parts.reduce((n,p)=>n+Number(p.amount),0)).minus(fill[1].matchedAmount).abs().lt('0.000001');
          const executions=complete?parts:[{qty:fill[1].matchedQty,amount:fill[1].matchedAmount,orderType:fill[1].orderType??submittedOrderType(order,batch)}];
          return executions.map(p=>orderLine({...order,qty:p.qty,actualOrderType:p.orderType||'방식 미확인',
            limit_price:new Decimal(p.amount).div(p.qty)},batch.currency,'체결 완료'));
        }
        const order=batch.orders?.find(o=>String(o.id)===String(fill.order_id));
        return [orderLine({...fill,side:order?.side,symbol:fill.symbol??order?.symbol,
          actualOrderType:orderType(fill)||submittedOrderType(order,batch)||'방식 미확인',limit_price:fill.price},batch.currency,'체결 완료')];
      });
      const matched=new Map();
      for(const {fill,batch} of fills){
        const id=batch.portfolioId+':'+String(Array.isArray(fill)?fill[0]:fill.order_id);
        const qty=Number(Array.isArray(fill)?fill[1].matchedQty:fill.qty);
        matched.set(id,(matched.get(id)??0)+qty);
      }
      const unfilled=orders.flatMap(o=>{
        const filled=matched.get(o.portfolioId+':'+String(o.id))??Number(o.filled_qty??0);
        const remaining=Number(o.qty??o.quantity??0)-filled;
        return remaining>0?[{...o,qty:remaining}]:[];
      });
      const sections=[fillLines.length?fillLines.join('\n'):'체결 없음'];
      if(unfilled.length)sections.push('미체결/거부\n'+groupedOrderLines(unfilled,o=>{
        const status=String(o.status??'').toUpperCase();
        return priceLimitIssue(o,'미체결')??lsSellIssue(o,'미체결')??lsBasicDepositRejection(o)??(['REJECTED','FAILED'].includes(status)?'거부':
          ['CANCELED','CANCELLED'].includes(status)?'취소':'미체결');
      }).join('\n'));
      messages.push({id:'settled-fills',date,text:'체결 결과\n'+sections.join('\n\n')});
    }
  }
  return messages.sort((a,b)=>a.date.localeCompare(b.date));
}

export function mergeDailyReport(archived,current){
  if(!archived)return current;
  const stage=message=>/체결|결과/u.test(message.text.split('\n')[0])?'settled':
    /제출|실행/u.test(message.text.split('\n')[0])?'execution':'plan';
  // A cleared current plan must not revive an older archived plan for that date.
  if(isEmptyOrderPlan(current)&&archived.status==='pending'&&
    (archived.messages??[]).every(m=>stage(m)==='plan'))return current;
  const messages=new Map((archived.messages??[]).map(m=>[stage(m),m]));
  for(const m of current.messages??[])messages.set(stage(m),m);
  const combined=[...messages.values()].sort((a,b)=>a.date.localeCompare(b.date));
  // An execution-only observation must not erase a previously settled NAV.
  if(current.status!=='settled'&&archived.status==='settled'){
    return {...archived,messages:combined,updatedAt:current.updatedAt,
      hasOrderPlan:current.hasOrderPlan||archived.hasOrderPlan,
      plannedOrderCount:current.plannedOrderCount||archived.plannedOrderCount};
  }
  const verifiedArchive=archived.quality==='legacy_archive'&&
    ['totalAssets','cumulativePnl'].every(key=>archived[key]!=null&&current[key]!=null&&new Decimal(archived[key]).eq(current[key]));
  return {...current,messages:combined,
    ...(verifiedArchive?{performanceBasis:'archived_cumulative'}:{})};
}
// Empty plan publications are cancellation placeholders, not a queryable order day.
// Keep settlements (including zero fills), holidays and partial reports with evidence.
export function isEmptyOrderPlan(report){
  return report.status==='pending'&&report.totalAssets==null&&report.plannedOrderCount===0&&
    !(report.messages?.length)&&!(report.details?.length);
}
export function normalizeBatches(batches,investment) {
  const ids=investment==='SOXL'?['soxl_live']:(process.env.MY_STOCK_HYXL_PORTFOLIOS??'kiwoom_main,ls_main').split(',');
  const scoped=batches.filter(b=>b.investment===investment&&ids.includes(b.portfolioId));
  const latestByPortfolio=ids.map(id=>scoped.filter(b=>b.portfolioId===id).sort((a,b)=>a.capturedAt.localeCompare(b.capturedAt)).at(-1));
  const cashEvents=latestByPortfolio.flatMap(b=>(b?.cashEvents??[]).map(e=>({...e,id:b.portfolioId+':'+e.id})));
  const coverage=latestByPortfolio.every(b=>b?.cashflowCoverageFrom)?latestByPortfolio.map(b=>b.cashflowCoverageFrom).sort().at(-1):null;
  return [...new Set(scoped.map(b=>b.date))].sort().map(date=>{
    const day=scoped.filter(b=>b.date===date);
    const parts=ids.map(id=>day.filter(b=>b.portfolioId===id&&b.stage==='settled').at(-1));
    const complete=parts.every(p=>p&&p.nav!==null&&p.nav!==undefined&&p.quality!=='incomplete');
    const present=parts.filter(Boolean);
    const nav=complete?sum(present,'nav'):null;
    const pnl=complete?sum(present,'cumulativePnl'):null;
    const principal=complete?sum(present,'principal'):null;
    const capturedAt=day.map(b=>b.capturedAt).sort().at(-1);
    const sourceDetails=day.filter(b=>b.stage==='settled').flatMap(b=>b.details.filter(d=>d.title!=='체결').map(d=>({...d,id:b.portfolioId+':'+b.stage+':'+d.id})));
    const settledOrderCount=present.reduce((count,b)=>count+new Set(dailyFills(b).map(f=>String(Array.isArray(f)?f[0]:f.order_id))).size,0);
    const details=[...sourceDetails];
    if(complete&&!details.some(d=>d.title==='체결'))details.push({id:investment+':settled:fills',title:'체결',
      text:settledOrderCount?`${settledOrderCount}건 체결`:'없음'});
    const planBatches=day.filter(b=>b.stage==='plan');
    const plannedOrderCount=planBatches.reduce((count,b)=>count+dailyOrders(b).length,0);
    const quality=complete&&present.every(b=>b.quality==='broker_reconciled')?'broker_reconciled':'incomplete';
    const valueDate=present.map(b=>b.capturedAt).sort().at(-1)??capturedAt;
    return {id:investment+'-'+date,investment,date,currency:investment==='SOXL'?'USD':'KRW',
      status:complete?'settled':day.every(b=>b.stage==='closed')?'closed':'pending',
      totalAssets:nav,stockValue:complete?sum(present,'stockValue'):null,cash:complete?sum(present,'cash'):null,
      cumulativePnl:pnl,cumulativeReturn:pnl!==null&&principal!==null&&new Decimal(principal).gt(0)?new Decimal(pnl).div(principal).times(100).toString():null,
      dailyPnl:complete?sum(present,'dailyPnl'):null,dailyPnlLabel:'오늘 손익',details,
      quotes:closingQuotes(present.flatMap(b=>b.quotes??[]),date,investment),
      rawText:details.map(d=>d.title+'\n'+d.text).join('\n\n'),slackURL:'',threadTS:'',updatedAt:capturedAt,
      quality,availableDate:new Date(valueDate).toLocaleDateString('en-CA',{timeZone:'Asia/Seoul'}),
      cashEvents,cashflowCoverageFrom:coverage,
      hasOrderPlan:plannedOrderCount>0,plannedOrderCount,
      messages:timelineMessages(day)};
  });
}

async function persist(path,value){await mkdir(dataDir,{recursive:true,mode:0o700});const tmp=path+'.tmp';await writeFile(tmp,JSON.stringify(value),{mode:0o600});await rename(tmp,path);}
let pending;
let computed;
export function loadV2(){return pending??=(buildV2().finally(()=>{pending=undefined;}));}
async function buildV2(){
  const archive=await readJSON(join(dataDir,'legacy-reports.json'),{reports:[],fxRates:[]});
  const saved=await readJSON(join(dataDir,'source-cache-v2.json'),{});
  const states=await Promise.all(['SOXL','HYXL'].map(async investment=>{
    try {
      const source=await sourceDatabase(investment);
      if(source.status==='unconfigured'&&saved[investment]?.batches?.length)return {...saved[investment],investment,status:'cached',message:'DB 연결 전 · 마지막으로 저장된 주문과 정산 기록을 표시합니다.'};
      return source;
    }
    catch {return {...saved[investment],investment,status:'error',message:'DB 동기화 실패 · 마지막 기록을 표시합니다.',batches:saved[investment]?.batches??[],rates:saved[investment]?.rates??[]};}
  }));
  for(const s of states) if(s.status==='ready')saved[s.investment]=s;
  await persist(join(dataDir,'source-cache-v2.json'),saved);
  const historical=new Map(archive.reports.map(r=>[r.id,r]));
  for(const s of states)for(const r of s.archive??[])historical.set(r.id,r);
  const legacy=[...historical.values()].map(r=>{
    const hasOrderPlan=r.hasOrderPlan??(r.status==='pending'&&(r.messages?.some(m=>/주문표|주문 계획/.test(m.text))||r.details.some(d=>/주문표|주문금액/.test(d.title+' '+d.text))));
    return {...r,quotes:closingQuotes(r.quotes,r.date,r.investment),quality:'legacy_archive',cashEvents:[],cashflowCoverageFrom:null,hasOrderPlan:Boolean(hasOrderPlan),
      plannedOrderCount:r.plannedOrderCount??null,availableDate:r.date,slackURL:'',threadTS:'',
      details:[...r.details,{id:'archive',title:'보관 기록',text:'이전 리포트에서 보존한 과거 기록입니다.'}],messages:r.messages??[]};
  });
  const map=new Map(legacy.map(r=>[r.id,r]));
  for(const s of states)for(const r of normalizeBatches(s.batches,s.investment))map.set(r.id,mergeDailyReport(map.get(r.id),r));
  const reports=[...map.values()].filter(r=>!isEmptyOrderPlan(r))
    .sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
  const rates=new Map((archive.fxRates??[]).map(r=>[r.date,r]));
  for(const s of states)for(const r of s.rates)rates.set(r.date,r);
  const fxRates=[...rates.values()].sort((a,b)=>a.date.localeCompare(b.date));
  const now=new Date();
  const datasetId=digest([dataDir,...['MY_STOCK_LST_DATABASE_URL','MY_STOCK_KST_DATABASE_URL'].map(k=>{
    const v=process.env[k];if(!v)return '';const u=new URL(v);return u.host+u.pathname;
  })]).slice(0,24);
  const revision=digest([datasetId,reports,fxRates,states.map(s=>[s.status,s.message]),calculationVersion,now.toLocaleDateString('en-CA',{timeZone:'Asia/Seoul'})]);
  const performance=computed?.revision===revision?computed.performance:Object.fromEntries(['all','SOXL','HYXL'].map(scope=>[scope,performanceWithPeriods(reports,fxRates,scope,now)]));
  computed={revision,performance};
  return {schemaVersion:2,datasetId,revision,calculationVersion,generatedAt:now.toISOString(),reports,fxRates,
    fxSource:'저장된 일별 USD/KRW 기준환율',fxMessage:fxRates.length?null:'환율 수집이 필요합니다.',performance,
    sources:states.map(s=>({investment:s.investment,status:s.status,
      message:s.message,lastSyncedAt:s.batches.map(b=>b.capturedAt).sort().at(-1)??null}))};
}
