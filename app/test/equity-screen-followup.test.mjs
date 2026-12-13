import test from "node:test";
import assert from "node:assert/strict";
import {askResearchModel} from "../research-model.mjs";

const example = {
  kind:"equityHighVolume", id:"private-run", plan:{mode:"screen",universe:"NIFTY500"},
  asOf:"2026-12-13", sessionDate:"2026-12-11", sessionStatus:"completed", status:"partial",
  coverage:{total:500,evaluated:469,missing:31},
  matches:Array.from({length:30}, (_,i)=>({symbol:"EXAMPLE"+i, name:"Test security", price:100+i})),
  note:"31 members had missing observations."
};
test("an equity screen follow-up keeps coverage and requested symbols tied to the saved result", async () => {
  const summary=await askResearchModel({consent:true,question:"How many passed?"},example,null,()=>assert.fail("Unexpected model call"));
  assert.match(summary.text,/30 matched among 469 evaluated out of 500/);
  const answer=await askResearchModel({consent:true,question:"Explain EXAMPLE29"},example,null,async (_,data)=>{
    assert.equal(data.evidence.matches.length,24);
    assert.equal(data.evidence.matches[0].symbol,"EXAMPLE29");
    assert.equal(data.evidence.coverage.missing,31);
    return "Recorded row explained.";
  });
  assert.equal(answer.runId,example.id);
  const empty=await askResearchModel({consent:true,question:"How many passed?"},{...example,coverage:{total:500,evaluated:0,missing:500},matches:[],note:"No NSE session today."},null,()=>assert.fail("Unexpected model call"));
  assert.match(empty.text,/No constituents were evaluated/);
  assert.doesNotMatch(empty.text,/0 matched/);
});
