import assert from "node:assert/strict";
import test from "node:test";
import { priority, plan, pickDeep, ref } from "./ranked-intake.mjs";

const urlBy = {
  wanted:id=>"https://www.wanted.co.kr/wd/"+id,
  jobkorea:id=>"https://www.jobkorea.co.kr/Recruit/GI_Read/"+id,
  saramin:id=>"https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx="+id,
  remember:id=>"https://career.rememberapp.co.kr/job/posting/"+id,
};
function row(id,{site="wanted",role="product",min=50,max=50,...opts}={}) {
  const url=urlBy[site](id);
  return { company:"가상회사"+id, title:"Product Engineer", location:"서울", seniority:"3~6",
    url, role, roleVerified:true, roleSourceUrl:url,
    size:{ min,max,verified:true,sourceUrl:url }, status:"open", ...opts };
}
test("role and evidence determine the priority; ranges are conservative",()=>{
  assert.equal(priority(row(1,{min:50,max:null})).rank,1);
  assert.equal(priority(row(2,{role:"fde",min:50,max:99})).rank,2);
  assert.equal(priority(row(3,{min:30,max:49})).rank,3);
  for(const [x,label] of [
    [row(4,{min:45,max:55}),"확인 필요"],[row(5,{min:26,max:26,exception:true}),"기존 예외"],
    [row(6,{min:26,max:26}),"조건 제외"],[row(7,{roleVerified:false}),"확인 필요"],
    [row(8,{role:"fde",min:30,max:49}),"조건 제외"],
    [row(9,{min:30,max:null}),"확인 필요"],
  ]) assert.equal(priority(x).label,label);
});
test("platform IDs are canonical, ads and untrusted domains are rejected",()=>{
  assert.equal(ref("https://www.wanted.co.kr/wd/123?utm_source=x").key,"wanted:123");
  assert.equal(ref(urlBy.saramin(7)+"&tracking=1").key,"saramin:7");
  assert.equal(ref(urlBy.jobkorea(2)).key,"jobkorea:2");
  assert.equal(ref(urlBy.remember(9)).key,"remember:9");
  assert.equal(ref("https://www.wanted.co.kr.evil.example/wd/9"),null);
  assert.equal(ref("https://www.wanted.co.kr/wdlist/518/669"),null);
});
test("caps to 10 per source, 40 total, higher priority wins even at lower score",()=>{
  const jobs=Object.keys(urlBy).flatMap((site,k)=>Array.from({length:12},(_,i)=>row(Number(""+(k+1)+(i+1)),{site,
    min:i%3===0?30:55,max:i%3===0?49:70,role:i%3===1?"fde":"product"})));
  const out=plan({jobs,history:[]});
  assert.equal(out.shortlist.length,40);
  assert.deepEqual(Object.values(out.perPlatform),[10,10,10,10]);
  const scores=out.shortlist.map(r=>({key:r.key,score:r.rank===1?55:95,mandatoryFit:"yes"}));
  const top=pickDeep(out.shortlist,scores);
  assert.equal(top.length,4);
  assert.ok(top.every(j=>j.rank===1));
});
test("applied job stays excluded across tracking URL and cross-post; different roles preserved",()=>{
  const previous=row(10,{status:"지원 완료"});
  const same={...previous,url:previous.url+"?source=feed",status:"open"};
  const mirror=row(11,{site:"remember",company:previous.company});
  const senior={...row(12),company:previous.company,title:"Senior Product Engineer"};
  const own=row(18,{site:"jobkorea"});
  const clone=row(19,{site:"saramin",company:own.company});
  const r=plan({jobs:[same,mirror,senior,own,clone],history:[previous]});
  assert.equal(r.excluded[0].reason,"이미 지원");
  assert.equal(r.deferred[0].reason,"기존 공고와 동일 가능성 확인 필요");
  assert.equal(r.duplicateLinks.length,1);
  assert.deepEqual(r.shortlist.map(x=>x.key),["wanted:12","jobkorea:18"]);
});
test("four already-applied listings never enter candidate or deep queues",()=>{
  const history=[row(31),row(32),row(33),row(34)].map(x=>({...x,status:"지원 완료"}));
  const newJobs=history.map(x=>({...x,status:"open",url:x.url+"?track=again"}));
  const out=plan({history,jobs:newJobs});
  assert.equal(out.excluded.length,4);
  assert.equal(out.shortlist.length,0);
});
test("closed, unknown and mandatory mismatch cannot take a deep slot",()=>{
  const out=plan({history:[],jobs:[
    row(1,{status:"closed"}),row(2,{status:"unknown"}),row(3,{mandatoryFit:"no"}),row(4),
  ]});
  assert.equal(out.shortlist.length,1);
  assert.equal(out.excluded.length,2);
  assert.equal(out.deferred.length,1);
  assert.deepEqual(pickDeep(out.shortlist,[{key:"wanted:4",score:95,mandatoryFit:"unknown"}]),[]);
});
