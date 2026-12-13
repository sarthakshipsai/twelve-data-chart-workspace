import assert from "node:assert/strict";
import test from "node:test";
import { planStrategy } from "../strategy-planner.mjs";
import { evaluateStrategy, runStrategy, validatePlan } from "../strategy-service.mjs";
import { strategyRule } from "../public/strategy-rules.js";

const base={mode:"backtest",strategy:"custom",symbols:["AAPL@XNAS"],interval:1440,bars:100,feeBps:5,
  rules:{entry:{kind:"donchian",period:3},exit:{kind:"hold",bars:2},contractingRange:true},
  sizing:{capital:1000,units:2},slippageBps:10};
const day=86400, start=Date.UTC(2025,0,1)/1000;
const date=i=>new Date((start+i*day)*1000).toISOString().slice(0,10);
const candles=[[8,10,7,9],[9,10,7,9],[9,10,6,9],[10,11.5,9.5,11],[12,13,11,12.5],[12.5,14,12,13.5],[14,15,13,14.5],[14,15,13,14]];
const history=candles.map(([open,high,low,close],i)=>({time:start+i*day,open,high,low,close,complete:true}));

test("native planning produces a reviewable plan or a clarifying question without querying the provider",async()=>{
  const input={question:"Test the quieter breakout with fixed units on Apple."};
  assert.deepEqual(await planStrategy(input,null,async()=>JSON.stringify({plan:base})),{plan:base});
  const ambiguous=await planStrategy({...input,clarification:"Use all available cash."},null,async(instructions,data)=>{
    assert.equal(data.clarification,"Use all available cash.");return '{"question":"Which lookback should define a breakout?"}';});
  assert.ok(ambiguous.question);
  const invalid=await planStrategy(input,null,async()=>JSON.stringify({plan:{...base,rules:{...base.rules,extraCondition:1}}}));
  assert.ok(invalid.question);assert.equal(invalid.plan,undefined);
  await assert.rejects(planStrategy(input,null,async()=>"<html>"),/could not be read/);
});

test("the native planner can prepare the quoted Nifty screen without a model and cannot shrink the universe", async () => {
  const noModel = async () => assert.fail("The quoted request should not need the language model");
  const question = "Nifty 500 stocks with LTP within 5% of their 52-week high and today's volume at least 1.5 times the 20-day average volume";
  const plan = { mode:"screen", strategy:"equityHighVolume", universe:"NIFTY500", highWeeks:52,
    withinPct:5, volumePeriod:20, minVolumeMultiple:1.5, session:"today" };
  assert.deepEqual(await planStrategy({ question }, undefined, noModel), { plan });
  const strict = await planStrategy({ question:question.replace("at least", "higher than") }, undefined, noModel);
  assert.equal(typeof strict.question, "string");
  const unusual = { question:"Screen Nifty 500 with five per cent to the yearly peak and a volume ratio floor of 1.5x compared with 20 trading days." };
  const modelPlan = await planStrategy(unusual, undefined, async instructions => {
    assert.match(instructions, /NIFTY500.*minVolumeMultiple/);
    return JSON.stringify({ plan });
  });
  assert.deepEqual(modelPlan, { plan });
  const narrowed = await planStrategy(unusual, undefined, async () => JSON.stringify({
    plan:{ mode:"screen", strategy:"channel", symbols:["RELIANCE:NSE"], interval:1440, bars:250, feeBps:0 },
  }));
  assert.equal(typeof narrowed.question, "string");
  assert.equal(narrowed.plan, undefined);
});

test("quiet breakout uses prior highs and range, a two-bar hold, side costs and fixed units",()=>{
  const r=evaluateStrategy(history,validatePlan(base));
  assert.equal(strategyRule(base).name,"Quiet breakout");
  assert.equal(r.trades.length,1);
  const t=r.trades[0], buy=12*1.001, sell=14*.999;
  assert.equal(t.entrySignal,history[3].time);assert.equal(t.entryTime,history[4].time);
  assert.equal(t.exitSignal,history[5].time);assert.equal(t.exitTime,history[6].time);
  assert.equal(t.entryPrice,buy);assert.equal(t.exitPrice,sell);
  assert.equal(r.series[1].open,12,"raw market opens stay separate from modeled fills");
  const net=2*(sell*(1-.0005)-buy*(1+.0005))/1000*100;
  assert.ok(Math.abs(r.returnPct-net)<1e-10);
  assert.ok(Math.abs(r.metrics.realizedPnlPct-net)<1e-10);assert.equal(r.metrics.winRatePct,100);
  assert.equal(r.metrics.profitFactor,null,"No denominator when all trades won");
  assert.equal(r.series[0].signalEvidence.priorRange,4);
  const wide=history.map((b,i)=>i===3?{...b,low:6}:b);
  assert.notEqual(evaluateStrategy(wide,base).series[0].signal,"entry");
});

test("date range reaches the provider, includes pre-window warmup, and clips later bars",async()=>{
  const p={...base,dateRange:{from:date(3),to:date(6)},bars:2};
  const capture=[];
  const run=await runStrategy(p,{getKey:async()=>"fixture",getPlan:async()=>({plan:"pro"}),reserve:()=>{},query:async(k,route,params)=>{
    capture.push({route,params});return {meta:{exchange_timezone:"America/New_York",currency:"USD",exchange:"NASDAQ"},values:history.map((b,i)=>({...b,datetime:date(i)}))};
  }},(start+20*day)*1000);
  assert.equal(capture.length,1);assert.equal(capture[0].route,"time_series");assert.equal(capture[0].params.end_date,date(7));
  assert.equal(capture[0].params.mic_code,"XNAS");assert.equal(run.rows[0].bars,4);assert.equal(run.rows[0].warmupBars,3);
  assert.equal(run.rows[0].series.at(-1).time,history[6].time);
  for (const extra of [{dateRange:{from:"2025-02-30",to:date(6)}},{sizing:{capital:-1,units:2}},{unsupported:true},{slippageBps:-1}])
    assert.throws(()=>validatePlan({...base,...extra}));
});
