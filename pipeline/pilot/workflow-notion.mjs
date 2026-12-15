import { ref } from "./ranked-intake.mjs";

const AS_OF = "2025-09-03";
const idOk = (s)=>/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(s??"");
const textValue=(p)=>(p?.title??p?.rich_text??[]).map(x=>x.plain_text??x.text?.content??"").join("");
const selectValue=(p)=>p?.select?.name??p?.status?.name??"";
const urlFor=(value,kind)=>{try{
  const u=new URL(value);
  const hosts=kind==="notion"?["www.notion.so","notion.so","app.notion.com"]:["zighang.com","www.zighang.com"];
  return u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&hosts.includes(u.hostname)?u.href:null;
}catch{return null;}};
const snippet=(s,max=180)=>String(s??"").replace(/[\r\n\t]+/g," ").slice(0,max);
const SNAP="추천 후보 스냅샷", ANALYZED="마지막 1차 분석일", SHOWN="마지막 추천 표시일";
const fieldTypes={[SNAP]:"rich_text",[ANALYZED]:"date",[SHOWN]:"date"};
const isRunId=(s)=>typeof s==="string"&&/^[a-zA-Z0-9_-]{3,72}$/.test(s);
const isoDay=(date)=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Seoul"}).format(date);
function poolValue(props) {
  const raw=textValue(props[SNAP]);
  if(!raw||raw.length>9000)return null;
  try {
    const metadata=JSON.parse(raw);
    if(metadata?.version!==1||!ref(metadata.snapshot?.url))return null;
    // Do not replay unexpected fields from a Notion row. Discovery never executes links from the snapshot.
    const x=metadata.snapshot;
    const snapshot={url:x.url,company:x.company,title:x.title,location:x.location,seniority:x.seniority,
      terms:x.terms,checkedAt:x.checkedAt,aliases:Array.isArray(x.aliases)?x.aliases.filter(ref).slice(0,12):[],
      size:x.size,role:x.role,roleVerified:x.roleVerified,roleSourceUrl:x.roleSourceUrl,status:x.status==="closed"?"closed":"open"};
    if(typeof snapshot.company!=="string"||typeof snapshot.title!=="string")return null;
    return {snapshot,analysis:metadata.analysis??null,review:metadata.review??null,
      pendingRun:isRunId(metadata.pendingRun)?metadata.pendingRun:null,
      analyzedOn:props[ANALYZED]?.date?.start??null,recommendedOn:props[SHOWN]?.date?.start??null};
  } catch {return null;}
}
const priorities=new Set(["1순위","2순위","3순위"]);
const displaySource={wanted:"원티드",jobkorea:"잡코리아",saramin:"사람인",remember:"리멤버",groupby:"그룹바이",company:"기업 채용 페이지"};

export function createNotion({token,dataSourceId,request=fetch}){
  if(!token||!idOk(dataSourceId))throw Error("private Notion configuration required");
  const base="https://api.notion.com/v1";
  async function api(path,body,method="POST"){
    const r=await request(base+path,{method,headers:{authorization:"Bearer "+token,"notion-version":AS_OF,
      "content-type":"application/json"},redirect:"error",signal:AbortSignal.timeout(12000),body:JSON.stringify(body)});
    if(!r.ok)throw Error("notion_http_"+r.status);
    return await r.json();
  }
  async function poolReady(){
    const meta=await api("/data_sources/"+dataSourceId,undefined,"GET");
    if(Object.entries(fieldTypes).some(([name,type])=>meta?.properties?.[name]?.type!==type))throw Error("notion_pool_fields_missing");
  }
  async function load(){
    const rows=[];
    let cursor;
    const cursors=new Set();
    for(let i=0;i<15;i++){
      const result=await api("/data_sources/"+dataSourceId+"/query",{page_size:100,...(cursor?{start_cursor:cursor}:{})});
      if(!Array.isArray(result.results))throw Error("incomplete notion history");
      for(const p of result.results){
        const props=p?.properties;
        if(!props||p.in_trash||p.archived)continue;
        const id=textValue(props["공고 식별 키"]);
        const aliases=(props["보조 출처 URL"]?.rich_text??[]).map(x=>x.plain_text??x.text?.content??"").join("").split("\n").filter(s=>ref(s)||urlFor(s,"discovery"));
        rows.push({id:p.id,notionUrl:urlFor(p.url,"notion"),keys:id?[id]:[],aliases,
          company:textValue(props["회사"]),title:textValue(props["공고"]),
          status:selectValue(props["지원 상태"]),url:props["대표 공고"]?.url??"",pool:poolValue(props)});
      }
      if(!result.has_more)return rows;
      if(typeof result.next_cursor!=="string"||cursors.has(result.next_cursor))throw Error("incomplete notion pagination");
      cursor=result.next_cursor;cursors.add(cursor);
    }
    throw Error("notion intake exceeded verified history cap");
  }
  const asText=(s)=>({rich_text:s.match(/[\s\S]{1,1000}/gu)?.map(content=>({type:"text",text:{content}}))??[]});
  const poolFields=(pool)=>({
    [SNAP]:asText(JSON.stringify({version:1,snapshot:pool.snapshot,analysis:pool.analysis,
      review:pool.review,pendingRun:pool.pendingRun})),
    ...(pool.analyzedOn?{[ANALYZED]:{date:{start:pool.analyzedOn}}}:{}),
    ...(pool.recommendedOn?{[SHOWN]:{date:{start:pool.recommendedOn}}}:{}),
  });
  const safeLinks=(urls)=>[...new Set(urls.filter(s=>ref(s)||urlFor(s,"discovery")))].slice(0,12);
  async function store(item, history, options={}){
    const id=ref(item.url);
    if(!id||item.key!==id.key||!priorities.has(item.priority))throw Error("invalid candidate");
    const same=history.find(x => x.keys.includes(id.key) || ref(x.url)?.key===id.key || x.aliases?.some(a=>ref(a)?.key===id.key));
    const aliases=safeLinks(item.aliases??[]);
    const managed=item.snapshot?{
      snapshot:{...item.snapshot,url:same?.url||item.snapshot.url},analysis:item.analysis,
      review:item.decision??null,pendingRun:options.pendingRun??null,
      analyzedOn:item.analysis?isoDay(options.date??new Date()):same?.pool?.analyzedOn??null,
      recommendedOn:same?.pool?.recommendedOn??null}:null;
    const managedProps=managed?poolFields(managed):{};
    if(same){
      // Never mutate an existing application status, notes or application date.
      const merged=safeLinks([...(same.aliases??[]),...(same.url!==item.url?[item.url]:[]),...aliases]);
      const props=merged.length>(same.aliases??[]).length?{"보조 출처 URL":asText(merged.join("\n").slice(0,1700))}:{};
      if(managed&&same.pool&&!same.pool.pendingRun&&!same.pool.recommendedOn&&same.status==="검토 중")Object.assign(props,managedProps);
      if(Object.keys(props).length&&idOk(same.id)){
        await api("/pages/"+same.id,{properties:props},"PATCH");
        same.aliases=merged;
        if(props[SNAP])same.pool=managed;
      }
      return {notionUrl:same.notionUrl,created:false};
    }
    // Store only summary and URLs. Full career draft is deliberately kept privately on the PC.
    const properties={
      ...managedProps,
      "공고":{title:[{type:"text",text:{content:snippet(item.title)}}]},
      "회사":asText(snippet(item.company,120)),
      "대표 공고":{url:item.url},
      "공고 식별 키":asText(id.key),
      "검색 우선순위":{select:{name:item.priority}},
      "지원 상태":{select:{name:item.decision==="hold"?"보류":item.decision==="skip"?"제외":"검토 중"}},
      "모집 상태":{select:{name:"모집 중"}},
      "출처":{multi_select:[...new Set([displaySource[id.platform],...aliases.map(x=>displaySource[ref(x)?.platform])].filter(Boolean))].map(name=>({name}))},
      "보조 출처 URL":asText(aliases.join("\n").slice(0,1700)),
      "마지막 확인일":{date:{start:new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Seoul"}).format(new Date())}},
    };
    const p=await api("/pages",{parent:{type:"data_source_id",data_source_id:dataSourceId},properties});
    const notionUrl=urlFor(p.url,"notion");
    if(!notionUrl)throw Error("notion write unverified; reread before retry");
    history.push({id:p.id,notionUrl,keys:[id.key],aliases,url:item.url,status:properties["지원 상태"].select.name,pool:managed});
    return {notionUrl,created:true};
  }
  async function markShown(runId, rows, date=new Date()) {
    if(!isRunId(runId))throw Error("invalid delivery receipt");
    let n=0;
    for(const row of rows){
      if(row.pool?.pendingRun!==runId||!idOk(row.id))continue;
      const pool={...row.pool,pendingRun:null,recommendedOn:isoDay(date)};
      await api("/pages/"+row.id,{properties:poolFields(pool)},"PATCH");
      row.pool=pool; n++;
    }
    return n;
  }
  async function markClosed(keys, rows) {
    if(!keys.length)return;
    const closed=new Set(keys);
    for(const row of rows){
      if(!row.pool||row.pool.snapshot.status==="closed"||!idOk(row.id))continue;
      if(![...(row.keys??[]),ref(row.url)?.key,...(row.aliases??[]).map(a=>ref(a)?.key)].some(key=>closed.has(key)))continue;
      const pool={...row.pool,snapshot:{...row.pool.snapshot,status:"closed"}};
      await api("/pages/"+row.id,{properties:{...poolFields(pool),"모집 상태":{select:{name:"마감"}}}},"PATCH");
      row.pool=pool;
    }
  }
  return {load,store,poolReady,markShown,markClosed};
}
